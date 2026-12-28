/**
 * 变异车道的单槽锁：把 KV 口子接到 {@link acquireLease} 一类判定上，并提供心跳线程。
 *
 * 锁在 KV 的 `mutation.lock`（全仓 worktree、所有机器共用一把）：全量看护者、手动全量、
 * 按改动 scoped 的 diff 车道抢的是同一把——两条车道同时跑会抢同一份 `reports/mutation/`，
 * CPU 也会翻倍。
 *
 * **服务器不可达 = fail-closed**：问不到锁就不跑变异。另一条是 fail-open，那会让两条车道
 * 同时写 `reports/mutation/`——报告互相覆盖、分不清是谁的结论；而变异是旁路（不阻断合并），
 * 停一轮的代价只是分数晚一晚。
 */
import type { Host, KvPort } from "./host.js";
import { type AcquireResult, type LeaseOwner, type LeasePort, type LeaseWaitResult } from "./mutate-lease.js";
export { type AcquireResult, LEASE_HEARTBEAT_INTERVAL_MS, LEASE_KEY, LEASE_TTL_SECONDS, LEASE_WAIT_INTERVAL_MS, leaseBusyLine, type LeaseOwner, leaseOwnerLine, type LeasePort, type LeaseWaitResult, parseLeaseOwner, type ReleaseResult, serializeLeaseOwner, } from "./mutate-lease.js";
/** `<git-common-dir>/mutate-cache`：看护者日志、租约日志、变异 worktree 的公共目录。 */
export declare function mutateCacheDir(host: Host): string;
/** 锁在 KV 里的完整 URL：回执与日志写它，人照着就能 `curl` 查现在是谁拿着。 */
export declare function mutationLeaseUrl(host: Host): string;
/**
 * 读不懂锁值时的可执行处置：键名 + 一条能照抄的删键命令（带服务地址）。
 *
 * 为什么不是「等它过期」：TTL 只由**本仓的写入**带上；通用 KV 允许写无 TTL 的值，
 * 那样的 `mutation.lock` 不会自己消失——`kick` 会永久退出 0、diff 车道会永久每秒轮询。
 */
export declare function leaseRemedyLine(host: Host): string;
/** 心跳线程的 KV 端点：从宿主的 KV 口子取两个 URL（都必须是字符串，函数过不了结构化克隆）。 */
export declare function heartbeatUrlsOf(kv: KvPort): HeartbeatKvUrls;
/** 一把刚出生的租约：`startedAt` 只用来认「是不是同一把」，存活由 TTL 与 pid 判定。 */
export declare function leaseOwnerNow(pid?: number, now?: number, host?: string): LeaseOwner;
/** 进程还活着吗：`EPERM` 说明进程在、只是不归我管，也算活。 */
export declare function pidAlive(pid: number): boolean;
/**
 * KV 口子 → 锁口子。
 *
 * `renew` **不带** `nx`：续期是覆盖自己那把（`nx` 只用于第一次抢）；能不能覆盖由 `renewLease`
 * 的先读再比决定，不是靠 KV 的 `nx`。
 */
export declare function kvLeasePort(kv: KvPort): LeasePort;
/** 锁操作的注入面：生产每一项都有缺省，用例只换要看的那几项。 */
interface LeaseOptions {
    /** 观察方的机器名（判活用）；缺省本机。 */
    readonly host?: string;
    readonly port?: LeasePort;
    readonly alive?: (pid: number) => boolean;
}
/** 抢一次锁（不等）：`kick` 与全量轮用它。 */
export declare function acquireMutationLease(host: Host, owner: LeaseOwner, options?: LeaseOptions): Promise<AcquireResult>;
/** 等锁的注入面：diff 车道用，多两个「睡与写」的替身。 */
export interface WaitOptions extends LeaseOptions {
    readonly sleep?: (ms: number) => Promise<void>;
    readonly note?: (line: string) => void;
}
/** 每秒轮询等锁（不设超时）；服务器不可达立刻返回原因。 */
export declare function waitForMutationLease(host: Host, owner: LeaseOwner, options?: WaitOptions): Promise<LeaseWaitResult>;
/**
 * 释放自己那一把，返回一句人话（调用方决定往 stdout 还是 `kick.log` 写）。
 *
 * 不是自己的**不删**：另一个车道可能已经接管，删了就是把它的锁吞掉。
 */
export declare function releaseMutationLease(host: Host, owner: LeaseOwner, options?: LeaseOptions): Promise<string>;
/** 心跳线程要的全部输入（`postMessage` 走一遍结构化克隆，只能用可序列化的值）。 */
export interface HeartbeatJob {
    /**
     * 锁所在的 KV 端点：**只能是字符串**。
     *
     * 这里曾经直接传宿主给的 `KvPort`——它的方法都是闭包，`postMessage` 的结构化克隆拒绝函数，
     * 一启动心跳就抛 `DataCloneError`（2026-12-06 实测）。心跳只需要「读一次 / 续一次」，
     * 所以传两个 URL，线程内用 `fetch` 自己发。
     */
    readonly urls: HeartbeatKvUrls;
    readonly owner: LeaseOwner;
    readonly logPath: string;
}
/** 心跳要用的两个端点（可结构化克隆；`key` 与 TTL 由包里定）。 */
export interface HeartbeatKvUrls {
    readonly read: string;
    readonly set: string;
}
/**
 * 心跳线程自己的 KV 口子：用 `fetch` 打 foreman 的通用 KV（`kv_get` / `kv_set`）。
 *
 * 只实现 `read` 与 `renew` 用的 `set`；`take` / `release` 不该被心跳调用，调用即抛（写错代码要立刻看得见）。
 */
export declare function heartbeatLeasePort(urls: HeartbeatKvUrls): LeasePort;
/**
 * 心跳循环（跑在心跳线程里）：每 {@link LEASE_HEARTBEAT_INTERVAL_MS} 秒续一次 TTL，租约一丢就停手。
 *
 * 第一次续期前先睡满一个间隔：刚抢到的租约还有整个 TTL，不必立刻再写一次。
 *
 * 续期失败分两种：`lost` 立刻返回——继续给别人的锁续命就是两个作业同时跑；
 * `unavailable` 继续重试（服务器重启会回来），但同一种失败最多连打
 * {@link MAX_REPEATED_LEASE_FAILURES} 行，免得把日志写爆。
 */
export declare function startHeartbeatLoop(job: HeartbeatJob, options?: {
    readonly port?: LeasePort;
    readonly sleep?: (ms: number) => Promise<void>;
}): Promise<void>;
/** 心跳线程的最小面：生产是 `new Worker(...)`，用例换成可控的替身。 */
export declare class HeartbeatWorker {
    private _onerror;
    private readonly _postMessage;
    private readonly _terminate;
    constructor(options: {
        readonly onerror?: ((event: unknown) => void) | null;
        readonly postMessage: (job: HeartbeatJob) => void;
        readonly terminate: () => Promise<void>;
    });
    get onerror(): ((event: unknown) => void) | null;
    set onerror(handler: ((event: unknown) => void) | null);
    postMessage(job: HeartbeatJob): void;
    terminate(): Promise<void>;
}
/**
 * 起心跳线程；返回 `stop()`。调用方在 `finally` 里 **`await stop()` 之后才释放锁**。
 *
 * 为什么是线程而不是 `setInterval`：临界区是 `spawnSync` 跑 stryker 的 20 分钟，主线程的
 * 事件循环整个被占死，定时器一次都不会触发。线程与父进程同生共死：父进程被 `kill -9`，
 * 心跳随之中断，租约在 TTL 内自然过期（同机接管还会因为 pid 探活立刻生效）。
 */
export declare function startLeaseHeartbeat(job: HeartbeatJob, spawn?: (entry: URL) => HeartbeatWorker): () => Promise<void>;
/** 心跳日志的落点（相对仓库根的 `<git-common-dir>/mutate-cache`）。 */
export declare function leaseLogPath(host: Host): string;
