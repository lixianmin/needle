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

import { appendFileSync, mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import type { Host, KvPort } from "./host.js";
import {
  acquireLease,
  type AcquireResult,
  LEASE_HEARTBEAT_INTERVAL_MS,
  LEASE_KEY,
  LEASE_TTL_SECONDS,
  type LeaseOwner,
  type LeasePort,
  type LeaseWaitResult,
  releaseLease,
  type ReleaseResult,
  renewLease,
  waitForLease,
} from "./mutate-lease.js";

export {
  type AcquireResult,
  LEASE_HEARTBEAT_INTERVAL_MS,
  LEASE_KEY,
  LEASE_TTL_SECONDS,
  LEASE_WAIT_INTERVAL_MS,
  leaseBusyLine,
  type LeaseOwner,
  leaseOwnerLine,
  type LeasePort,
  type LeaseWaitResult,
  parseLeaseOwner,
  type ReleaseResult,
  serializeLeaseOwner,
} from "./mutate-lease.js";

/** 看护日志与租约日志所在目录名（相对 `<git-common-dir>`）：整个仓库一份。 */
const LOCK_DIR = "mutate-cache";

/** 心跳的落点：心跳线程与主进程不共享 stdout（`stdio: "ignore"` 下更没人收），只往这里追加。 */
const LEASE_LOG_FILE = "lease.log";

/** 心跳在 `lease.log` 里最多连打几行同一种失败：服务器长时间挂着时不该把日志写爆。 */
const MAX_REPEATED_LEASE_FAILURES = 3;

/** `<git-common-dir>/mutate-cache`：看护者日志、租约日志、变异 worktree 的公共目录。 */
export function mutateCacheDir(host: Host): string {
  return join(host.git.commonDir(host.root), LOCK_DIR);
}

/** 锁在 KV 里的完整 URL：回执与日志写它，人照着就能 `curl` 查现在是谁拿着。 */
export function mutationLeaseUrl(host: Host): string {
  return host.kv.readUrl(LEASE_KEY);
}

/**
 * 读不懂锁值时的可执行处置：键名 + 一条能照抄的删键命令（带服务地址）。
 *
 * 为什么不是「等它过期」：TTL 只由**本仓的写入**带上；通用 KV 允许写无 TTL 的值，
 * 那样的 `mutation.lock` 不会自己消失——`kick` 会永久退出 0、diff 车道会永久每秒轮询。
 */
export function leaseRemedyLine(host: Host): string {
  return `删掉 KV 的 ${LEASE_KEY}：curl -s -X POST ${host.kv.deleteUrl} -H 'content-type: application/json' -d '{"key":"${LEASE_KEY}"}'`;
}

/** 错误对象的一句话：线程里只用来拼日志。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 心跳线程的 KV 端点：从宿主的 KV 口子取两个 URL（都必须是字符串，函数过不了结构化克隆）。 */
export function heartbeatUrlsOf(kv: KvPort): HeartbeatKvUrls {
  return { read: kv.readUrl(LEASE_KEY), set: kv.setUrl };
}

/** 一把刚出生的租约：`startedAt` 只用来认「是不是同一把」，存活由 TTL 与 pid 判定。 */
export function leaseOwnerNow(
  pid: number = process.pid,
  now: number = Date.now(),
  host: string = hostname(),
): LeaseOwner {
  return { pid, startedAt: new Date(now).toISOString(), host };
}

/** 进程还活着吗：`EPERM` 说明进程在、只是不归我管，也算活。 */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * KV 口子 → 锁口子。
 *
 * `renew` **不带** `nx`：续期是覆盖自己那把（`nx` 只用于第一次抢）；能不能覆盖由 `renewLease`
 * 的先读再比决定，不是靠 KV 的 `nx`。
 */
export function kvLeasePort(kv: KvPort): LeasePort {
  return {
    read: async () => {
      const reply = await kv.read(LEASE_KEY);

      return reply.ok ? { ok: true, value: reply.value } : reply;
    },
    take: async (value) => {
      const reply = await kv.set(LEASE_KEY, value, { nx: true, ttlSeconds: LEASE_TTL_SECONDS });

      return reply.ok ? { ok: true, value: reply.value } : reply;
    },
    renew: async (value) => {
      const reply = await kv.set(LEASE_KEY, value, { ttlSeconds: LEASE_TTL_SECONDS });

      // `written` 透传：它是「这次到底写没写进去」的唯一信号，不能在这里拍成恒 `true`。
      return reply.ok ? { ok: true, value: reply.value } : reply;
    },
    release: async () => {
      const reply = await kv.del(LEASE_KEY);

      return reply.ok ? { ok: true, value: reply.value } : reply;
    },
  };
}

/** 锁操作的注入面：生产每一项都有缺省，用例只换要看的那几项。 */
interface LeaseOptions {
  /** 观察方的机器名（判活用）；缺省本机。 */
  readonly host?: string;
  readonly port?: LeasePort;
  readonly alive?: (pid: number) => boolean;
}

/** 抢一次锁（不等）：`kick` 与全量轮用它。 */
export async function acquireMutationLease(
  host: Host,
  owner: LeaseOwner,
  options: LeaseOptions = {},
): Promise<AcquireResult> {
  return acquireLease(options.port ?? kvLeasePort(host.kv), owner, {
    host: options.host ?? hostname(),
    alive: options.alive ?? pidAlive,
  });
}

/** 等锁的注入面：diff 车道用，多两个「睡与写」的替身。 */
export interface WaitOptions extends LeaseOptions {
  readonly sleep?: (ms: number) => Promise<void>;
  readonly note?: (line: string) => void;
}

/** 每秒轮询等锁（不设超时）；服务器不可达立刻返回原因。 */
export async function waitForMutationLease(
  host: Host,
  owner: LeaseOwner,
  options: WaitOptions = {},
): Promise<LeaseWaitResult> {
  return waitForLease(options.port ?? kvLeasePort(host.kv), owner, {
    host: options.host ?? hostname(),
    alive: options.alive ?? pidAlive,
    wait: {
      sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      note: options.note ?? ((line) => process.stdout.write(`${line}\n`)),
      remedy: leaseRemedyLine(host),
    },
  });
}

/**
 * 释放自己那一把，返回一句人话（调用方决定往 stdout 还是 `kick.log` 写）。
 *
 * 不是自己的**不删**：另一个车道可能已经接管，删了就是把它的锁吞掉。
 */
export async function releaseMutationLease(
  host: Host,
  owner: LeaseOwner,
  options: LeaseOptions = {},
): Promise<string> {
  const result: ReleaseResult = await releaseLease(options.port ?? kvLeasePort(host.kv), owner);

  if (result.kind === "released") {
    return "锁已释放";
  }

  if (result.kind === "not-mine") {
    return `锁已换人（现在是 ${result.owner === null ? "属主未知" : `pid ${String(result.owner.pid)}@${result.owner.host}`}）：不动别人的租约`;
  }

  return `锁没释放掉（${result.reason}）：等它自己过期（${String(LEASE_TTL_SECONDS)} 秒）`;
}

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

/** 心跳请求的超时：与宿主的 KV 口子同量级，卡住的网络不该把线程挂住。 */
const HEARTBEAT_HTTP_TIMEOUT_MS = 5_000;

/**
 * 心跳线程自己的 KV 口子：用 `fetch` 打 foreman 的通用 KV（`kv_get` / `kv_set`）。
 *
 * 只实现 `read` 与 `renew` 用的 `set`；`take` / `release` 不该被心跳调用，调用即抛（写错代码要立刻看得见）。
 */
export function heartbeatLeasePort(urls: HeartbeatKvUrls): LeasePort {
  const setBody = (value: string): string =>
    JSON.stringify({ key: LEASE_KEY, value, ttlSeconds: LEASE_TTL_SECONDS });

  return {
    read: async () => {
      try {
        const response = await fetch(urls.read, {
          signal: AbortSignal.timeout(HEARTBEAT_HTTP_TIMEOUT_MS),
        });
        if (!response.ok) {
          return { ok: false, reason: `kv_get 回 HTTP ${String(response.status)}` };
        }

        const body = (await response.json()) as { readonly value?: unknown };
        const value = typeof body.value === "string" ? body.value : null;

        return { ok: true, value };
      } catch (error) {
        return { ok: false, reason: `kv_get 失败：${messageOf(error)}` };
      }
    },

    take: () => {
      throw new Error("心跳不抢锁：take 不该被调用");
    },

    renew: async (value) => {
      try {
        const response = await fetch(urls.set, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: setBody(value),
          signal: AbortSignal.timeout(HEARTBEAT_HTTP_TIMEOUT_MS),
        });
        if (!response.ok) {
          return { ok: false, reason: `kv_set 回 HTTP ${String(response.status)}` };
        }

        const body = (await response.json()) as { readonly written?: unknown };

        return { ok: true, value: body.written === true };
      } catch (error) {
        return { ok: false, reason: `kv_set 失败：${messageOf(error)}` };
      }
    },

    release: () => {
      throw new Error("心跳不释放锁：release 不该被调用");
    },
  };
}

/** 往 `lease.log` 追加一行；写不进去就算了（心跳是旁路，不能让日志故障把作业弄挂）。 */
function noteLease(logPath: string, line: string): void {
  try {
    mkdirSync(join(logPath, ".."), { recursive: true });
    appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // 日志写不进去不是判定，忽略。
  }
}

/** 心跳间隔的等待：线程里没有别的事，用定时器即可（主线程被 `spawnSync` 占死不影响本线程）。 */
function sleepFor(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 心跳循环（跑在心跳线程里）：每 {@link LEASE_HEARTBEAT_INTERVAL_MS} 秒续一次 TTL，租约一丢就停手。
 *
 * 第一次续期前先睡满一个间隔：刚抢到的租约还有整个 TTL，不必立刻再写一次。
 *
 * 续期失败分两种：`lost` 立刻返回——继续给别人的锁续命就是两个作业同时跑；
 * `unavailable` 继续重试（服务器重启会回来），但同一种失败最多连打
 * {@link MAX_REPEATED_LEASE_FAILURES} 行，免得把日志写爆。
 */
export async function startHeartbeatLoop(
  job: HeartbeatJob,
  options: { readonly port?: LeasePort; readonly sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const port = options.port ?? heartbeatLeasePort(job.urls);
  const sleep = options.sleep ?? sleepFor;
  let lastFailure = "";
  let repeats = 0;

  for (;;) {
    await sleep(LEASE_HEARTBEAT_INTERVAL_MS);
    const result = await renewLease(port, job.owner);

    if (result.kind === "renewed") {
      lastFailure = "";
      repeats = 0;
      continue;
    }

    if (result.kind === "lost") {
      // 只留痕、不硬停本轮：临界区是 `spawnSync`，本线程喊不停 stryker。
      // 但必须停止续期——再写一次就是给别人的锁续命。
      noteLease(
        job.logPath,
        `租约已丢（${result.reason}）：停止心跳，本轮照旧跑完但不覆盖别人的锁`,
      );

      return;
    }

    if (result.reason !== lastFailure) {
      lastFailure = result.reason;
      repeats = 0;
    }

    if (repeats < MAX_REPEATED_LEASE_FAILURES) {
      noteLease(
        job.logPath,
        `续租失败（${result.reason}）：${String(LEASE_TTL_SECONDS)} 秒内还会过期，继续重试`,
      );
    }

    repeats += 1;
  }
}

/** 心跳线程的最小面：生产是 `new Worker(...)`，用例换成可控的替身。 */
export class HeartbeatWorker {
  private _onerror: ((event: unknown) => void) | null;
  private readonly _postMessage: (job: HeartbeatJob) => void;
  private readonly _terminate: () => Promise<void>;

  public constructor(options: {
    readonly onerror?: ((event: unknown) => void) | null;
    readonly postMessage: (job: HeartbeatJob) => void;
    readonly terminate: () => Promise<void>;
  }) {
    this._onerror = options.onerror ?? null;
    this._postMessage = options.postMessage;
    this._terminate = options.terminate;
  }

  public get onerror(): ((event: unknown) => void) | null {
    return this._onerror;
  }

  public set onerror(handler: ((event: unknown) => void) | null) {
    this._onerror = handler;
  }

  public postMessage(job: HeartbeatJob): void {
    this._postMessage(job);
  }

  public terminate(): Promise<void> {
    return this._terminate();
  }
}

/**
 * 起真心跳线程。
 *
 * Bun 的 `Worker` 与 {@link HeartbeatWorker} 用到的三个成员同形；只有 `onerror` 的参数类型是 DOM
 * 的 `ErrorEvent`，与替身共用的窄面不一致，所以转一层。
 */
function spawnHeartbeatWorker(entry: URL): HeartbeatWorker {
  return new Worker(entry) as unknown as HeartbeatWorker;
}

/** 错误事件里那句人话：Bun 给的 `message` 可能带整段堆栈，压成一行再写日志。 */
function errorMessageOf(event: unknown): string {
  const message = (event as { readonly message?: unknown }).message;

  return typeof message === "string" && message !== ""
    ? message.replaceAll(/\s+/gu, " ").trim()
    : "原因不明";
}

/**
 * 起心跳线程；返回 `stop()`。调用方在 `finally` 里 **`await stop()` 之后才释放锁**。
 *
 * 为什么是线程而不是 `setInterval`：临界区是 `spawnSync` 跑 stryker 的 20 分钟，主线程的
 * 事件循环整个被占死，定时器一次都不会触发。线程与父进程同生共死：父进程被 `kill -9`，
 * 心跳随之中断，租约在 TTL 内自然过期（同机接管还会因为 pid 探活立刻生效）。
 */
export function startLeaseHeartbeat(
  job: HeartbeatJob,
  spawn: (entry: URL) => HeartbeatWorker = spawnHeartbeatWorker,
): () => Promise<void> {
  const worker = spawn(new URL("./heartbeat.js", import.meta.url));
  // 线程起不来 / 消息处理抛错时三条车道照跑，`kick` 的 stdio 又是 ignore：不在这里留一行，
  // 事后完全看不出「谁挂了」。
  worker.onerror = (event) => {
    noteLease(
      job.logPath,
      `心跳线程出错（${errorMessageOf(event)}）：不再续租，${String(LEASE_TTL_SECONDS)} 秒后锁自己过期`,
    );
  };

  worker.postMessage(job);

  return async () => {
    await worker.terminate();
  };
}

/** 心跳日志的落点（相对仓库根的 `<git-common-dir>/mutate-cache`）。 */
export function leaseLogPath(host: Host): string {
  return join(mutateCacheDir(host), LEASE_LOG_FILE);
}
