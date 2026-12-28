/**
 * 开单的副作用层：按「去重 → 铸目录 → 写两份文件 → 建台账 → 通知编排者」走。
 *
 * **任何一步失败都只留痕**（fail-open）：看护者是旁路，开单失败不该把合并的退出码改掉。
 * 要写什么（标题 / 正文 / spec / tasks / 通知那一行）全在纯函数层 `mutation-ticket.ts`。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { changeIdOf } from "./change-id.js";
import type { Host } from "./host.js";
import {
  dedupeKeyOf,
  notifyPromptOf,
  roundLineOf,
  specTextOf,
  tasksTextOf,
  ticketBodyOf,
  type TicketFacts,
  ticketPriorityOf,
  ticketSlugOf,
  ticketTagsOf,
  ticketTitleOf,
} from "./mutation-ticket.js";

/** 开单要用的全部副作用口子。用例逐项注入替身，`openTicket` 自己不碰网络与进程。 */
export interface TicketPorts {
  /** 这个去重键已经开过条目时返回它的 id，没有返回 `null`。 */
  seenKey(key: string): Promise<string | null>;
  /** 写两份文件；成功返回 `null`，否则原因。 */
  writeDocs(input: {
    readonly specPath: string;
    readonly tasksPath: string;
    readonly specText: string;
    readonly tasksText: string;
  }): string | null;
  createLedger(input: {
    readonly title: string;
    readonly body: string;
    readonly specRef: string;
    readonly key: string;
    readonly priority: string;
    readonly tags: readonly string[];
  }): Promise<{ readonly id: string | null; readonly failure?: string }>;
  /** 往同一键的既有条目正文追加一轮。 */
  appendRound(input: { readonly ledgerId: string; readonly round: string }): Promise<
    { readonly ok: true } | { readonly ok: false; readonly reason: string }
  >;
  /** 通知编排者；成功返回 `null`，否则原文。 */
  notify(agentId: string, prompt: string): string | null;
}

export interface TicketResult {
  readonly opened: boolean;
  readonly changeId: string | null;
  readonly specPath: string | null;
  readonly ledgerId: string | null;
  /** 卡住的步骤；`null` = 没失败（含去重跳过）。 */
  readonly step: "change" | "docs" | "ledger" | "notify" | "unknown" | null;
  readonly reason: string | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function notOpened(step: TicketResult["step"], reason: string): TicketResult {
  return { opened: false, changeId: null, specPath: null, ledgerId: null, step, reason };
}

interface TicketRequest {
  readonly facts: TicketFacts;
  readonly now: number;
  /** `PASEO_AGENT_ID`：拿不到就是 `null`，**不编 id**。 */
  readonly agentId: string | null;
  readonly ports: TicketPorts;
  readonly note: (line: string) => void;
  /** 规格目录（仓库相对）；缺省 `docs/specs`。 */
  readonly specsDir?: string;
}

/** foreman-server 的幂等键上限（`Idempotency-Key` 头，超了整条 ledger.add 被拒 422）。 */
const IDEMPOTENCY_KEY_MAX = 200;

/** 幂等键里指纹的位数：16 位十六进制（64 位）够拉开不同键，同一去重键恒同值。 */
const KEY_FINGERPRINT_HEAD = 16;

/** 前缀（`p-`）与分隔符（`:`）占掉的字符数：留给工程 id 的额度从上限里扣。 */
const KEY_FIXED_CHARS = "p-".length + ":".length + KEY_FINGERPRINT_HEAD;

/** 工程 id 在键里最多留多少字符：整键因此不超过 {@link IDEMPOTENCY_KEY_MAX}。 */
const PROJECT_HEAD = IDEMPOTENCY_KEY_MAX - KEY_FIXED_CHARS;

/** 头里不允许出现的字符（非 ASCII、空格、引号……）：一律换成 `-`。 */
const KEY_ILLEGAL = /[^A-Za-z0-9._-]/gu;

/**
 * 台账的幂等键：`p-<project>:<sha256(project + "\0" + 原始去重键 + "\0" + 正文) 前 16 位>`，
 * **唯一一处**拼键的地方。
 *
 * 为什么必须把原始键换成指纹：`dryrun:` 键带失败用例名（中文 / 空格 / 冒号），实测 HTTP 头层直接
 * 回 `Header 'idempotency-key' has invalid value`，整条 `ledger.add` 没发出去（2026-12-10 三个仓实测）。
 * 超长键同样被拒（`invalid_idempotency_key`）；指纹把所有原始键压成固定长度的 ASCII。
 *
 * 为什么正文也进指纹：服务端把「同键、不同正文」当成重放冲突，回 422。去重键跨 head 稳定，
 * 而正文每轮都变（spec 路径里的 changeId 带时间戳），只由去重键派生就会在首单关闭后必然 422
 * （`seenKey` 只查 `todo`/`doing`，终态条目查不到）。绑定正文之后两头都对：
 * 同正文重放仍同键（崩溃重试幂等），新正文自然换键（同一存活集能开下一张单）。
 *
 * 同一原始键恒得同一个键（重放仍幂等），不同键不因截断相撞（16 位十六进制为下限）。
 * 工程 id 也进指纹：它只是可读前缀，`工程 1` 与 `工程-1` 都会被换成 `工程-1`，
 * 不带进指纹就会让两个工程撞成同一个键（评审第 1 轮 nit）。
 * **正文里的 `<!-- mutate-dedupe: … -->` 标记不动**：去重查询靠它，不靠幂等键，
 * 所以从旧口径换过来时既有条目仍能被 `findByDedupe` 找到。
 */
export function idempotencyKeyOf(project: string, dedupeKey: string, body: string): string {
  const safeProject = project.replaceAll(KEY_ILLEGAL, "-").slice(0, PROJECT_HEAD);
  const fingerprint = createHash("sha256")
    .update(`${project}\u0000${dedupeKey}\u0000${body}`)
    .digest("hex")
    .slice(0, KEY_FINGERPRINT_HEAD);

  return `p-${safeProject}:${fingerprint}`;
}

/** 服务端的「同键、不同正文」回 422：与「连不上」必须能一眼分开。 */
const LEDGER_KEY_CONFLICT = /HTTP 422\b/u;

/** 宿主把传输层异常（拒绝连接 / 超时）写成「没回话」（`scripts/mutate-host.ts` 的 `fetchJson`）。 */
const LEDGER_UNREACHABLE = /没回话/u;

/** 台账失败的原因分类：键冲突 / 连不上 / 其它拒绝，其它一律原样透出。 */
function ledgerFailureOf(failure: string): string {
  if (LEDGER_KEY_CONFLICT.test(failure)) {
    return `幂等键冲突（${failure}）`;
  }

  if (LEDGER_UNREACHABLE.test(failure)) {
    return `台账连不上（${failure}）`;
  }

  return failure;
}

/** 开一张单（或往既有单追加一轮）。 */
export async function openTicket(request: TicketRequest): Promise<TicketResult> {
  const { facts, ports } = request;
  const key = dedupeKeyOf(facts);

  let existing: string | null;
  try {
    existing = await ports.seenKey(key);
  } catch (error) {
    request.note(`开单去重读不到（${messageOf(error)}）：本轮不开单`);

    return notOpened("ledger", messageOf(error));
  }

  if (existing !== null) {
    const appended = await ports.appendRound({
      ledgerId: existing,
      round: roundLineOf(facts, request.now),
    });
    request.note(
      appended.ok
        ? `同一去重键已有条目 ${existing}：本轮追加一行，不另开单`
        : `追加轮次失败（${appended.reason}）：条目 ${existing} 未更新`,
    );

    return {
      opened: false,
      changeId: null,
      specPath: null,
      ledgerId: existing,
      step: appended.ok ? null : "ledger",
      reason: appended.ok ? null : appended.reason,
    };
  }

  const changeId = changeIdOf(request.now, ticketSlugOf(facts));
  const specPath = join(hostSpecsDir(request), changeId, "spec.md");
  const body = ticketBodyOf({ facts, specPath });

  // 先建台账、成功后再写文件：台账没成（含 422 键冲突）时一个目录都不留。
  // 反过来（先写文件、失败再回滚）要额外记「哪些目录是我刚铸的」才能不误删既有目录。
  // 台账先行的边界是另一侧：写文件失败会留下「有台账条目、没有 spec 目录」的反向孤儿，
  // 那一侧只留一行痕让人补文件——条目已经存在，删目录修不好它。
  const created = await ports.createLedger({
    title: ticketTitleOf(facts),
    body,
    specRef: specPath,
    key,
    priority: ticketPriorityOf(facts),
    tags: ticketTagsOf(facts),
  });
  if (created.id === null) {
    const reason = ledgerFailureOf(created.failure ?? "台账没回 id");
    // 进 kick.log：422 与「连不上」分开写，人一眼看出是键冲突还是服务不可达。
    request.note(`开单没成（台账）：${reason}`);

    return notOpened("ledger", reason);
  }

  const wrote = ports.writeDocs({
    specPath,
    tasksPath: join(hostSpecsDir(request), changeId, "tasks.md"),
    specText: specTextOf({ facts, id: changeId, now: request.now }),
    tasksText: tasksTextOf({ facts, id: changeId }),
  });
  if (wrote !== null) {
    request.note(`台账 ${created.id} 已开，spec / tasks 没写（${wrote}）：目录与文件要人工补`);

    return {
      opened: false,
      changeId,
      specPath,
      ledgerId: created.id,
      step: "docs",
      reason: wrote,
    };
  }

  if (request.agentId !== null) {
    const failure = ports.notify(
      request.agentId,
      notifyPromptOf({ facts, specPath, changeId, ledgerId: created.id }),
    );
    if (failure !== null) {
      request.note(`通知编排者失败（${failure}）：条目 ${created.id} 已开`);

      return {
        opened: true,
        changeId,
        specPath,
        ledgerId: created.id,
        step: "notify",
        reason: failure,
      };
    }
  }

  request.note(`已开单 ${changeId}（台账 ${created.id}）`);

  return { opened: true, changeId, specPath, ledgerId: created.id, step: null, reason: null };
}

/** 规格目录：宿主没配就用 `docs/specs`（与 teacher / foreman 一致）。 */
function hostSpecsDir(request: TicketRequest): string {
  return request.specsDir ?? "docs/specs";
}

/**
 * 生产口子：去重与开单走宿主的台账，文件落到仓库里，通知走 `paseo send`。
 *
 * `paseo` 不在时通知失败只留痕：看护者是旁路，不该因为 CLI 缺失整轮报错。
 */
export function ticketPorts(host: Host): TicketPorts {
  return {
    async seenKey(key) {
      const reply = await host.ledger.findByDedupe(key);

      return reply.ok ? reply.value : null;
    },

    writeDocs(input) {
      try {
        mkdirSync(join(host.root, input.specPath, ".."), { recursive: true });
        writeFileSync(join(host.root, input.specPath), input.specText);
        writeFileSync(join(host.root, input.tasksPath), input.tasksText);

        return null;
      } catch (error) {
        return `写文件失败：${messageOf(error)}`;
      }
    },

    async createLedger(input) {
      const reply = await host.ledger.addTask({
        title: input.title,
        body: input.body,
        priority: input.priority,
        tags: input.tags,
        specRef: input.specRef,
        // 正文标记与头里的幂等键必须分开：标记保持原始去重键（`findByDedupe` 靠它），
        // 头里的值只留 ASCII（`p-<project>:<指纹>`），而指纹把这次请求的正文也绑进去。
        dedupeKey: input.key,
        idempotencyKey: idempotencyKeyOf(host.ledger.project, input.key, input.body),
      });

      return reply.ok
        ? { id: reply.value }
        : { id: null, failure: reply.reason };
    },

    async appendRound(input) {
      const reply = await host.ledger.appendRound(input.ledgerId, input.round);

      return reply.ok ? { ok: true } : { ok: false, reason: reply.reason };
    },

    notify(agentId, prompt) {
      const result = spawnSync("paseo", ["send", agentId, "--no-wait", "--prompt", prompt], {
        encoding: "utf8",
      });

      return result.status === 0 ? null : `paseo send 退出码 ${String(result.status)}`;
    },
  };
}

/** 缺注入时开单不动真格的说法：进 `kick.log`，也进摘要的「开单未完成」行。 */
const NOT_INJECTED = "开单口未注入：没有外发";

/**
 * 缺注入时的开单口子：**只把动作记进 `kick.log`，不 spawn、不写文件**。
 *
 * 为什么不复用 {@link ticketPorts}：那里会 `spawnSync paseo send`、会往仓库里写 spec 与 tasks。
 * 用例跑 kick 时漏了注入，等于让测试真的发通知、真的开单（2026-12-07 实测发了十几条）。
 * 护栏必须是「默认拿不到外发口子」这种构造性质：变异体翻的正是 `if (isTest)` 那类运行期判断。
 */
export function logOnlyTicketPorts(note: (line: string) => void): TicketPorts {
  return {
    async seenKey(key) {
      note(`开单口未注入：去重键 ${key} 按「没开过」处理`);

      return null;
    },

    writeDocs(input) {
      note(`开单口未注入：spec 与 tasks 都没写（${input.specPath}）`);

      return null;
    },

    async createLedger(input) {
      note(`开单口未注入：台账条目没建（${input.title}）`);

      return { id: null, failure: NOT_INJECTED };
    },

    async appendRound(input) {
      note(`开单口未注入：条目 ${input.ledgerId} 没追加`);

      return { ok: false, reason: NOT_INJECTED };
    },

    notify(agentId) {
      note(`开单口未注入：没通知 ${agentId}`);

      return NOT_INJECTED;
    },
  };
}
