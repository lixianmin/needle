/**
 * 看护者（kick）：合并之后在后台跑一轮变异，红了开一张单，通过就推进基线。
 *
 * 流程：先自守「只在主 worktree 踢」→ 抢单槽锁（KV 租约）→ 读基线 → 取 `<base>...HEAD` 的改动
 * → 在临时 worktree 里跑 stryker → 写摘要 → 通过则推进基线，失败则开单。
 *
 * 没跑成（stryker 没产出报告 / 建树失败）不是「未过」：只留根因，不开「分数低」那种单。
 */
import { appendFileSync, mkdirSync } from "node:fs";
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
import { lagTicketFactsOf, type TicketFacts, ticketFactsOf } from "./mutation-ticket.js";
import { mergedScope, type MutationOutcome, readStrykerConfigs, runMutationOutcome } from "./run.js";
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

/** 一轮最多跑几次：main 在本轮期间前进就续跑，连续 3 轮仍落后交人。 */
export const MAX_ROUNDS = 3;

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
  readonly startAt: number;
  readonly cacheDir: string;
  readonly logPath: string;
  readonly patterns: readonly string[];
  readonly breaking: number | null;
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

/** 跑一轮；基底推进只发生在通过时（红了 / 没跑成一律不动）。 */
export async function runRound(options: RoundOptions): Promise<RoundOutcome> {
  const head = options.host.git.head(options.host.root);
  if (head === "") {
    return finish(
      options,
      {
        base: null,
        head: "",
        candidates: [],
        fullLane: false,
        reason: "读不到 HEAD（git rev-parse 失败）",
        error: "读不到 HEAD（git rev-parse 失败）",
        score: null,
        breaking: options.breaking,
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

  const baseRead = await readBase(options.host);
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
      candidates = selectScopedFiles(
        options.host.git.changedFiles(options.host.root, base),
        options.patterns,
      );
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
    breaking: options.breaking,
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
    options.host.prepareTree?.(options.host.root);
    // 收窄轮就是 diff 车道：只是标记，不再拼 `--ignoreStatic`（与 command runner 冲突）。
    outcome = options.mutate({
      root: options.host.root,
      reportDir: join(options.host.root, "reports", stamp),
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
      breaking: breakingOf(options.breaking, outcome),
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

/** 摘要追加一行（续跑掐断的那种「交人」事实）：md 与 kick.log 都要有。 */
export function appendSummaryLine(cacheDir: string, logPath: string, line: string): void {
  mkdirSync(cacheDir, { recursive: true });
  appendFileSync(join(cacheDir, "last-round.md"), `${line}\n`);
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(logPath, `${line}\n`);
}

/** 续跑与三态处置的注入面。 */
export interface WatchDeps {
  readonly round: (startAt: number) => Promise<RoundOutcome>;
  readonly headNow: () => string;
  readonly clock: () => number;
  readonly note: (line: string) => void;
  readonly cacheDir: string;
  readonly logPath: string;
  readonly ticket: TicketPorts;
  readonly agentId: string | null;
  readonly maxRounds?: number;
}

export interface WatchResult {
  readonly code: number;
  readonly rounds: number;
  readonly last: RoundOutcome;
}

/**
 * 跑一轮 → 看 main 有没有前进 → 没前进就处置（红了开单 + 通知）。
 *
 * 每轮跑完立刻落结论：`verdict !== "passed"` 就开单（同一去重键命中则在既有单上追加一行）；
 * 开单成功会通知编排者，**续跑轮也一样**——中间轮没过的结论不能因为后面还有一轮就不落。
 *
 * 前进过就续跑一轮（上限 {@link MAX_ROUNDS}）；超了停手：摘要写「交人」，
 * 同时另开一张「落后」单（独立去重键 `lag:`），不让这个状态只躺在 `kick.log` 里。
 * 通过轮本身静默（不建单、不通知）；落后这一支是例外：通过轮也会为它开单。
 */
export async function watch(deps: WatchDeps): Promise<WatchResult> {
  const maxRounds = deps.maxRounds ?? MAX_ROUNDS;
  let rounds = 1;
  let last = await deps.round(deps.clock());
  await conclude(deps, last);

  let behind: string | null = null;

  for (;;) {
    const now = deps.headNow();
    // 空串 = 读不到 HEAD，不是「main 前进」：照它续跑只会覆盖上一轮真实的结论。
    if (now === "" || now === last.head) {
      break;
    }

    if (rounds >= maxRounds) {
      behind = now;
      break;
    }

    deps.note(`本轮跑的是 ${shortSha(last.head)}，main 已到 ${shortSha(now)}：续跑下一轮`);
    rounds += 1;
    last = await deps.round(deps.clock());
    await conclude(deps, last);
  }

  if (behind !== null) {
    const line = `- 续跑：连续 ${String(maxRounds)} 轮仍落后（main 已到 ${shortSha(behind)}），交人`;
    appendSummaryLine(deps.cacheDir, deps.logPath, line);
    await openLagTicket(deps, last, { rounds, mainHead: behind });
  }

  return { code: last.code, rounds, last };
}

/** 一轮跑完就落结论：通过静默；没过 / 没跑成就开单（同键走追加）。 */
async function conclude(deps: WatchDeps, outcome: RoundOutcome): Promise<void> {
  const facts = ticketFactsOf(outcome.facts);
  if (facts !== null) {
    await openOrAppend(deps, facts);
  }
}

/** 续跑追不上 main：开（或追加）一张落后单，正文带根因行。 */
async function openLagTicket(
  deps: WatchDeps,
  last: RoundOutcome,
  lag: { readonly rounds: number; readonly mainHead: string },
): Promise<void> {
  const facts = lagTicketFactsOf({ facts: last.facts, ...lag });
  if (facts !== null) {
    await openOrAppend(deps, facts);
  }
}

/** 开单；卡住时把卡在哪一步写进摘要（同一条失败路径不重复写第二套）。 */
async function openOrAppend(deps: WatchDeps, facts: TicketFacts): Promise<void> {
  const result = await openTicket({
    facts,
    now: deps.clock(),
    agentId: deps.agentId,
    ports: deps.ticket,
    note: deps.note,
  });

  if (result.step !== null) {
    appendSummaryLine(
      deps.cacheDir,
      deps.logPath,
      `- 开单未完成（${result.step}）：${result.reason ?? "原因未知"}`,
    );
  }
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

/**
 * 看护者入口：主 worktree 自守 → 单槽锁 → 读配置 / 开单口 → `runKick`。
 *
 * 自守不能省：worker worktree 与评审临时树跑的是各自分支的旧代码，抢同一把全局锁只会变异错的树。
 */
export async function kickMain(host: Host, deps: KickDeps = {}): Promise<number> {
  const root = host.root;
  const now = deps.now ?? Date.now();
  const clock = deps.clock ?? Date.now;
  const cacheDir = mutateCacheDir(host);
  const logPath = join(cacheDir, LOG_FILE);
  const noteLine = (line: string): void => {
    note(logPath, line, clock());
    (deps.emit ?? ((_root, text) => host.log.emit("kick", { lane: "info", kind: "kick", data: { line: text } })))(
      root,
      line,
    );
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
    stage = "读 stryker.conf.json";
    // 多配置：候选范围取所有配置的并集；门槛不合并（合并分与单份门槛不可比，摘要逐份印）。
    const config = mergedScope(readStrykerConfigs(root));
    stage = "跑轮 / 写摘要";

    return await runKick(host, {
      startAt: now,
      clock,
      config,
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

/** 装配后的一轮看护：配置 → 一轮 → 续跑 → 开单。锁与主 worktree 的判据留在 `kickMain`。 */
interface KickOptions {
  readonly startAt: number;
  readonly clock: () => number;
  readonly config: { readonly break: number | null; readonly mutate: readonly string[] };
  readonly ticket: TicketPorts;
  readonly agentId: string | null;
  readonly cacheDir: string;
  readonly logPath: string;
  readonly note: (line: string) => void;
  readonly mutate?: MutationPort;
  readonly maxRounds?: number;
}

export async function runKick(host: Host, options: KickOptions): Promise<number> {
  const outcome = await watch({
    round: (startAt) =>
      runRound({
        host,
        startAt,
        cacheDir: options.cacheDir,
        logPath: options.logPath,
        patterns: options.config.mutate,
        breaking: options.config.break,
        mutate:
          options.mutate ??
          ((run) =>
            runMutationOutcome({ ...run, root: run.root }, host.guardScript, host.guardPlan)),
        note: options.note,
        clock: options.clock,
      }),
    headNow: () => host.git.head(host.root),
    clock: options.clock,
    note: options.note,
    cacheDir: options.cacheDir,
    logPath: options.logPath,
    ticket: options.ticket,
    agentId: options.agentId,
    ...(options.maxRounds === undefined ? {} : { maxRounds: options.maxRounds }),
  });

  return outcome.code;
}

/** `kick` 的默认仓库根：调用方的 cwd。 */
export function defaultRoot(): string {
  return resolve(process.cwd());
}
