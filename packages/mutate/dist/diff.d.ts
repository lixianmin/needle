import type { Host } from "./host.js";
import { type HeartbeatJob, type LeasePort } from "./lock.js";
/** 注入点：时钟、等待、输出、锁端口、心跳。用例靠它验证「等锁」与回执，不必真睡、真发 HTTP。 */
export interface ScopedEnv {
    readonly now: () => number;
    readonly sleep: (ms: number) => Promise<void>;
    readonly write: (line: string) => void;
    readonly leasePort?: LeasePort;
    readonly heartbeat?: (job: HeartbeatJob) => () => Promise<void>;
}
/** 一次 scoped 运行：`run` 是共用那一段（`runMutation`），这里只决定 `--mutate` 给什么。 */
export interface ScopedRun {
    readonly base: string;
    readonly reportDir: string;
    readonly patterns: readonly string[];
    readonly run: (options: {
        root: string;
        reportDir: string;
        lane: "diff";
        only: string;
    }) => number;
    readonly env?: ScopedEnv;
}
/**
 * 跑一次 scoped 变异；返回 stryker 那一段的退出码。
 *
 * 锁用 `waitForMutationLease`（每秒轮询、不设超时）；锁服务不可达时打印原因并退出 1（fail-closed）。
 */
export declare function runScoped(host: Host, options: ScopedRun): Promise<number>;
