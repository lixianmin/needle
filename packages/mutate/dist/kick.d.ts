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
/** 跑一轮：按固定 sha 建 detached 树，所有读取与 stryker 都落在这棵树里，finally 删树。 */
export declare function runRound(options: RoundOptions): Promise<RoundOutcome>;
/** 摘要追加一行（开单没完成的收口事实）：md 与 kick.log 都要有。 */
export declare function appendSummaryLine(cacheDir: string, logPath: string, line: string): void;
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
 * 看护者入口：主 worktree 自守 → 单槽锁 → 锁忙入队 / 拿到锁按待跑队列补跑并跑当前 HEAD。
 */
export declare function kickMain(host: Host, deps?: KickDeps): Promise<number>;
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
/**
 * 拿到锁后的调度：FIFO 跑完待跑队列再跑当前 HEAD（当前 HEAD 已在队列则只跑队列）；
 * 每跑完 / 丢弃一个就出队，队列清空后返回最后一轮退出码。
 */
export declare function runKick(host: Host, options: KickOptions): Promise<number>;
/** `kick` 的默认仓库根：调用方的 cwd。 */
export declare function defaultRoot(): string;
export {};
