/**
 * 待跑队列：锁忙时记下主树 HEAD，锁释放后按 FIFO 补跑。
 *
 * 键是 `mutation.pending.<project>`，值是 JSON 字符串数组（sha）；去重、上限
 * {@link PENDING_MAX}，超限丢最旧。队列只存都不存在的历史 sha 靠调度侧按
 * `revParse` 与基线祖先关系丢弃，这里只管读写与容量。
 */
import type { Host } from "./host.js";
/** KV 里待跑队列键名前缀。完整键带工程 id：同一个 foreman 服务上多个仓共用一份 KV。 */
export declare const PENDING_KEY = "mutation.pending";
/** 待跑队列上限：再多说明 main 推得比看护跑得快，留最近 8 个够追。 */
export declare const PENDING_MAX = 8;
/** 某个仓的待跑队列键：`mutation.pending.<project>`。 */
export declare function pendingKeyOf(project: string): string;
/** 读队列的结果：解析失败也落 reason，不抛。 */
export type PendingRead = {
    readonly ok: true;
    readonly shas: readonly string[];
} | {
    readonly ok: false;
    readonly reason: string;
};
/** 入队的结果：added 表示真写进去了；dropped 是因超限被丢的最旧 sha。 */
export interface PendingAdd {
    readonly added: boolean;
    readonly dropped: readonly string[];
    readonly shas: readonly string[];
    readonly failure: string | null;
}
/** 出队的结果：removed 表示队列里原来有它。 */
export interface PendingRemove {
    readonly removed: boolean;
    readonly failure: string | null;
}
/** 把 KV 里的原文解析成 sha 数组：空值算空队列，形状不对算失败。 */
export declare function parsePending(raw: string | null): PendingRead;
/** 读待跑队列。 */
export declare function readPending(host: Host): Promise<PendingRead>;
/** 写待跑队列；成功返回 `null`，失败返回原因。 */
export declare function writePending(host: Host, shas: readonly string[]): Promise<string | null>;
/** 纯计算：把 sha 追加进队列（去重；超限丢最旧，可能一次丢多个）。 */
export declare function appendedPending(shas: readonly string[], sha: string): {
    readonly shas: readonly string[];
    readonly added: boolean;
    readonly dropped: readonly string[];
};
/** 读 → 追加 → 写；读失败时不覆盖既有队列（免得把待跑项抹掉）。 */
export declare function enqueuePending(host: Host, sha: string): Promise<PendingAdd>;
/** 读 → 移除指定 sha → 写；队列里本来没有它就不写。 */
export declare function dequeuePending(host: Host, sha: string): Promise<PendingRemove>;
