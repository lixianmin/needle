/**
 * `@needle/mutate` 的对外面：变异看护的判定与文案，加三个宿主口子。
 *
 * 包里没有传输层：KV / git / 台账都由宿主按 {@link Host} 注入，两个仓共用同一份判定。
 */

export * from "./host.js";
export * from "./lock.js";
export * from "./mutate-args.js";
export * from "./mutate-lease.js";
export * from "./mutation-diff.js";
export * from "./mutation-discipline.js";
export * from "./mutation-kick.js";
export * from "./mutation-log-digest.js";
export * from "./mutation-report.js";
export * from "./mutation-summary.js";
export * from "./mutation-tally.js";
export * from "./mutation-ticket.js";
export * from "./watchdog.js";
