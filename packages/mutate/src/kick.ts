/**
 * 看护者（kick）：合并之后在后台跑一轮变异，红了开一张单，通过就推进基线。
 *
 * 流程：先自守「只在主 worktree 踢」→ 抢单槽锁（KV 租约）→ 读基线 → 取 `<base>...HEAD` 的改动
 * → 在临时 worktree 里跑 stryker → 写摘要 → 通过则推进基线，失败则开单。
 *
 * 没跑成（stryker 没产出报告 / 建树失败）不是「未过」：只留根因，不开「分数低」那种单。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { Host } from "./host.js";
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
import {
  baseDegradeReason,
  passedWithoutRun,
  scopeDegradeReason,
  ticketAfterFailure,
  verdictCodeOf,
} from "./mutation-kick.js";
import {
  type RoundFacts,
  type RoundVerdict,
  renderRoundSummary,
} from "./mutation-summary.js";
import { ticketFactsOf } from "./mutation-ticket.js";
import { reportStamp } from "./mutate-args.js";
import { type MutationOutcome, readStrykerConfig, runMutationOutcome } from "./run.js";
import { selectScopedFiles } from "./mutation-diff.js";
import { openTicket, type TicketPorts, ticketPorts } from "./tickets.js";
import { unattributedFailureText } from "./mutation-log-digest.js";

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

/** 独立 worktree 的建 / 删；用例注入假的以钉住调用序列。 */
export interface WorktreePort {
  add(path: string, head: string): void;
  remove(path: string): void;
}

/** 生产实现：`git worktree add --detach` / `git worktree remove --force`（删失败不抛）。 */
export function gitWorktrees(root: string): WorktreePort {
  return {
    add(path: string, head: string) {
      const result = spawnSync("git", ["worktree", "add", "--detach", path, head], {
        cwd: root,
        encoding: "utf8",
      });
      if (result.status !== 0) {
        throw new Error(`git worktree add 失败：${(result.stderr ?? "").trim()}`);
      }
    },

    remove(path: string) {
      spawnSync("git", ["worktree", "remove", "--force", path], { cwd: root, encoding: "utf8" });
    },
  };
}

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
  readonly worktree: WorktreePort;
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

/** 变异树目录名前缀：放在系统临时目录里，见 {@link mutationWorktreePath}。 */
const WORKTREE_PREFIX = "needle-mutate-worktree-";

/**
 * 变异树建在哪：**系统临时目录**，不建在 `<git-common-dir>/mutate-cache` 下。
 *
 * 为什么不放缓存目录（2026-12-06 实测）：缓存目录在 `.git/` 里面，`git worktree add` 出来的树
 * 于是也落在 `.git/` 内——一轮 `bun test` 里凡是起真浏览器、按包名 import 的用例整批失败
 * （46 个，17ms 就挂，dry run 归不到任何用例），而在系统临时目录里同一棵树全绿。
 * 缓存目录仍放 `kick.log` / `last-round.md`：那些是给人看的流水，不参与构建。
 */
export function mutationWorktreePath(options: RoundOptions): string {
  const id = createHash("sha1").update(options.host.root).digest("hex").slice(0, 8);

  return join(tmpdir(), `${WORKTREE_PREFIX}${id}`);
}
/** 变异树里的 `node_modules`：缺省把主仓的那份软链过去。 */
const NODE_MODULES = "node_modules";

/**
 * 缺省的建树准备：主仓有 `node_modules`、变异树没有时，软链过去。
 *
 * 为什么需要：`git worktree add` 出来的树没有 `node_modules`（它在 `.gitignore` 里），
 * 一轮 `bun test` 里凡是按包名 import 或用浏览器的用例都会整批失败，dry run 直接报
 * 「46 failing test(s)」并整轮不产出报告（2026-12-06 实测）。软链而不是装一遍：
 * 依赖已经存在于主仓，装一遍既慢又可能因为 `link:` 相对路径解析不到而失败。
 */
export function linkNodeModules(options: RoundOptions, worktreePath: string): void {
  const source = join(options.host.root, NODE_MODULES);
  const target = join(worktreePath, NODE_MODULES);
  if (!existsSync(source) || existsSync(target)) {
    return;
  }

  try {
    symlinkSync(source, target, "dir");
  } catch (error) {
    // 软链不上就让 dry run 自己报错：这里抛会把「没跑成」念成「看护者挂了」。
    options.note(`软链 ${NODE_MODULES} 失败：${messageOf(error)}`);
  }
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

  const worktreePath = mutationWorktreePath(options);
  let outcome: MutationOutcome | null = null;
  let error: string | null = null;

  try {
    options.worktree.add(worktreePath, head);
    (options.host.prepareTree ?? ((path: string) => linkNodeModules(options, path)))(worktreePath);
    // 收窄轮就是 diff 车道：口径一起走 `--ignoreStatic`，否则分数不可比；退化全量时不带。
    outcome = options.mutate({
      root: worktreePath,
      reportDir: join(options.host.root, "reports", stamp),
      ...(fullLane ? {} : { only: candidates.join(","), lane: "diff" as const }),
    });
  } catch (caught) {
    error = messageOf(caught);
    options.note(`本轮没跑成：${error}`);
  } finally {
    // 失败也要删：留下的树会让下一轮 `worktree add` 直接撞上。
    options.worktree.remove(worktreePath);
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
 * 前进过就续跑一轮（上限 {@link MAX_ROUNDS}），续跑不通知任何人；超了停手并在摘要里写「交人」。
 * 通过则完全静默：不建单、不通知。
 */
export async function watch(deps: WatchDeps): Promise<WatchResult> {
  const maxRounds = deps.maxRounds ?? MAX_ROUNDS;
  let rounds = 1;
  let last = await deps.round(deps.clock());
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
  }

  if (behind !== null) {
    const line = `- 续跑：连续 ${String(maxRounds)} 轮仍落后（main 已到 ${shortSha(behind)}），交人`;
    appendSummaryLine(deps.cacheDir, deps.logPath, line);

    return { code: last.code, rounds, last };
  }

  const facts = ticketFactsOf(last.facts);
  if (facts !== null) {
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

  return { code: last.code, rounds, last };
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
  readonly worktrees?: (root: string) => WorktreePort;
  readonly mutate?: MutationPort;
  readonly env?: NodeJS.ProcessEnv;
  readonly ticket?: (cacheDir: string) => TicketPorts;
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
  let stage = "读 stryker.conf.json";

  try {
    const config = readStrykerConfig(root);
    stage = "装配（worktree / 开单口）";
    const worktree = (deps.worktrees ?? gitWorktrees)(root);
    const ticket = (deps.ticket ?? (() => ticketPorts(host)))(cacheDir);

    stage = "跑轮 / 写摘要";

    return await runKick(host, {
      startAt: now,
      clock,
      config,
      worktree,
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
          ports: (deps.ticket ?? (() => ticketPorts(host)))(cacheDir),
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
  readonly worktree: WorktreePort;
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
        worktree: options.worktree,
        mutate:
          options.mutate ??
          ((run) => runMutationOutcome({ ...run, root: run.root }, host.guardScript)),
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
