import { afterEach, describe, expect, test } from "bun:test";

import { createMetrics } from "../src/metrics.js";

const originalProcess = globalThis.process;

const originalPerformance = globalThis.performance;

afterEach(() => {
  globalThis.process = originalProcess;
  globalThis.performance = originalPerformance;
});

describe("createMetrics", () => {
  test("Node 上返回真实读数", async () => {
    const snapshot = await createMetrics({ now: () => 5000 }).read();
    expect(snapshot.runtime).toBe("node");
    expect(snapshot.uptimeMs).toBe(0);
    expect(typeof snapshot.rss).toBe("number");
  });

  test("uptimeMs 是当前时间减创建时间", async () => {
    let clock = 1000;
    const metrics = createMetrics({ now: () => clock });
    clock = 1500;
    const snapshot = await metrics.read();
    expect(snapshot.uptimeMs).toBe(500);
  });

  test("process 不存在时走 workers 分支而不炸", async () => {
    globalThis.process = undefined as unknown as NodeJS.Process;
    const snapshot = await createMetrics({ now: () => 1 }).read();
    expect(snapshot.runtime).toBe("workers");
  });

  test("有 memoryUsage 但 performance 不存在时不炸", async () => {
    globalThis.process = {
      memoryUsage: () => ({ rss: 11, heapUsed: 22 }),
    } as unknown as NodeJS.Process;
    globalThis.performance = undefined as unknown as Performance;
    const snapshot = await createMetrics({ now: () => 1 }).read();
    expect(snapshot).toStrictEqual({ runtime: "node", uptimeMs: 0, connections: 0, rss: 11, heapUsed: 22 });
  });

  test("eventLoopUtilization 能力探测与返回值缺失", async () => {
    globalThis.process = {
      memoryUsage: () => ({ rss: 11, heapUsed: 22 }),
    } as unknown as NodeJS.Process;
    globalThis.performance = {
      eventLoopUtilization: () => ({ utilization: 0.5 }),
    } as unknown as Performance;
    const withValue = await createMetrics({ now: () => 1 }).read();
    expect(withValue.loopUtilization).toBe(0.5);

    globalThis.performance = {
      eventLoopUtilization: () => undefined,
    } as unknown as Performance;
    const withoutValue = await createMetrics({ now: () => 1 }).read();
    expect(withoutValue.runtime).toBe("node");
    expect(Object.hasOwn(withoutValue, "loopUtilization")).toBe(true);
  });

  test("没有 process.memoryUsage 时走边缘分支", async () => {
    globalThis.process = {} as unknown as NodeJS.Process;

    const snapshot = await createMetrics({ now: () => 1000, connections: () => 3 }).read();
    expect(snapshot.runtime).toBe("workers");
    expect(snapshot.rss).toBeUndefined();
    expect(snapshot.heapUsed).toBeUndefined();
    expect(snapshot.connections).toBe(3);
  });

  test("同一秒内复用一次探测，跨秒重新读", async () => {
    let clock = 1_000_000;
    const metrics = createMetrics({ now: () => clock });

    const first = await metrics.read();
    const second = await metrics.read();
    expect(first).toBe(second);

    clock += 1000;
    const third = await metrics.read();
    expect(third).not.toBe(first);
  });

  test("缓存边界是 900ms：恰好 900ms 重新探测", async () => {
    let clock = 0;
    const metrics = createMetrics({ now: () => clock });
    const first = await metrics.read();
    clock = 900;
    const second = await metrics.read();
    expect(second).not.toBe(first);
  });

  test("now 为 0 时首次 read 也会建缓存", async () => {
    const metrics = createMetrics({ now: () => 0 });
    const snapshot = await metrics.read();
    expect(snapshot.runtime).toBe("node");
  });
});

describe("时钟回拨", () => {
  test("时间倒退时立刻重新探测，不冻在旧快照", async () => {
    let clock = 1_000_000;
    const metrics = createMetrics({ now: () => clock });
    const first = await metrics.read();

    clock -= 500;
    const second = await metrics.read();
    expect(second).not.toBe(first);
  });
});
