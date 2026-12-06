import type { Host } from "./host.js";
import { type HeartbeatJob, type LeasePort } from "./lock.js";
import { type RoundFacts, type RoundVerdict } from "./mutation-summary.js";
import { type MutationOutcome } from "./run.js";
import { type TicketPorts } from "./tickets.js";
/** KV 里存基线的键名。 */
export declare const BASE_KEY = "mutation.base";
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
