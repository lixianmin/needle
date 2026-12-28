import type { LogRecord } from "@needle/logo";
import { describe, expect, test } from "bun:test";

import {
  createBroadcast,
  createSseResponse,
  DEFAULT_HEARTBEAT_MS,
  parseTopicSpecs,
} from "../src/sse.js";
import { Command, Topic } from "../src/types.js";
import { TEST_VERSION } from "./fixtures.js";

const record = (msg: string): LogRecord => ({ time: 1, level: "info", msg });

const commands: Command[] = [
  new Command({ name: "help", note: "列出命令", run: () => ({ kind: "text", text: "" }) }),
];

const topics: Topic[] = [
  new Topic({ name: "top", note: "cpu", intervalMs: 1000, read: () => ({ cpu: 1 }) }),
  new Topic({ name: "mem", note: "内存", intervalMs: 5000, read: () => ({ rss: 2 }) }),
];

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function readFor(response: Response, ms: number): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return "";
  }

  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + ms;

  while (Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      delay(deadline - Date.now()).then(() => null),
    ]);
    if (chunk === null) {
      break; // 超时
    }

    if (chunk.done) {
      break;
    }

    text += decoder.decode(chunk.value);
  }

  await reader.cancel();
  return text;
}

describe("createBroadcast", () => {
  test("detach 之后计数归零", () => {
    const broadcast = createBroadcast();
    const detach = broadcast.attach({ send: () => {}, close: () => {} });

    expect(broadcast.count()).toBe(1);
    detach();
    expect(broadcast.count()).toBe(0);
  });

  test("没有连接时 sink 是空操作", () => {
    const broadcast = createBroadcast();
    expect(() => broadcast.sink([record("nobody")])).not.toThrow();
    expect(broadcast.count()).toBe(0);
  });

  test("发送失败的连接被摘掉，其他连接照常收到", () => {
    const broadcast = createBroadcast();
    const received: unknown[] = [];
    broadcast.attach({
      send: () => {
        throw new Error("broken");
      },
      close: () => {},
    });
    broadcast.attach({ send: (_event, data) => received.push(data), close: () => {} });

    broadcast.sink([record("live")]);
    expect(broadcast.count()).toBe(1);
    expect(received).toHaveLength(1);
  });

  test("closeAll 关闭所有连接", () => {
    const broadcast = createBroadcast();
    const closed: number[] = [];
    broadcast.attach({ send: () => {}, close: () => closed.push(1) });
    broadcast.attach({ send: () => {}, close: () => closed.push(2) });

    broadcast.closeAll();

    expect(closed).toHaveLength(2);
    expect(broadcast.count()).toBe(0);
  });
});

describe("parseTopicSpecs", () => {
  test("解析名字与间隔，并钳到合法区间", () => {
    const specs = parseTopicSpecs("top:99999,mem:1", topics);
    expect(specs.map((spec) => spec.topic.name)).toEqual(["top", "mem"]);
    expect(specs[0]?.intervalMs).toBe(60_000);
    expect(specs[1]?.intervalMs).toBe(1000);
  });

  test("不带间隔时用默认值；名字两端空白被 trim", () => {
    expect(parseTopicSpecs("mem", topics)[0]?.intervalMs).toBe(5000);
    expect(parseTopicSpecs(" top : 2000 ", topics)).toEqual([
      { topic: topics[0]!, intervalMs: 2000 },
    ]);
    expect(parseTopicSpecs("mem:", topics)[0]?.intervalMs).toBe(1000);
  });

  test("未知名字、空串、纯空白、非数字间隔都按规则处理", () => {
    expect(parseTopicSpecs("nope", topics)).toEqual([]);
    expect(parseTopicSpecs("", topics)).toEqual([]);
    expect(parseTopicSpecs("   ", topics)).toEqual([]);
    expect(parseTopicSpecs(null, topics)).toEqual([]);
    expect(parseTopicSpecs(":1000,top", topics).map((spec) => spec.topic.name)).toEqual(["top"]);
    expect(parseTopicSpecs("top:abc", topics)[0]?.intervalMs).toBe(1000);
  });
});

describe("createSseResponse", () => {
  test("第一帧是 hello，带命令与用户", async () => {
    const response = createSseResponse({
      user: "admin",
      title: "node",
      version: TEST_VERSION,
      commands,
      topics,
      broadcast: createBroadcast(),
      heartbeatMs: 60_000,
    });

    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(response.headers.get("connection")).toBe("keep-alive");

    const text = await readFor(response, 100);
    expect(text.startsWith("event: handshake")).toBe(true);
    const data = text.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
    expect(JSON.parse(data ?? "{}")).toStrictEqual({
      title: "node",
      version: TEST_VERSION,
      user: "admin",
      commands: [{ name: "help", note: "列出命令", args: null }],
      topics: [
        { name: "top", note: "cpu", intervalMs: 1000 },
        { name: "mem", note: "内存", intervalMs: 5000 },
      ],
    });
  });

  test("命令带 args 时握手原样带出", async () => {
    const withArgs = [
      new Command({ name: "auth", note: "登录", args: "<user>", run: () => ({ kind: "text", text: "" }) }),
    ];
    const response = createSseResponse({
      user: "admin",
      title: "node",
      version: TEST_VERSION,
      commands: withArgs,
      topics: [],
      broadcast: createBroadcast(),
      heartbeatMs: 60_000,
    });
    const text = await readFor(response, 100);
    const data = text.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
    expect((JSON.parse(data ?? "{}") as { commands: unknown[] }).commands).toStrictEqual([
      { name: "auth", note: "登录", args: "<user>" },
    ]);
  });

  test("日志帧按批推到流里", async () => {
    const broadcast = createBroadcast();
    const response = createSseResponse({
      user: "admin",
      title: "node",
      version: TEST_VERSION,
      commands,
      topics: [],
      broadcast,
      heartbeatMs: 60_000,
    });

    broadcast.sink([record("live")]);
    const text = await readFor(response, 100);

    expect(text.startsWith("event: handshake")).toBe(true);
    expect(text).toContain("event: log");
    expect(text).toContain('"msg":"live"');
  });

  test("订阅的主题按间隔推送", async () => {
    const response = createSseResponse({
      user: "admin",
      title: "node",
      version: TEST_VERSION,
      commands,
      topics,
      topicSpec: "top:1000",
      broadcast: createBroadcast(),
      heartbeatMs: 60_000,
    });

    const text = await readFor(response, 1200);
    expect(text).toContain("event: topic");
    expect(text).toContain('"name":"top"');
    expect(text).toContain('"data":{"cpu":1}');
  });

  test("主题读失败推错误帧而不是断流；快主题不重叠执行", async () => {
    const originalSet = globalThis.setInterval;
    const originalClear = globalThis.clearInterval;
    const callbacks: Array<() => void> = [];
    globalThis.setInterval = ((fn: () => void) => {
      callbacks.push(fn);
      return { fakeTimer: true };
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = (() => {}) as unknown as typeof clearInterval;
    try {
      const bad = new Topic({
        name: "bad",
        note: "失败主题",
        intervalMs: 1000,
        read: async () => {
          throw new Error("boom");
        },
      });
      const badResponse = createSseResponse({
        user: "admin",
        title: "node",
        version: TEST_VERSION,
        commands: [],
        topics: [bad],
        topicSpec: "bad",
        broadcast: createBroadcast(),
        heartbeatMs: 60_000,
      });
      const badReader = badResponse.body?.getReader();
      await badReader?.read();
      callbacks[0]?.();
      await delay(10);
      const next = await badReader?.read();
      const badText = new TextDecoder().decode(next?.value);
      expect(badText).toContain("event: topic");
      expect(badText).toContain("boom");
      await badReader?.cancel();

      callbacks.length = 0;
      let calls = 0;
      const releases: Array<() => void> = [];
      const slow = new Topic({
        name: "slow",
        note: "慢主题",
        intervalMs: 1000,
        read: async () => {
          calls += 1;
          await new Promise<void>((resolve) => releases.push(resolve));
          return {};
        },
      });
      const slowResponse = createSseResponse({
        user: "admin",
        title: "node",
        version: TEST_VERSION,
        commands: [],
        topics: [slow],
        topicSpec: "slow",
        broadcast: createBroadcast(),
        heartbeatMs: 60_000,
      });
      const slowReader = slowResponse.body?.getReader();
      await slowReader?.read();
      const tick = callbacks[0];
      tick?.();
      await delay(5);
      expect(calls).toBe(1);
      tick?.();
      await delay(5);
      expect(calls).toBe(1);
      for (const release of releases) {
        release();
      }

      await delay(5);
      tick?.();
      await delay(5);
      expect(calls).toBe(2);
      await slowReader?.cancel();
    } finally {
      globalThis.setInterval = originalSet;
      globalThis.clearInterval = originalClear;
    }
  });

  test("默认心跳 2s：短时间内不会发 ping", async () => {
    const response = createSseResponse({
      user: "admin",
      title: "node",
      version: TEST_VERSION,
      commands: [],
      topics: [],
      broadcast: createBroadcast(),
    });
    const text = await readFor(response, 40);
    expect(text).not.toContain(": ping");
  });

  test("定时器没有 unref 方法时也不炸", async () => {
    const originalSet = globalThis.setInterval;
    const originalClear = globalThis.clearInterval;
    globalThis.setInterval = ((_fn: () => void) => ({ fakeTimer: true })) as unknown as typeof setInterval;
    globalThis.clearInterval = (() => {}) as unknown as typeof clearInterval;
    try {
      const response = createSseResponse({
        user: "admin",
        title: "node",
        version: TEST_VERSION,
        commands: [],
        topics: [],
        broadcast: createBroadcast(),
        heartbeatMs: 10,
      });
      expect(response.status).toBe(200);
      await response.body?.cancel();
    } finally {
      globalThis.setInterval = originalSet;
      globalThis.clearInterval = originalClear;
    }
  });

  test("取消读端会清掉全部定时器，且之后定时器回调不再读主题", async () => {
    const originalSet = globalThis.setInterval;
    const originalClear = globalThis.clearInterval;
    const handles: Array<{ id: number }> = [];
    const cleared: unknown[] = [];
    const callbacks: Array<() => void> = [];
    globalThis.setInterval = ((fn: () => void) => {
      callbacks.push(fn);
      const handle = { id: handles.length };
      handles.push(handle);
      return handle;
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = ((handle: unknown) => {
      cleared.push(handle);
    }) as unknown as typeof clearInterval;
    try {
      let reads = 0;
      const fast = new Topic({
        name: "fast",
        note: "",
        intervalMs: 1000,
        read: async () => {
          reads += 1;
          return {};
        },
      });
      const response = createSseResponse({
        user: "admin",
        title: "node",
        version: TEST_VERSION,
        commands: [],
        topics: [fast],
        topicSpec: "fast",
        broadcast: createBroadcast(),
        heartbeatMs: 60_000,
      });
      const reader = response.body?.getReader();
      await reader?.read();
      expect(handles).toHaveLength(2);
      await reader?.cancel();
      expect(cleared).toStrictEqual(handles);
      callbacks[0]?.();
      await delay(5);
      expect(reads).toBe(0);
    } finally {
      globalThis.setInterval = originalSet;
      globalThis.clearInterval = originalClear;
    }
  });

  test("broadcast.closeAll 关闭 SSE 流", async () => {
    const broadcast = createBroadcast();
    const response = createSseResponse({
      user: "admin",
      title: "node",
      version: TEST_VERSION,
      commands: [],
      topics: [],
      broadcast,
      heartbeatMs: 60_000,
    });
    const reader = response.body?.getReader();
    await reader?.read();
    broadcast.closeAll();
    expect(broadcast.count()).toBe(0);
    const done = await reader?.read();
    expect(done?.done).toBe(true);
  });

  test("取消读端后连接从 broadcast 摘除", async () => {
    const broadcast = createBroadcast();
    const response = createSseResponse({
      user: "admin",
      title: "node",
      version: TEST_VERSION,
      commands,
      topics,
      broadcast,
      heartbeatMs: 60_000,
    });

    const reader = response.body?.getReader();
    await reader?.read();
    expect(broadcast.count()).toBe(1);

    await reader?.cancel();
    expect(broadcast.count()).toBe(0);
  });

  test("心跳是注释帧", async () => {
    const response = createSseResponse({
      user: "admin",
      title: "node",
      version: TEST_VERSION,
      commands,
      topics: [],
      broadcast: createBroadcast(),
      heartbeatMs: 20,
    });

    const text = await readFor(response, 200);
    const pings = text.split("\n").filter((line) => line.startsWith(":"));
    expect(pings.length).toBeGreaterThanOrEqual(2);
  });

  test("默认心跳间隔必须短于 Bun 的 HTTP idleTimeout（10 秒）", () => {
    // 实测（Bun 1.4.4）：默认 idleTimeout=10s，10 秒没数据就掐掉连接，客户端拿到
    // ECONNRESET，面板表现为「连接失败：TypeError: network error」刷屏。
    // 心跳比它长，就等于每 10 秒断一次。
    expect(DEFAULT_HEARTBEAT_MS).toBeLessThan(10_000);
  });

  test("有日志在推的时候也照常发心跳（不做「空闲才发」的跳过）", async () => {
    // 「空闲才发」会把实际间隔抖动到 2×heartbeatMs：tick 前脚刚写过就整轮不发，
    // 正好踩在 10s 的 idleTimeout 线上。这里每 10ms 推一条日志，覆盖那个窗口。
    const broadcast = createBroadcast();
    const response = createSseResponse({
      user: "admin",
      title: "node",
      version: TEST_VERSION,
      commands,
      topics: [],
      broadcast,
      heartbeatMs: 50,
    });

    const timer = setInterval(() => broadcast.sink([record("busy")]), 10);
    const text = await readFor(response, 300);
    clearInterval(timer);

    const pings = text.split("\n").filter((line) => line.startsWith(":"));
    expect(pings.length).toBeGreaterThanOrEqual(3);
  });
});

describe("广播日志帧", () => {
  test("一批日志按 200 条切帧，级别不在这里过滤", () => {
    const broadcast = createBroadcast();
    const received: Array<{ event: string; data: unknown }> = [];
    broadcast.attach({ send: (event, data) => received.push({ event, data }), close: () => {} });

    // debug 也转发：日志级别由 logger 自己决定，Shell 不再二次过滤。
    broadcast.sink(Array.from({ length: 450 }, (_, index) => ({ time: 1, level: "debug" as const, msg: `d${index}` })));
    expect(received.map((item) => item.event)).toEqual(["log", "log", "log"]);
    expect((received[0]?.data as unknown[]).length).toBe(200);
    expect((received[2]?.data as unknown[]).length).toBe(50);
  });
});

describe("订阅参数", () => {
  const many: Topic[] = Array.from({ length: 20 }, (_, index) =>
    new Topic({
      name: `t${index}`,
      note: "",
      intervalMs: 1000,
      read: async () => ({}),
    }),
  );

  test("同名主题只保留一个", () => {
    const specs = parseTopicSpecs("t1:1000,t1:2000,t2", many);
    expect(specs.map((spec) => spec.topic.name)).toEqual(["t1", "t2"]);
  });

  test("一条 URL 最多订 16 个主题", () => {
    const specs = parseTopicSpecs(many.map((topic) => topic.name).join(","), many);
    expect(specs).toHaveLength(16);
  });
});

describe("多连接共用编码", () => {
  test("同一帧只序列化一次（sendText），没有 sendText 的连接走回退", () => {
    const broadcast = createBroadcast();
    const texts: string[] = [];
    const fallback: unknown[] = [];

    broadcast.attach({ send: () => {}, sendText: (text) => texts.push(text), close: () => {} });
    broadcast.attach({ send: () => {}, sendText: (text) => texts.push(text), close: () => {} });
    broadcast.attach({ send: (_event, data) => fallback.push(data), close: () => {} });

    broadcast.sink([record("a"), record("b")]);

    expect(texts).toHaveLength(2);
    expect(texts[0]).toBe(texts[1]);
    expect(texts[0]).toContain("event: log");
    expect(fallback).toHaveLength(1);
    expect(fallback[0]).toEqual([record("a"), record("b")]);
  });
});
