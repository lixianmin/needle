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
 * 每轮跑完立刻落结论：`verdict !== "passed"` 就开单（同一去重键命中则在既有单上追加一行）；
 * 开单成功会通知编排者，**续跑轮也一样**——中间轮没过的结论不能因为后面还有一轮就不落。
 *
 * 前进过就续跑一轮（上限 {@link MAX_ROUNDS}）；超了停手：摘要写「交人」，
 * 同时另开一张「落后」单（独立去重键 `lag:`），不让这个状态只躺在 `kick.log` 里。
 * 通过轮本身静默（不建单、不通知）；落后这一支是例外：通过轮也会为它开单。
 */
export declare function watch(deps: WatchDeps): Promise<WatchResult>;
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
export declare function kickMain(host: Host, deps?: KickDeps): Promise<number>;
/** 装配后的一轮看护：配置 → 一轮 → 续跑 → 开单。锁与主 worktree 的判据留在 `kickMain`。 */
interface KickOptions {
    readonly startAt: number;
    readonly clock: () => number;
    readonly config: {
        readonly break: number | null;
        readonly mutate: readonly string[];
    };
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
