/**
 * 看护者（kick）：合并之后在后台按固定 sha 的独立 detached worktree 跑一轮变异，
 * 红了开一张单，通过就推进基线；锁忙时把主树 HEAD 记进待跑队列，锁释放后按 FIFO 补跑。
 *
 * 流程：先自守「只在主 worktree 踢」→ 抢单槽锁（KV 租约）→ 读基线 → 取 `<base>...HEAD` 的改动
 * → 在按固定 sha 新建的变异树里跑 stryker → 写摘要 → 通过则推进基线，失败则开单。
 *
 * 没跑成（stryker 没产出报告 / 建树失败）不是「未过」：只留根因，不开「分数低」那种单。
 */
import { appendFileSync, mkdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { Host } from "./host.js";
import { healInplace, healNotices } from "./inplace-heal.js";
import {
  acquireMutationLease,
  type HeartbeatJob,
  heartbeatUrlsOf,
  leaseBusyLine,
  leaseLogPath,
  leaseOwnerNow,
  type LeasePort,
  leaseRemedyLine,
  mutateCacheDir,
  mutationLeaseUrl,
  releaseMutationLease,
  startLeaseHeartbeat,
} from "./lock.js";
import { reportStamp } from "./mutate-args.js";
import { selectScopedFiles } from "./mutation-diff.js";
import {
  baseDegradeReason,
  passedWithoutRun,
  scopeDegradeReason,
  ticketAfterFailure,
  verdictCodeOf,
} from "./mutation-kick.js";
import { unattributedFailureText } from "./mutation-log-digest.js";
import {
  renderRoundSummary,
  type RoundFacts,
  type RoundVerdict,
} from "./mutation-summary.js";
import { ticketFactsOf } from "./mutation-ticket.js";
import {
  dequeuePending,
  enqueuePending,
  PENDING_MAX,
  readPending,
} from "./pending.js";
import {
  mergedScope,
  type MutationOutcome,
  readStrykerConfigs,
  REPORTS_DIR,
  runMutationOutcome,
} from "./run.js";
import { logOnlyTicketPorts, openTicket, type TicketPorts } from "./tickets.js";

/** 看护者自己的流水：`stdio: "ignore"` 之下 stdout 没人收，状态必须落到这里。 */
const LOG_FILE = "kick.log";

/** KV 里存基线的键名前缀。完整键带工程 id：一个 foreman 服务上多个仓共用同一份 KV。 */
export const BASE_KEY = "mutation.base";

/**
 * 某个仓的基线键：`mutation.base.<project>`。
 *
 * 为什么必须隔离：键是全局的，teacher 与 foreman 同用一个 foreman-server 时，
 * 互相读到对方的 sha，`git diff <别人的 sha>...HEAD` 直接抛「Invalid symmetric difference」，
 * 每轮都退化全量（2026-12-06 实测）。
 */
export function baseKeyOf(project: string): string {
  return `${BASE_KEY}.${project}`;
}

/** 摘要里 sha 显示前 12 位：全 sha 读不动，12 位足够定位。 */
const SHA_HEAD = 12;

function shortSha(sha: string): string {
  return sha.slice(0, SHA_HEAD);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 一行状态：打到 stdout，同时追加进 `kick.log`。 */
export function note(logPath: string, line: string, now: number): void {
  const text = `${new Date(now).toISOString()} ${line}`;
  process.stdout.write(`${text}\n`);

  try {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${text}\n`);
  } catch (error) {
    process.stderr.write(`✗ 看护者日志写不进去（${logPath}）：${String(error)}\n`);
  }
}

/**
 * 启动前自愈：上一轮 stryker 被强杀留下的变异源码先用备份覆盖回去。
 *
 * 异常只留痕、不拦本轮：自愈是兜底，它本身失败不该让整轮 kick 起不来。
 */
function healBeforeRound(root: string, noteLine: (line: string) => void): void {
  try {
    for (const line of healNotices(healInplace({ root }))) {
      noteLine(line);
    }
  } catch (error) {
    noteLine(`启动前自愈没做成：${messageOf(error)}（继续跑）`);
  }
}

/** 基线的一次读：有值，或者有原因（**不**用空串冒充「没有 base」）。 */
interface BaseRead {
  readonly value: string | null;
  readonly failure: string | null;
}

async function readBase(host: Host): Promise<BaseRead> {
  const key = baseKeyOf(host.ledger.project);
  const reply = await host.kv.read(key);
  if (!reply.ok) {
    return { value: null, failure: reply.reason };
  }

  const value = reply.value?.trim() ?? "";

  return value === "" ? { value: null, failure: `${key} 为空` } : { value, failure: null };
}

async function writeBase(host: Host, sha: string): Promise<string | null> {
  const reply = await host.kv.set(baseKeyOf(host.ledger.project), sha, {});
  if (!reply.ok) {
    return reply.reason;
  }

  return reply.value ? null : "foreman KV 没写进去";
}

/** 一次基底写回的结果：成败 + 失败原因（摘要要照实写）。 */
interface BasePush {
  readonly pushed: boolean;
  readonly failure: string | null;
}

const NO_PUSH: BasePush = { pushed: false, failure: null };

/** 跑一轮变异：入参是 worktree 根、报告落点、可选的车道与范围。 */
export type MutationPort = (options: {
  readonly root: string;
  readonly reportDir: string;
  readonly only?: string;
  readonly lane?: "diff";
}) => MutationOutcome;

/** 一轮的结论：判定、退出码、基线有没有推、摘要原文，以及开单要用的摘要事实。 */
export interface RoundOutcome {
  readonly verdict: RoundVerdict;
  readonly code: number;
  readonly base: string | null;
  readonly head: string;
  readonly pushed: boolean;
  readonly summary: string;
  readonly facts: RoundFacts;
}

/** 一轮的全部依赖（用例逐项注入；生产在 `kickMain` 里装配）。 */
export interface RoundOptions {
  readonly host: Host;
  /** 本轮固定 sha；缺省读主树 HEAD。 */
  readonly sha?: string;
  readonly startAt: number;
  readonly cacheDir: string;
  readonly logPath: string;
  /** 不注入时从本轮变异树的 stryker 配置读。 */
  readonly patterns?: readonly string[];
  readonly breaking?: number | null;
  readonly mutate: MutationPort;
  readonly note: (line: string) => void;
  readonly clock?: () => number;
}

/** 摘要落两处（`last-round.md` + `kick.log`），并打到 stdout。 */
function saveRoundSummary(cacheDir: string, logPath: string, summary: string): void {
  mkdirSync(cacheDir, { recursive: true });
  appendFileSync(join(cacheDir, "last-round.md"), `${summary}\n`);
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(logPath, `${summary}\n`);
  process.stdout.write(`${summary}\n`);
}

function finish(
  options: RoundOptions,
  facts: Omit<RoundFacts, "startAt" | "endAt" | "reportPath" | "pushed" | "pushFailure">,
  reportPath: string,
  push: BasePush,
): RoundOutcome {
  const clock = options.clock ?? Date.now;
  const complete: RoundFacts = {
    ...facts,
    pushed: push.pushed,
    pushFailure: push.failure,
    startAt: options.startAt,
    endAt: clock(),
    reportPath,
  };
  const summary = renderRoundSummary(complete);
  saveRoundSummary(options.cacheDir, options.logPath, summary);

  return {
    verdict: complete.verdict,
    code: verdictCodeOf(complete.verdict),
    base: complete.base,
    head: complete.head,
    pushed: push.pushed,
    summary,
    facts: complete,
  };
}

async function pushBase(options: RoundOptions, head: string): Promise<BasePush> {
  const failure = await writeBase(options.host, head);
  if (failure !== null) {
    options.note(`mutation.base 没推上去：${failure}`);

    return { pushed: false, failure };
  }

  options.note(`mutation.base → ${head}`);

  return { pushed: true, failure: null };
}

/**
 * 这一轮的门槛：收窄轮只命中一份配置时 `mergedScope()` 给的是 `null`（多配置恒为 null），
 * 门槛的真值就在那条 scope 里——不覆盖的话摘要与开单会印「门槛 break 未设」+「未过」，自相矛盾。
 */
function breakingOf(fallback: number | null, outcome: MutationOutcome | null): number | null {
  const scopes = outcome?.scopes ?? [];
  const only = scopes.length === 1 ? scopes[0] : undefined;

  return only === undefined ? fallback : only.breaking;
}

/** 本轮要用的配置范围：注入优先（用例），否则从本轮变异树读。 */
function roundScope(
  options: RoundOptions,
  tree: string,
): { readonly break: number | null; readonly mutate: readonly string[] } {
  if (options.patterns !== undefined) {
    return { break: options.breaking ?? null, mutate: options.patterns };
  }

  return mergedScope(readStrykerConfigs(tree));
}

/**
 * 把变异树里的 `reports` 链到主仓 `root/reports`：报告落主仓、增量缓存
 * `reports/stryker-incremental.*.json` 跨轮复用，树删掉后产物还在。
 */
function linkReports(tree: string, root: string): void {
  const mainRoot = resolve(root);
  if (resolve(tree) === mainRoot) {
    return;
  }

  const mainReports = join(mainRoot, REPORTS_DIR);
  mkdirSync(mainReports, { recursive: true });

  const treeReports = join(tree, REPORTS_DIR);
  rmSync(treeReports, { recursive: true, force: true });
  symlinkSync(mainReports, treeReports, "dir");
}

/** 删树前先摘掉 reports 符号链接，不让宿主删树时碰到主仓目录。 */
function unlinkTreeReports(tree: string): void {
  try {
    unlinkSync(join(tree, REPORTS_DIR));
  } catch {
    // 树里没有 reports（没跑 / 宿主已经删掉）就不处理。
  }
}

/** 跑一轮：按固定 sha 建 detached 树，所有读取与 stryker 都落在这棵树里，finally 删树。 */
export async function runRound(options: RoundOptions): Promise<RoundOutcome> {
  const { host } = options;
  const head = options.sha ?? host.git.head(host.root);
  if (head === "") {
    const reason = "读不到 HEAD（git rev-parse 失败）";
    options.note(reason);

    return finish(
      options,
      {
        base: null,
        head: "",
        candidates: [],
        fullLane: false,
        reason,
        error: reason,
        score: null,
        breaking: options.breaking ?? null,
        tally: null,
        survivedFiles: [],
        survivedLocations: {},
        survivedCounts: {},
        noCoverageFiles: [],
        verdict: "error",
      },
      "（未产生）",
      NO_PUSH,
    );
  }

  const added = host.worktree.add(host.root, head);
  if (!added.ok) {
    const error = `建树失败：${added.reason}`;
    options.note(error);

    return finish(
      options,
      {
        base: null,
        head,
        candidates: [],
        fullLane: false,
        reason: error,
        error,
        score: null,
        breaking: options.breaking ?? null,
        tally: null,
        survivedFiles: [],
        survivedLocations: {},
        survivedCounts: {},
        noCoverageFiles: [],
        verdict: "error",
      },
      "（未产生）",
      NO_PUSH,
    );
  }

  const tree = added.value;
  try {
    return await runRoundInTree(options, tree, head);
  } finally {
    unlinkTreeReports(tree);
    const removed = host.worktree.remove(host.root, tree);
    if (!removed.ok) {
      options.note(`删不掉变异树（${tree}）：${removed.reason}`);
    }
  }
}

/** 已经建好变异树的一轮：配置、改动集、stryker 与报告都按这棵树算。 */
async function runRoundInTree(
  options: RoundOptions,
  tree: string,
  head: string,
): Promise<RoundOutcome> {
  const { host } = options;
  let scope: { readonly break: number | null; readonly mutate: readonly string[] };
  try {
    scope = roundScope(options, tree);
  } catch (error) {
    const reason = messageOf(error);
    options.note(`本轮没跑成：${reason}`);

    return finish(
      options,
      {
        base: null,
        head,
        candidates: [],
        fullLane: false,
        reason,
        error: reason,
        score: null,
        breaking: options.breaking ?? null,
        tally: null,
        survivedFiles: [],
        survivedLocations: {},
        survivedCounts: {},
        noCoverageFiles: [],
        verdict: "error",
      },
      "（未产生）",
      NO_PUSH,
    );
  }

  const breaking = scope.break;
  const baseRead = await readBase(host);
  const base: string | null = baseRead.value;
  let fullLane = false;
  let reason: string | null = null;
  let candidates: readonly string[] = [];

  if (base === null) {
    fullLane = true;
    reason = baseDegradeReason(baseRead.failure);
    options.note(reason);
  } else {
    try {
      candidates = selectScopedFiles(host.git.changedFiles(tree, base), scope.mutate);
      options.note(`候选：${String(candidates.length)} 个文件（base ${shortSha(base)}）`);
    } catch (error) {
      fullLane = true;
      reason = scopeDegradeReason(base, head, messageOf(error));
      options.note(reason);
    }
  }

  const stamp = reportStamp(options.startAt);
  const reportPath = join("reports", stamp, "mutation.json");
  const facts = {
    base,
    head,
    candidates,
    fullLane,
    reason,
    breaking,
  };

  if (passedWithoutRun({ fullLane, candidates })) {
    const push = await pushBase(options, head);

    return finish(
      options,
      {
        ...facts,
        reason: reason ?? "无候选",
        error: null,
        score: null,
        tally: null,
        survivedFiles: [],
        survivedLocations: {},
        survivedCounts: {},
        noCoverageFiles: [],
        verdict: "passed",
      },
      "（未产生）",
      push,
    );
  }

  let outcome: MutationOutcome | null = null;
  let error: string | null = null;

  try {
    options.host.prepareTree?.(tree);
    linkReports(tree, host.root);
    // 收窄轮就是 diff 车道：只是标记，不再拼 `--ignoreStatic`（与 command runner 冲突）。
    outcome = options.mutate({
      root: tree,
      reportDir: join(host.root, REPORTS_DIR, stamp),
      ...(fullLane ? {} : { only: candidates.join(","), lane: "diff" as const }),
    });
  } catch (caught) {
    error = messageOf(caught);
    options.note(`本轮没跑成：${error}`);
  }

  let verdict: RoundVerdict;
  if (outcome === null) {
    verdict = "error";
  } else if (outcome.tally === null) {
    verdict = "error";
    error =
      outcome.spawnError === null
        ? `stryker 没有产出报告（日志 ${outcome.logPath}）`
        : `stryker 没跑成：${outcome.spawnError}（日志 ${outcome.logPath}）`;
    options.note(`本轮没跑成：${error}`);
  } else {
    verdict = outcome.code === 0 ? "passed" : "failed";
  }

  const unattributed = outcome?.unattributedFailures;
  if (unattributed !== undefined) {
    options.note(`本轮告警：${unattributedFailureText(unattributed)}`);
  }

  const push = verdict === "passed" ? await pushBase(options, head) : NO_PUSH;

  return finish(
    options,
    {
      ...facts,
      error,
      failureDigest: outcome?.failureDigest,
      ...(unattributed === undefined ? {} : { unattributedFailures: unattributed }),
      score: outcome?.score ?? null,
      ...(outcome === null ? {} : { scopes: outcome.scopes }),
      breaking: breakingOf(breaking, outcome),
      tally: outcome?.tally ?? null,
      survivedFiles: outcome?.survivedFiles ?? [],
      survivedLocations: outcome?.survivedLocations ?? {},
      survivedCounts: outcome?.survivedCounts ?? {},
      noCoverageFiles: outcome?.noCoverageFiles ?? [],
      verdict,
    },
    verdict === "error" ? "（未产生）" : reportPath,
    push,
  );
}

/** 摘要追加一行（开单没完成的收口事实）：md 与 kick.log 都要有。 */
export function appendSummaryLine(cacheDir: string, logPath: string, line: string): void {
  mkdirSync(cacheDir, { recursive: true });
  appendFileSync(join(cacheDir, "last-round.md"), `${line}\n`);
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(logPath, `${line}\n`);
}

/** `PASEO_AGENT_ID`：空串与缺省都是「拿不到」，绝不编一个 id。 */
function agentIdOf(env: NodeJS.ProcessEnv): string | null {
  const value = (env["PASEO_AGENT_ID"] ?? "").trim();

  return value === "" ? null : value;
}

/** `kick` 入口的注入面：生产的每一项都有缺省，用例只换要看的那几项。 */
export interface KickDeps {
  readonly now?: number;
  readonly clock?: () => number;
  readonly mutate?: MutationPort;
  readonly env?: NodeJS.ProcessEnv;
  /**
   * 开单口子。缺省是 {@link logOnlyTicketPorts}（只落日志）；生产只在进程入口 `bin.ts` 显式传
   * {@link ticketPorts}（`cli` 只透传，不装配）。`paseo send` 与写 spec 只在显式注入时才会发生。
   */
  readonly ticket?: TicketPorts;
  readonly leasePort?: LeasePort;
  readonly heartbeat?: (job: HeartbeatJob) => () => Promise<void>;
  readonly emit?: (root: string, line: string) => void;
}

/** 锁忙时把主树 HEAD 记进待跑队列：非空、不是基线、且不在队列里才追加。 */
async function enqueueOnBusy(host: Host, noteLine: (line: string) => void): Promise<void> {
  const head = host.git.head(host.root);
  if (head === "") {
    noteLine("锁忙：读不到 HEAD，不入待跑队列");

    return;
  }

  const base = await readBase(host);
  if (base.value === head) {
    noteLine(`锁忙：main ${shortSha(head)} 已是基线，不入待跑队列`);

    return;
  }

  const result = await enqueuePending(host, head);
  if (result.failure !== null) {
    noteLine(`待跑队列没写进去：${result.failure}`);

    return;
  }

  if (!result.added) {
    noteLine(`锁忙：main ${shortSha(head)} 已在待跑队列，不重复入队`);

    return;
  }

  for (const dropped of result.dropped) {
    noteLine(`待跑队列已满（上限 ${String(PENDING_MAX)}）：丢弃最旧的 ${shortSha(dropped)}`);
  }

  noteLine(`锁忙：main ${shortSha(head)} 入待跑队列（${String(result.shas.length)} 条）`);
}

/**
 * 看护者入口：主 worktree 自守 → 单槽锁 → 锁忙入队 / 拿到锁按待跑队列补跑并跑当前 HEAD。
 */
export async function kickMain(host: Host, deps: KickDeps = {}): Promise<number> {
  const root = host.root;
  const now = deps.now ?? Date.now();
  const clock = deps.clock ?? Date.now;
  const cacheDir = mutateCacheDir(host);
  const logPath = join(cacheDir, LOG_FILE);
  const noteLine = (line: string): void => {
    note(logPath, line, clock());
    (
      deps.emit ??
      ((_root, text) => host.log.emit("kick", { lane: "info", kind: "kick", data: { line: text } }))
    )(root, line);
  };

  // 缺注入时也只落日志：测试漏传口子不能变成真的 `paseo send` + 真的写 spec。
  const ticket = deps.ticket ?? logOnlyTicketPorts(noteLine);

  if (!host.git.isMainWorktree(root)) {
    noteLine(`跳过（非主 worktree）：${root}`);

    return 0;
  }

  const owner = leaseOwnerNow(process.pid, now);
  const lock = await acquireMutationLease(host, owner, { port: deps.leasePort });
  if (lock.kind === "busy") {
    noteLine(`${leaseBusyLine(lock.owner, leaseRemedyLine(host))}：本次不启动，立刻退出`);
    await enqueueOnBusy(host, noteLine);

    return 0;
  }

  if (lock.kind === "unavailable") {
    noteLine(`锁服务不可达（${lock.reason}）：本次不启动（fail-closed），立刻退出`);

    return 1;
  }

  noteLine(`看护者启动（pid ${String(process.pid)}，锁 KV ${mutationLeaseUrl(host)}）`);
  const stopHeartbeat = (deps.heartbeat ?? startLeaseHeartbeat)({
    urls: heartbeatUrlsOf(host.kv),
    owner,
    logPath: leaseLogPath(host),
  });

  const headNow = (): string => host.git.head(root);
  const agentId = agentIdOf(deps.env ?? process.env);
  let stage = "启动前自愈";

  try {
    healBeforeRound(root, noteLine);
    stage = "跑轮 / 写摘要";

    return await runKick(host, {
      clock,
      ticket,
      agentId,
      cacheDir,
      logPath,
      note: noteLine,
      ...(deps.mutate === undefined ? {} : { mutate: deps.mutate }),
    });
  } catch (error) {
    const reason = messageOf(error);
    noteLine(`看护者未完成（${stage}）：${reason}`);

    const failedAt = clock();

    return ticketAfterFailure({
      stage,
      reason,
      head: headNow,
      openTicket: (facts) => {
        openTicket({
          facts,
          now: failedAt,
          agentId,
          ports: ticket,
          note: noteLine,
        });
      },
      note: noteLine,
    });
  } finally {
    await stopHeartbeat();
    noteLine(await releaseMutationLease(host, owner, { port: deps.leasePort }));
  }
}

/** 装配后的一轮看护：当前 HEAD 与待跑队列合并 → 按序补跑 → 出队 → 开单。 */
interface KickOptions {
  readonly clock: () => number;
  readonly ticket: TicketPorts;
  readonly agentId: string | null;
  readonly cacheDir: string;
  readonly logPath: string;
  readonly note: (line: string) => void;
  readonly mutate?: MutationPort;
}

/** 待跑条目是否已经过期：sha 不存在，或已被基线覆盖（base 是它的后代）。 */
async function stalePendingReason(host: Host, sha: string): Promise<string | null> {
  if (host.git.revParse(host.root, sha) === "") {
    return "revParse 读不出来";
  }

  const base = (await readBase(host)).value;
  if (base !== null && host.git.isAncestor(host.root, sha, base)) {
    return `已被基线 ${shortSha(base)} 覆盖`;
  }

  return null;
}

async function dropPending(
  host: Host,
  sha: string,
  noteLine: (line: string) => void,
): Promise<void> {
  const removed = await dequeuePending(host, sha);
  if (removed.failure !== null) {
    noteLine(`待跑队列出队没写成（${shortSha(sha)}）：${removed.failure}`);
  }
}

/** 一轮跑完就落结论：通过静默；没过 / 没跑成就开单（同键走追加）。 */
async function recordOutcome(options: KickOptions, outcome: RoundOutcome): Promise<void> {
  const facts = ticketFactsOf(outcome.facts);
  if (facts === null) {
    return;
  }

  const result = await openTicket({
    facts,
    now: options.clock(),
    agentId: options.agentId,
    ports: options.ticket,
    note: options.note,
  });

  if (result.step !== null) {
    appendSummaryLine(
      options.cacheDir,
      options.logPath,
      `- 开单未完成（${result.step}）：${result.reason ?? "原因未知"}`,
    );
  }
}

interface WorkItem {
  readonly sha: string;
  readonly fromQueue: boolean;
}

/**
 * 拿到锁后的调度：FIFO 跑完待跑队列再跑当前 HEAD（当前 HEAD 已在队列则只跑队列）；
 * 每跑完 / 丢弃一个就出队，队列清空后返回最后一轮退出码。
 */
export async function runKick(host: Host, options: KickOptions): Promise<number> {
  const initial = await readPending(host);
  if (!initial.ok) {
    options.note(`待跑队列读不出来：${initial.reason}（只跑当前 HEAD）`);
  }

  const queued = initial.ok ? initial.shas : [];
  const head = host.git.head(host.root);
  const work: WorkItem[] = queued.map((sha) => ({ sha, fromQueue: true }));
  if (head !== "" && !queued.includes(head)) {
    work.push({ sha: head, fromQueue: false });
  }

  if (work.length === 0) {
    work.push({ sha: "", fromQueue: false });
  }

  const processed = new Set<string>();
  let code = 0;

  for (;;) {
    const item = work.shift();
    if (item === undefined) {
      const more = await readPending(host);
      if (!more.ok) {
        options.note(`待跑队列读不出来：${more.reason}`);
        break;
      }

      for (const sha of more.shas.filter((entry) => processed.has(entry))) {
        await dropPending(host, sha, options.note);
      }

      const fresh = more.shas.filter((entry) => !processed.has(entry));
      if (fresh.length === 0) {
        break;
      }

      for (const sha of fresh) {
        work.push({ sha, fromQueue: true });
      }

      continue;
    }

    if (processed.has(item.sha)) {
      if (item.fromQueue) {
        await dropPending(host, item.sha, options.note);
      }

      continue;
    }

    if (item.fromQueue) {
      const stale = await stalePendingReason(host, item.sha);
      if (stale !== null) {
        options.note(`丢弃待跑条目 ${shortSha(item.sha)}：${stale}`);
        await dropPending(host, item.sha, options.note);
        processed.add(item.sha);
        continue;
      }
    }

    const outcome = await runRound({
      host,
      sha: item.sha,
      startAt: options.clock(),
      cacheDir: options.cacheDir,
      logPath: options.logPath,
      mutate:
        options.mutate ??
        ((run) =>
          runMutationOutcome({ ...run, root: run.root }, host.guardScript, host.guardPlan)),
      note: options.note,
      clock: options.clock,
    });
    code = outcome.code;
    await recordOutcome(options, outcome);
    processed.add(item.sha);
    await dropPending(host, item.sha, options.note);
  }

  return code;
}

/** `kick` 的默认仓库根：调用方的 cwd。 */
export function defaultRoot(): string {
  return resolve(process.cwd());
}
