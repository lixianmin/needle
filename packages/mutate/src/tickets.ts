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

import type { Host } from "./host.js";
import { changeIdOf } from "./change-id.js";
import {
  dedupeKeyOf,
  notifyPromptOf,
  roundLineOf,
  specTextOf,
  tasksTextOf,
  ticketBodyOf,
  ticketPriorityOf,
  ticketSlugOf,
  ticketTagsOf,
  ticketTitleOf,
  type TicketFacts,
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

/**
 * 台账的幂等键：去重键在长度上限内原样用，超了就换成稳定的短指纹。
 *
 * 为什么必须有这一步：`dryrun:` 键带失败用例名，实测有超过 200 字符的，整条 `ledger.add`
 * 回 `invalid_idempotency_key`——目录建了、台账没条目（2026-12-07 foreman 侧实测）。
 * 短指纹用 sha256 前 32 位十六进制：同一个去重键恒得同一个键，重放仍幂等。
 * **正文里的 `<!-- mutate-dedupe: … -->` 标记不动**，去重查询靠它，不靠幂等键。
 */
export function idempotencyKeyOf(dedupeKey: string): string {
  if (dedupeKey.length <= IDEMPOTENCY_KEY_MAX) {
    return dedupeKey;
  }

  return `sha256:${createHash("sha256").update(dedupeKey).digest("hex").slice(0, 32)}`;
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

  const wrote = ports.writeDocs({
    specPath,
    tasksPath: join(hostSpecsDir(request), changeId, "tasks.md"),
    specText: specTextOf({ facts, id: changeId, now: request.now }),
    tasksText: tasksTextOf({ facts, id: changeId }),
  });
  if (wrote !== null) {
    return notOpened("docs", wrote);
  }

  const created = await ports.createLedger({
    title: ticketTitleOf(facts),
    body: ticketBodyOf({ facts, specPath }),
    specRef: specPath,
    key: idempotencyKeyOf(key),
    priority: ticketPriorityOf(facts),
    tags: ticketTagsOf(facts),
  });
  if (created.id === null) {
    return notOpened("ledger", created.failure ?? "台账没回 id");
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
        dedupeKey: input.key,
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
