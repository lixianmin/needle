import { describe, expect, test } from "bun:test";

import {
  acquireLease,
  type AcquireResult,
  judgeLease,
  leaseBusyLine,
  LEASE_WAIT_INTERVAL_MS,
  type LeaseOwner,
  leaseOwnerLine,
  type LeasePort,
  parseLeaseOwner,
  releaseLease,
  renewLease,
  sameLeaseOwner,
  serializeLeaseOwner,
  waitForLease,
} from "../src/mutate-lease.js";

const HOST = "box-a";

/** 本机的属主：`alive` 由用例决定。 */
const MINE: LeaseOwner = { pid: 4242, startedAt: "2026-11-26T05:00:00.000Z", host: HOST };

const alive = (): boolean => true;
const dead = (): boolean => false;

/** 一份可控的内存 KV：`raw` 就是「server 上现在存着什么」，含 TTL 过期后的 `null`。 */
function fakeKv(initial: string | null = null) {
  const calls: string[] = [];
  let raw = initial;
  let readReason: string | null = null;
  let takeReason: string | null = null;
  let renewReason: string | null = null;
  let renewIgnored = false;
  let deleteReason: string | null = null;

  const port: LeasePort = {
    read: async () => {
      calls.push("read");
      if (readReason !== null) {
        return { ok: false, reason: readReason };
      }

      return { ok: true, value: raw };
    },
    take: async (value) => {
      calls.push(`take:${value.trim()}`);
      if (takeReason !== null) {
        return { ok: false, reason: takeReason };
      }

      if (raw !== null) {
        return { ok: true, value: false };
      }

      raw = value;

      return { ok: true, value: true };
    },
    renew: async (value) => {
      calls.push(`renew:${value.trim()}`);
      if (renewReason !== null) {
        return { ok: false, reason: renewReason };
      }

      if (renewIgnored) {
        return { ok: true, value: false };
      }

      raw = value;

      return { ok: true, value: true };
    },
    release: async () => {
      calls.push("release");
      if (deleteReason !== null) {
        return { ok: false, reason: deleteReason };
      }

      const existed = raw !== null;
      raw = null;

      return { ok: true, value: existed };
    },
  };

  return {
    port,
    calls,
    seed: (value: string | null) => {
      raw = value;
    },
    stored: () => raw,
    failRead: (reason: string) => {
      readReason = reason;
    },
    failTake: (reason: string) => {
      takeReason = reason;
    },
    failRenew: (reason: string) => {
      renewReason = reason;
    },
    refuseRenew: () => {
      renewIgnored = true;
    },
    failRelease: (reason: string) => {
      deleteReason = reason;
    },
  };
}

describe("parseLeaseOwner", () => {
  test("读得出 pid / startedAt / host", () => {
    const text = serializeLeaseOwner(MINE);

    expect(parseLeaseOwner(text)).toStrictEqual(MINE);
  });

  test("坏 JSON / 不是对象：一律 null", () => {
    expect(parseLeaseOwner("not json")).toBeNull();
    expect(parseLeaseOwner("null")).toBeNull();
    expect(parseLeaseOwner("[1,2]")).toBeNull();
    expect(parseLeaseOwner("42")).toBeNull();
  });

  test("字段类型不对 / 缺字段：一律 null（缺 host 就是旧格式，判活无从判）", () => {
    expect(parseLeaseOwner('{"pid":0,"startedAt":"x","host":"h"}')).toBeNull();
    expect(parseLeaseOwner('{"pid":42.5,"startedAt":"x","host":"h"}')).toBeNull();
    expect(parseLeaseOwner('{"pid":"42","startedAt":"x","host":"h"}')).toBeNull();
    expect(parseLeaseOwner('{"pid":42,"startedAt":"","host":"h"}')).toBeNull();
    expect(parseLeaseOwner('{"pid":42,"startedAt":"x","host":""}')).toBeNull();
    expect(parseLeaseOwner('{"pid":42,"startedAt":"x"}')).toBeNull();
  });
});

describe("sameLeaseOwner", () => {
  test("三个字段全同才算同一把", () => {
    expect(sameLeaseOwner(MINE, { ...MINE })).toBe(true);
    expect(sameLeaseOwner(MINE, { ...MINE, pid: 1 })).toBe(false);
    expect(sameLeaseOwner(MINE, { ...MINE, host: "box-b" })).toBe(false);
    expect(sameLeaseOwner(MINE, { ...MINE, startedAt: "2026-11-26T05:00:00.001Z" })).toBe(false);
  });

  test("任一侧不可判（null）都不算同一把：宁可判丢，不覆盖认不出的锁", () => {
    expect(sameLeaseOwner(null, MINE)).toBe(false);
    expect(sameLeaseOwner(MINE, null)).toBe(false);
    expect(sameLeaseOwner(null, null)).toBe(false);
  });
});

test("leaseOwnerLine：人话里带 host，跨机时能看出是别人", () => {
  expect(leaseOwnerLine(MINE)).toBe("pid 4242@box-a");
  expect(leaseOwnerLine(null)).toBe("属主未知");
});

test("leaseBusyLine：读得出属主就说谁在跑，读不懂就给可执行处置", () => {
  expect(leaseBusyLine(MINE, "remedy")).toBe("已有作业在跑（pid 4242@box-a）");
  expect(leaseBusyLine(null, "remedy")).toBe("锁值读不懂（属主未知）：remedy");
});

describe("judgeLease", () => {
  test("键不存在（TTL 到期）：空闲", () => {
    expect(judgeLease(null, { host: HOST, alive })).toStrictEqual({
      verdict: "free",
      owner: null,
    });
  });

  test("内容读不懂：算占着（不猜属主去抢；盲抢会吞掉别人的锁）", () => {
    expect(judgeLease("not json", { host: HOST, alive })).toStrictEqual({
      verdict: "busy",
      owner: null,
    });
  });

  test("本机 + pid 活着：占着", () => {
    expect(judgeLease(serializeLeaseOwner(MINE), { host: HOST, alive })).toStrictEqual({
      verdict: "busy",
      owner: MINE,
    });
  });

  test("本机 + pid 已死：残骸，立刻可接管（kill -9 不等 TTL）", () => {
    expect(judgeLease(serializeLeaseOwner(MINE), { host: HOST, alive: dead })).toStrictEqual({
      verdict: "stale",
      owner: MINE,
    });
  });

  test("异机：判活退化成只看 TTL——pid 探活结果一律忽略", () => {
    const remote = { ...MINE, host: "box-b" };

    // 探活函数在这条路径上根本不该被调用：异机的 pid 探不到，问了也是错答案。
    const explode = (): boolean => {
      throw new Error("异机不该探 pid");
    };

    expect(judgeLease(serializeLeaseOwner(remote), { host: HOST, alive: explode })).toStrictEqual({
      verdict: "busy",
      owner: remote,
    });
  });
});

describe("acquireLease", () => {
  test("键不存在：SET NX 成功，拿到租约", async () => {
    const kv = fakeKv();

    expect(await acquireLease(kv.port, MINE, { host: HOST, alive })).toStrictEqual({
      kind: "acquired",
      owner: MINE,
    } satisfies AcquireResult);
    expect(parseLeaseOwner(kv.stored() ?? "")).toStrictEqual(MINE);
  });

  test("别人占着：报 busy 并带出属主，一个字都不写", async () => {
    const other: LeaseOwner = { pid: 7, startedAt: "2026-11-26T04:00:00.000Z", host: "box-b" };
    const kv = fakeKv(serializeLeaseOwner(other));

    expect(await acquireLease(kv.port, MINE, { host: HOST, alive })).toStrictEqual({
      kind: "busy",
      owner: other,
    } satisfies AcquireResult);
    expect(kv.calls).toStrictEqual(["read"]);
  });

  test("内容读不懂：报 busy（属主未知），不抢", async () => {
    const kv = fakeKv("not json");

    expect(await acquireLease(kv.port, MINE, { host: HOST, alive })).toStrictEqual({
      kind: "busy",
      owner: null,
    } satisfies AcquireResult);
    expect(kv.calls).toStrictEqual(["read"]);
  });

  test("本机残骸（pid 已死）：先删再抢", async () => {
    const kv = fakeKv(serializeLeaseOwner({ ...MINE, pid: 999_999 }));

    expect(await acquireLease(kv.port, MINE, { host: HOST, alive: dead })).toStrictEqual({
      kind: "acquired",
      owner: MINE,
    } satisfies AcquireResult);
    expect(kv.calls).toStrictEqual(["read", "release", `take:${serializeLeaseOwner(MINE).trim()}`]);
    expect(parseLeaseOwner(kv.stored() ?? "")).toStrictEqual(MINE);
  });

  test("SET NX 没抢到（这几毫秒里别人先建好了）：报 busy 并读回新属主", async () => {
    const kv = fakeKv();
    const rival: LeaseOwner = { pid: 9, startedAt: "2026-11-26T05:00:01.000Z", host: "box-c" };
    // 第一次读是空的，take 的那一刻别人已经写进去了。
    const racing: LeasePort = {
      ...kv.port,
      take: async () => {
        kv.seed(serializeLeaseOwner(rival));

        return { ok: true, value: false };
      },
    };

    expect(await acquireLease(racing, MINE, { host: HOST, alive })).toStrictEqual({
      kind: "busy",
      owner: rival,
    } satisfies AcquireResult);
  });

  test("KV 读不到：unavailable + 原因（不与 busy 混成一个值）", async () => {
    const kv = fakeKv();
    kv.failRead("foreman-server 没回话");

    expect(await acquireLease(kv.port, MINE, { host: HOST, alive })).toStrictEqual({
      kind: "unavailable",
      reason: "foreman-server 没回话",
    } satisfies AcquireResult);
  });

  test("删残骸删不掉：unavailable（不知道怎么处置就别往下走）", async () => {
    const kv = fakeKv(serializeLeaseOwner({ ...MINE, pid: 999_999 }));
    kv.failRelease("回 500");

    expect((await acquireLease(kv.port, MINE, { host: HOST, alive: dead })).kind).toBe(
      "unavailable",
    );
  });

  test("SET NX 自己失败：unavailable", async () => {
    const kv = fakeKv();
    kv.failTake("回 422");

    expect(await acquireLease(kv.port, MINE, { host: HOST, alive })).toStrictEqual({
      kind: "unavailable",
      reason: "回 422",
    } satisfies AcquireResult);
  });

  test("抢输之后连读回属主都读不到：unavailable", async () => {
    const kv = fakeKv();
    let reads = 0;
    const broken: LeasePort = {
      ...kv.port,
      read: async () => {
        reads += 1;
        if (reads === 1) {
          return { ok: true, value: null };
        }

        return { ok: false, reason: "回 500" };
      },
      take: async () => ({ ok: true, value: false }),
    };

    expect(await acquireLease(broken, MINE, { host: HOST, alive })).toStrictEqual({
      kind: "unavailable",
      reason: "回 500",
    } satisfies AcquireResult);
  });
});

describe("renewLease", () => {
  test("值还是自己的：续上 TTL", async () => {
    const kv = fakeKv(serializeLeaseOwner(MINE));

    expect(await renewLease(kv.port, MINE)).toStrictEqual({ kind: "renewed" });
    expect(kv.calls).toStrictEqual(["read", `renew:${serializeLeaseOwner(MINE).trim()}`]);
  });

  test("窗口一（TTL 过期但心跳还在）：键已被 TTL 清掉就判 lost，一个字都不写", async () => {
    // server 侧 TTL 刚到点、另一个车道可能已经抢到新锁：此时盲 SET 就是互杀。
    const kv = fakeKv(null);

    expect(await renewLease(kv.port, MINE)).toStrictEqual({
      kind: "lost",
      reason: "租约已被 TTL 清掉（心跳漏了至少一个 TTL）",
    });
    expect(kv.calls).toStrictEqual(["read"]);
  });

  test("窗口一续（抢锁已换人）：判 lost 且不覆盖新属主", async () => {
    const rival: LeaseOwner = { pid: 9, startedAt: "2026-11-26T05:00:01.000Z", host: "box-c" };
    const kv = fakeKv(serializeLeaseOwner(rival));

    expect(await renewLease(kv.port, MINE)).toStrictEqual({
      kind: "lost",
      reason: "租约已换人（现在是 pid 9@box-c）",
    });
    expect(kv.calls).toStrictEqual(["read"]);
    expect(parseLeaseOwner(kv.stored() ?? "")).toStrictEqual(rival);
  });

  test("值读不懂：判 lost，不去覆盖一份不认识的锁", async () => {
    const kv = fakeKv("not json");

    expect((await renewLease(kv.port, MINE)).kind).toBe("lost");
    expect(kv.calls).toStrictEqual(["read"]);
  });

  test("读不到：unavailable（不猜「我丢了」，也不猜「我还拿着」）", async () => {
    const kv = fakeKv(serializeLeaseOwner(MINE));
    kv.failRead("调不动 curl");

    expect(await renewLease(kv.port, MINE)).toStrictEqual({
      kind: "unavailable",
      reason: "调不动 curl",
    });
  });

  test("写不进去：unavailable", async () => {
    const kv = fakeKv(serializeLeaseOwner(MINE));
    kv.failRenew("回 500");

    expect(await renewLease(kv.port, MINE)).toStrictEqual({
      kind: "unavailable",
      reason: "回 500",
    });
  });

  test("server 回 written=false（没写进去）：按失败处置，不当成续上了", async () => {
    const kv = fakeKv(serializeLeaseOwner(MINE));
    kv.refuseRenew();

    expect(await renewLease(kv.port, MINE)).toStrictEqual({
      kind: "unavailable",
      reason: "续期没写进去（written=false）：TTL 没被续上",
    });
  });
});

describe("releaseLease", () => {
  test("还是自己的：删掉", async () => {
    const kv = fakeKv(serializeLeaseOwner(MINE));

    expect(await releaseLease(kv.port, MINE)).toStrictEqual({ kind: "released" });
    expect(kv.stored()).toBeNull();
  });

  test("键已经消失（TTL 清过了）：也算释放掉了，不必再发一次删", async () => {
    const kv = fakeKv(null);

    expect(await releaseLease(kv.port, MINE)).toStrictEqual({ kind: "released" });
    expect(kv.calls).toStrictEqual(["read"]);
  });

  test("已换人：not-mine，绝不删别人的锁", async () => {
    const rival: LeaseOwner = { pid: 9, startedAt: "2026-11-26T05:00:01.000Z", host: "box-c" };
    const kv = fakeKv(serializeLeaseOwner(rival));

    expect(await releaseLease(kv.port, MINE)).toStrictEqual({ kind: "not-mine", owner: rival });
    expect(kv.calls).toStrictEqual(["read"]);
    expect(parseLeaseOwner(kv.stored() ?? "")).toStrictEqual(rival);
  });

  test("读不到：unavailable（盲删就是吞掉别人的锁）", async () => {
    const kv = fakeKv(serializeLeaseOwner(MINE));
    kv.failRead("没回话");

    expect(await releaseLease(kv.port, MINE)).toStrictEqual({
      kind: "unavailable",
      reason: "没回话",
    });
  });

  test("删不掉：unavailable（调用方照实写「等它自己过期」）", async () => {
    const kv = fakeKv(serializeLeaseOwner(MINE));
    kv.failRelease("回 500");

    expect(await releaseLease(kv.port, MINE)).toStrictEqual({
      kind: "unavailable",
      reason: "回 500",
    });
  });
});

describe("waitForLease", () => {
  const REMEDY = `删掉 KV 的 mutation.lock：curl -s -X POST http://kv.test/api/v1/kv_delete -d '{"key":"mutation.lock"}'`;

  test("被占就每秒轮询：只在第一次打一行，拿到锁就返回等了多久", async () => {
    const rival: LeaseOwner = { pid: 9, startedAt: "2026-11-26T05:00:01.000Z", host: "box-c" };
    const kv = fakeKv(serializeLeaseOwner(rival));
    const notes: string[] = [];
    let slept = 0;

    const waited = await waitForLease(kv.port, MINE, {
      host: HOST,
      alive,
      wait: {
        note: (line) => notes.push(line),
        remedy: REMEDY,
        sleep: async (ms) => {
          slept += ms;
          // 第二次轮询时对方跑完了。
          if (slept === 2 * LEASE_WAIT_INTERVAL_MS) {
            kv.seed(null);
          }
        },
      },
    });

    expect(waited).toStrictEqual({ kind: "acquired", waitedMs: 2 * LEASE_WAIT_INTERVAL_MS });
    expect(notes).toStrictEqual(["锁被占用（pid 9@box-c），每 1 秒轮询等，不设超时"]);
    expect(slept).toBe(2 * LEASE_WAIT_INTERVAL_MS);
  });

  test("锁值读不懂：那行「在等」带可执行处置（键名 + 删键命令），不只说属主未知", async () => {
    const kv = fakeKv("not json");
    const notes: string[] = [];

    await waitForLease(kv.port, MINE, {
      host: HOST,
      alive,
      wait: {
        note: (line) => notes.push(line),
        remedy: REMEDY,
        sleep: async () => {
          kv.seed(null);
        },
      },
    });

    expect(notes).toStrictEqual([`锁值读不懂（属主未知）：${REMEDY}；不删就一直轮询等，不设超时`]);
  });

  test("本机残骸：不等，直接接管", async () => {
    const kv = fakeKv(serializeLeaseOwner({ ...MINE, pid: 999_999 }));
    let slept = 0;

    const waited = await waitForLease(kv.port, MINE, {
      host: HOST,
      alive: dead,
      wait: {
        note: () => undefined,
        remedy: REMEDY,
        sleep: async () => {
          slept += 1;
        },
      },
    });

    expect(waited).toStrictEqual({ kind: "acquired", waitedMs: 0 });
    expect(slept).toBe(0);
  });

  test("服务器不可达：立刻返回原因，不睡（fail-closed 的前提是「立刻知道问不到」）", async () => {
    const kv = fakeKv();
    kv.failRead("foreman-server 回 502");

    const waited = await waitForLease(kv.port, MINE, {
      host: HOST,
      alive,
      wait: {
        note: () => undefined,
        remedy: REMEDY,
        sleep: async () => {
          throw new Error("问不到就不该睡");
        },
      },
    });

    expect(waited).toStrictEqual({ kind: "unavailable", reason: "foreman-server 回 502" });
  });

  test("窗口二（心跳停了但 TTL 未到）：键还在就一直等，不抢", async () => {
    // 属主 pid 活着（被 SIGSTOP / 卡在 GC）时，观察方看不到「心跳停了」，
    // 唯一信号是键还在。这里断言：绝不因为「等太久」就自己接管。
    const kv = fakeKv(serializeLeaseOwner(MINE));
    let slept = 0;

    let waited: string;
    try {
      await waitForLease(
        kv.port,
        { ...MINE, pid: process.pid },
        {
          host: HOST,
          alive,
          wait: {
            note: () => undefined,
            remedy: REMEDY,
            sleep: async () => {
              slept += 1;
              if (slept >= 3) {
                throw new Error("三拍之后仍然在等");
              }
            },
          },
        },
      );
      waited = "没抛";
    } catch (error) {
      waited = (error as Error).message;
    }

    expect(waited).toBe("三拍之后仍然在等");
    expect(slept).toBe(3);
    expect(parseLeaseOwner(kv.stored() ?? "")).toStrictEqual(MINE);
  });
});
