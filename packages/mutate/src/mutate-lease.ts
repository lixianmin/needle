/**
 * 变异车道的单槽锁：foreman KV 里的一把租约（`mutation.lock`），所有 worktree、所有机器共用。
 *
 * 为什么从文件锁换成 KV（spec `11-26T05-17-kv-mutation-lock`，台账 `t-25x5p61b`）：文件锁与分布式锁
 * 有同一批难问题（GC 停顿、进程暂停、网络抖动、时钟漂移），而车道不只有「同机几个 worktree」，
 * 还有 stryker 沙箱与别的机器；一个中心进程里的键比某个 worktree 里的文件更容易被所有车道看见。
 * AGENTS.md §11.2「不许另起第二把锁」：换掉，不是并存。
 *
 * 本文件**只有判定**：网络、时钟、写日志全由调用方注入（真实现是 `scripts/mutate-lock.ts`）。
 * 该有变异分数的逻辑必须住在这里——留在 `scripts/` 就永远没有分数（今晚的教训）。
 *
 * 锁的值是 `{pid, startedAt, host}`：
 * - `pid` 只有**本机**才有意义，异机取到锁只能按 TTL 判（见 {@link judgeLease}）；
 * - `startedAt` 只用来认「这是不是同一把租约」（心跳续期、释放前比对），**不参与判活**：
 *   存活由 server 侧 TTL 表达，键还在就说明心跳还在（是否还活着交给 `pid` 与 TTL）。
 * - `host` 是必须的：没有它，「本机」与「异机」分不开，判活就只能退化成只看 TTL。
 */

/**
 * TTL：180 秒。取值理由：
 *
 * - 临界区是 20 分钟量级（实测一轮全量 19 分 58 秒），任何固定租约都会被跑穿，所以必须靠心跳续；
 * - 心跳间隔 {@link LEASE_HEARTBEAT_INTERVAL_MS} 30 秒 ⇒ TTL 是它的 6 倍（spec 要求 > 2 倍）：
 *   机器被 stryker 占满（4 个 worker / 10 核）时心跳线程可能被推迟，允许**连丢 5 拍**才断锁；
 * - 反过来，持有者被 `kill -9` 后最坏 180 秒才自然过期。可接受：同机接管走 pid 探活是立刻的
 *   （{@link judgeLease}），180 秒只约束「异机 / 探活失效」那条退化路径，而两条车道本来就要等
 *   20 分钟量级的一轮。
 */
export const LEASE_TTL_SECONDS = 180;

/**
 * 心跳间隔：30 秒。理由：一次心跳是一次本机 HTTP 往返（毫秒级），20 分钟一轮约 40 次，
 * 对 server 是噪声级；30 秒也给「心跳线程被调度推迟」留了足够余量（TTL 是它的 6 倍）。
 */
export const LEASE_HEARTBEAT_INTERVAL_MS = 30_000;

/** 等锁的轮询间隔：AGENTS.md §11.2「每秒轮询、不设超时」。 */
export const LEASE_WAIT_INTERVAL_MS = 1_000;

/** 键名：与 `mutation.base` / `mutation.uncovered` 同一个命名空间。 */
export const LEASE_KEY = "mutation.lock";

/** 一把租约的属主。`host` 让「本机」可判，`pid` 只在本机有意义。 */
export interface LeaseOwner {
  readonly pid: number;
  readonly startedAt: string;
  readonly host: string;
}

/**
 * KV 调用结果：**失败带原因、不抛**。锁的判定必须能区分「没人持锁」与「问不到」——
 * 两者混成一个值，服务器不可达时的行为就只能靠猜（见 `scripts/mutate-lock.ts` 的 fail-closed）。
 */
type KvResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

/**
 * 租约存取的四个动作（真实现是 KV 的 HTTP 客户端，用例用内存替身）。
 *
 * `take` 是 `SET … NX` + TTL：返回「抢到没抢到」。`renew` 是 `SET` + TTL（覆盖同一个键）。
 * `release` 是删键——调用方必须先读、比对，不能盲删（见 {@link releaseLease}）。
 */
export interface LeasePort {
  readonly read: () => Promise<KvResult<string | null>>;
  readonly take: (value: string) => Promise<KvResult<boolean>>;
  readonly renew: (value: string) => Promise<KvResult<boolean>>;
  readonly release: () => Promise<KvResult<boolean>>;
}

/** 判活只有这一处口径：拿到的内容怎么解释成「有没有人在跑」。 */
type LeaseVerdict = "free" | "busy" | "stale";

interface LeaseJudgement {
  readonly verdict: LeaseVerdict;
  /** 读出来的属主；内容读不懂时为 `null`（与「没有锁」不是一回事，见 {@link judgeLease}）。 */
  readonly owner: LeaseOwner | null;
}

/** 解析锁值；坏 JSON / 缺字段 / 字段类型不对一律 `null`（当作「内容不可判」）。 */
export function parseLeaseOwner(text: string): LeaseOwner | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }

  const { pid, startedAt, host } = raw as Record<string, unknown>;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
    return null;
  }

  if (typeof startedAt !== "string" || startedAt === "") {
    return null;
  }

  if (typeof host !== "string" || host === "") {
    return null;
  }

  return { pid, startedAt, host };
}

/** 锁值的序列化形态：一行 JSON（值要能被人 `curl` 出来直接读）。 */
export function serializeLeaseOwner(owner: LeaseOwner): string {
  return `${JSON.stringify(owner)}\n`;
}

/** 两份内容是不是同一把租约：三个字段全同才算（`startedAt` 精确到毫秒，够区分同一 pid 的两次跑）。 */
export function sameLeaseOwner(a: LeaseOwner | null, b: LeaseOwner | null): boolean {
  if (a === null || b === null) {
    return false;
  }

  return a.pid === b.pid && a.startedAt === b.startedAt && a.host === b.host;
}

/** 日志里指代属主的一小句：人不该为了看「谁在跑」去解 JSON。 */
export function leaseOwnerLine(owner: LeaseOwner | null): string {
  return owner === null ? "属主未知" : `pid ${String(owner.pid)}@${owner.host}`;
}

/**
 * 抢锁失败那句人话：读得出属主就说「谁在跑」，读不懂就给可执行处置。
 *
 * `remedy` 由装配层给：只有它知道 KV 地址，core 里不碰地址。
 */
export function leaseBusyLine(owner: LeaseOwner | null, remedy: string): string {
  return owner === null
    ? `锁值读不懂（属主未知）：${remedy}`
    : `已有作业在跑（${leaseOwnerLine(owner)}）`;
}

/**
 * 这份锁值算「有人在跑」吗？判据三条：
 *
 * 1. 键不存在（`null`，TTL 到期后 server 就是回这个）→ 空闲；
 * 2. 内容读不懂 → **占着**（不是残骸）：盲抢一份读不懂的值，等于把可能正在跑的别人的锁吞掉。
 *    这里**不能假设「值一定有 TTL」**：TTL 只由本仓的写入带上，通用 KV 允许写无 TTL 的值，
 *    那样的键不会自己消失。所以读不懂时不猜属主，调用方要把「删哪个键、怎么删」写给看日志的人
 *    （{@link leaseBusyLine} + 装配层的 `remedy`）；猜错属主去抢就会吞掉别人的锁；
 * 3. `host` 不是本机 → **占着，且判活退化**：pid 只有本机才能探，异机的
 *    「进程还活着」问不到，只能信 server 侧的 TTL（键还在 = 最后一次心跳在 180 秒内）。
 *    这就是跨机时判活的退化点，写在这里免得以后有人以为异机也能探活；
 * 4. `host` 是本机 → 查 `pid` 探活：活着算占着，已死**立刻**算残骸（`kill -9` 的接管不等 TTL）。
 */
export function judgeLease(
  text: string | null,
  ctx: { readonly host: string; readonly alive: (pid: number) => boolean },
): LeaseJudgement {
  if (text === null) {
    return { verdict: "free", owner: null };
  }

  const owner = parseLeaseOwner(text);
  if (owner === null) {
    return { verdict: "busy", owner: null };
  }

  if (owner.host !== ctx.host) {
    return { verdict: "busy", owner };
  }

  return { verdict: ctx.alive(owner.pid) ? "busy" : "stale", owner };
}

/** 抢锁的结果。`unavailable` 与 `busy` 必须分开：前者是「问不到」，后者是「别人在跑」。 */
export type AcquireResult =
  | { readonly kind: "acquired"; readonly owner: LeaseOwner }
  | { readonly kind: "busy"; readonly owner: LeaseOwner | null }
  | { readonly kind: "unavailable"; readonly reason: string };

/**
 * 抢租约：读 → 判 → `SET NX`。
 *
 * 判成残骸（本机 pid 已死）时先删再抢。这里是人类 2026-11-25 明确接受的那个窗口：
 * 「判活」与「抢占」之间不是一步原子操作，最坏会有一瞬间两个进程都以为自己持锁。
 * KV 没有 CAS，DELETE 也不带「值没变才删」——**接受，不假装解决**。窗口窄到毫秒级，
 * 而真正的护栏是心跳（{@link renewLease}）与 TTL：谁先发现「值不是自己的」，谁就收手。
 */
export async function acquireLease(
  port: LeasePort,
  owner: LeaseOwner,
  ctx: { readonly host: string; readonly alive: (pid: number) => boolean },
): Promise<AcquireResult> {
  const current = await port.read();
  if (!current.ok) {
    return { kind: "unavailable", reason: current.reason };
  }

  const judged = judgeLease(current.value, ctx);
  if (judged.verdict === "busy") {
    return { kind: "busy", owner: judged.owner };
  }

  if (judged.verdict === "stale") {
    const cleared = await port.release();
    if (!cleared.ok) {
      return { kind: "unavailable", reason: cleared.reason };
    }
  }

  const taken = await port.take(serializeLeaseOwner(owner));
  if (!taken.ok) {
    return { kind: "unavailable", reason: taken.reason };
  }

  if (taken.value) {
    return { kind: "acquired", owner };
  }

  // `SET NX` 没抢到：别人在这几毫秒里先建好了锁，把他的属主读出来给调用方看。
  const after = await port.read();
  if (!after.ok) {
    return { kind: "unavailable", reason: after.reason };
  }

  return { kind: "busy", owner: judgeLease(after.value, ctx).owner };
}

/** 续租的结果：`lost` = 这把租约已经不是自己的了（心跳必须停手）。 */
type RenewResult =
  | { readonly kind: "renewed" }
  | { readonly kind: "lost"; readonly reason: string }
  | { readonly kind: "unavailable"; readonly reason: string };

/**
 * 心跳续 TTL：**先读再比，是自己的才写**。
 *
 * 这一步是分布式锁唯一会互杀的地方。两种窗口各有一条护栏：
 *
 * - **TTL 刚好过期、心跳还在**：server 已回 `null`，另一个车道可能就在这几毫秒里抢到了新锁。
 *   盲 `SET` 会把它的锁吞掉（两个作业同时跑、写同一份 `reports/mutation/`）。所以这里读到
 *   `null` 或读到的属主不是自己，一律判 `lost`，**一个字都不写**，心跳循环随即退出。
 * - **心跳停了、TTL 还没到**：键还在，观察方判 `busy`（{@link judgeLease}），不会抢；
 *   自己发现读不到/读不懂也判 `lost`，不覆盖一份自己不认识的锁。
 */
export async function renewLease(port: LeasePort, mine: LeaseOwner): Promise<RenewResult> {
  const current = await port.read();
  if (!current.ok) {
    return { kind: "unavailable", reason: current.reason };
  }

  if (current.value === null) {
    return { kind: "lost", reason: "租约已被 TTL 清掉（心跳漏了至少一个 TTL）" };
  }

  const observed = parseLeaseOwner(current.value);
  if (!sameLeaseOwner(observed, mine)) {
    return { kind: "lost", reason: `租约已换人（现在是 ${leaseOwnerLine(observed)}）` };
  }

  const written = await port.renew(serializeLeaseOwner(mine));
  if (!written.ok) {
    return { kind: "unavailable", reason: written.reason };
  }

  if (!written.value) {
    // `renew` 不带 `nx`，server 本该恒回 `written: true`；回了 false 说明这一次没写进去——
    // TTL 没被续上。按失败处置（心跳会重试），不要当成「续上了」。
    return { kind: "unavailable", reason: "续期没写进去（written=false）：TTL 没被续上" };
  }

  return { kind: "renewed" };
}

/** 释放的结果：`not-mine` = 已经不归自己了，**不能删**（删了就是吞掉别人的锁）。 */
export type ReleaseResult =
  | { readonly kind: "released" }
  | { readonly kind: "not-mine"; readonly owner: LeaseOwner | null }
  | { readonly kind: "unavailable"; readonly reason: string };

/** 释放租约：先读再比，是自己的才删；键已经消失也算释放掉了。 */
export async function releaseLease(port: LeasePort, mine: LeaseOwner): Promise<ReleaseResult> {
  const current = await port.read();
  if (!current.ok) {
    return { kind: "unavailable", reason: current.reason };
  }

  if (current.value === null) {
    return { kind: "released" };
  }

  const observed = parseLeaseOwner(current.value);
  if (!sameLeaseOwner(observed, mine)) {
    return { kind: "not-mine", owner: observed };
  }

  const deleted = await port.release();

  return deleted.ok ? { kind: "released" } : { kind: "unavailable", reason: deleted.reason };
}

/** 等锁的注入面：只用来睡眠与打一行「在等」，不参与判定。 */
interface LeaseWait {
  readonly sleep: (ms: number) => Promise<void>;
  readonly note: (line: string) => void;
  /** 读不懂锁值时贴给人照抄的那句（键名 + 删键命令）：地址只有装配层知道。 */
  readonly remedy: string;
}

/**
 * 「在等」那行。**读不懂的锁值必须给可执行处置**：TTL 只由本仓的写入带上，通用 KV 能写无 TTL
 * 的值，那样的 `mutation.lock` 不会自己消失——只说「属主未知」，人只会一直等下去。
 */
function busyNoteLine(owner: LeaseOwner | null, remedy: string): string {
  const poll = `每 ${String(LEASE_WAIT_INTERVAL_MS / 1_000)} 秒轮询等，不设超时`;

  return owner === null
    ? `${leaseBusyLine(owner, remedy)}；不删就一直轮询等，不设超时`
    : `锁被占用（${leaseOwnerLine(owner)}），${poll}`;
}

export type LeaseWaitResult =
  | { readonly kind: "acquired"; readonly waitedMs: number }
  | { readonly kind: "unavailable"; readonly reason: string };

/**
 * 每秒轮询直到拿到锁，**不设超时**（等完整一轮全量约 20 分钟是有意义的等待）。
 *
 * 只有 `busy` 才等：`unavailable`（服务器不可达）立刻返回原因，由调用方按 fail-closed 处置——
 * 拿不到锁的判据都不存在时，等下去只会把车道挂死在没有信号的地方。
 */
export async function waitForLease(
  port: LeasePort,
  owner: LeaseOwner,
  ctx: {
    readonly host: string;
    readonly alive: (pid: number) => boolean;
    readonly wait: LeaseWait;
  },
): Promise<LeaseWaitResult> {
  let waitedMs = 0;
  let announced = false;

  for (;;) {
    const result = await acquireLease(port, owner, ctx);
    if (result.kind === "acquired") {
      return { kind: "acquired", waitedMs };
    }

    if (result.kind === "unavailable") {
      return { kind: "unavailable", reason: result.reason };
    }

    if (!announced) {
      // 只在第一次轮询时打一行：等完整一轮全量会刷屏。
      ctx.wait.note(busyNoteLine(result.owner, ctx.wait.remedy));
      announced = true;
    }

    await ctx.wait.sleep(LEASE_WAIT_INTERVAL_MS);
    waitedMs += LEASE_WAIT_INTERVAL_MS;
  }
}
