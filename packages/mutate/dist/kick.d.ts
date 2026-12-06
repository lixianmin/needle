import type { Host } from "./host.js";
import { type HeartbeatJob, type LeasePort } from "./lock.js";
import { type RoundFacts, type RoundVerdict } from "./mutation-summary.js";
import { type MutationOutcome } from "./run.js";
import { type TicketPorts } from "./tickets.js";
/** KV 里存基线的键名前缀。完整键带工程 id：一个 foreman 服务上多个仓共用同一份 KV。 */
export declare const BASE_KEY = "mutation.base";
/**
 * 某个仓的基线键：`mutation.base.<project>`。
 *
 * 为什么必须隔离：键是全局的，teacher 与 foreman 同用一个 foreman-server 时，
 * 互相读到对方的 sha，`git diff <别人的 sha>...HEAD` 直接抛「Invalid symmetric difference」，
 * 每轮都退化全量（2026-12-06 实测）。
 */
export declare function baseKeyOf(project: string): string;
/** 一轮最多跑几次：main 在本轮期间前进就续跑，连续 3 轮仍落后交人。 */
export declare const MAX_ROUNDS = 3;
/** 一行状态：打到 stdout，同时追加进 `kick.log`。 */
export declare function note(logPath: string, line: string, now: number): void;
/** 独立 worktree 的建 / 删；用例注入假的以钉住调用序列。 */
export interface WorktreePort {
    add(path: string, head: string): void;
    remove(path: string): void;
}
/** 生产实现：`git worktree add --detach` / `git worktree remove --force`（删失败不抛）。 */
export declare function gitWorktrees(root: string): WorktreePort;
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
/**
 * 变异树建在哪：**系统临时目录**，不建在 `<git-common-dir>/mutate-cache` 下。
 *
 * 为什么不放缓存目录（2026-12-06 实测）：缓存目录在 `.git/` 里面，`git worktree add` 出来的树
 * 于是也落在 `.git/` 内——一轮 `bun test` 里凡是起真浏览器、按包名 import 的用例整批失败
 * （46 个，17ms 就挂，dry run 归不到任何用例），而在系统临时目录里同一棵树全绿。
 * 缓存目录仍放 `kick.log` / `last-round.md`：那些是给人看的流水，不参与构建。
 */
export declare function mutationWorktreePath(options: RoundOptions): string;
/**
 * 缺省的建树准备：主仓有 `node_modules`、变异树没有时，软链过去。
 *
 * 为什么需要：`git worktree add` 出来的树没有 `node_modules`（它在 `.gitignore` 里），
 * 一轮 `bun test` 里凡是按包名 import 或用浏览器的用例都会整批失败，dry run 直接报
 * 「46 failing test(s)」并整轮不产出报告（2026-12-06 实测）。软链而不是装一遍：
 * 依赖已经存在于主仓，装一遍既慢又可能因为 `link:` 相对路径解析不到而失败。
 */
export declare function linkNodeModules(options: RoundOptions, worktreePath: string): void;
/** 跑一轮；基底推进只发生在通过时（红了 / 没跑成一律不动）。 */
export declare function runRound(options: RoundOptions): Promise<RoundOutcome>;
/** 摘要追加一行（续跑掐断的那种「交人」事实）：md 与 kick.log 都要有。 */
export declare function appendSummaryLine(cacheDir: string, logPath: string, line: string): void;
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
export declare function watch(deps: WatchDeps): Promise<WatchResult>;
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
export declare function kickMain(host: Host, deps?: KickDeps): Promise<number>;
/** 装配后的一轮看护：配置 → 一轮 → 续跑 → 开单。锁与主 worktree 的判据留在 `kickMain`。 */
interface KickOptions {
    readonly startAt: number;
    readonly clock: () => number;
    readonly config: {
        readonly break: number | null;
        readonly mutate: readonly string[];
    };
    readonly worktree: WorktreePort;
    readonly ticket: TicketPorts;
    readonly agentId: string | null;
    readonly cacheDir: string;
    readonly logPath: string;
    readonly note: (line: string) => void;
    readonly mutate?: MutationPort;
    readonly maxRounds?: number;
}
export declare function runKick(host: Host, options: KickOptions): Promise<number>;
/** `kick` 的默认仓库根：调用方的 cwd。 */
export declare function defaultRoot(): string;
export {};
