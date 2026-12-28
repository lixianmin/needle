// 必须跟 shell 内部用的是同一个模块实例：两边都按包名解析到 @needle/logo 的 dist。
import { type Logger, logo, newLogger } from "@needle/logo";
import { describe, expect, test } from "bun:test";

import { createShellSource } from "../src/source.js";
import { Command, Topic } from "../src/types.js";

const auth = { users: { admin: "secret" }, secret: "unit-test-secret" };

function setup(
  extra: {
    commands?: Command[];
    topics?: Topic[];
    timeoutMs?: number;
    basePath?: string;
    logFiles?: { list: () => Promise<Array<{ name: string; size: number; modified: number }>>; read: () => Promise<string> };
  } = {},
) {
  const logger = newLogger({ flushIntervalMs: 0, batch: false });
  const source = createShellSource({
    logger,
    auth,
    timeoutMs: 20,
    ...extra,
  });
  return { logger, source };
}

describe("createShellSource", () => {
  test("内置命令默认就在，help 匿名也能跑（只列 auth/help）", async () => {
    const { source } = setup();
    const result = await source.exec("help", null);
    expect(result.ok).toBe(true);

    const text = (result as { output: { text: string } }).output.text;
    expect(text).toContain("auth");
    expect(text).not.toContain("log.list");
  });

  test("受限命令需要 token", async () => {
    const { source } = setup();
    const denied = await source.exec("top", null);
    expect(denied).toEqual({ ok: false, code: "unauthorized", error: "unauthorized" });

    const token = (await source.auth.login("admin", "secret")) as string;
    const allowed = await source.exec("top", token);
    expect(allowed.ok).toBe(true);
  });

  test("help 列出自定义命令", async () => {
    const { source } = setup({
      commands: [new Command({ name: "room", note: "房间状态", run: () => ({ kind: "text", text: "" }) }),
      ],
    });
    const token = (await source.auth.login("admin", "secret")) as string;
    const result = await source.exec("help", token);
    const text = (result as { output: { text: string } }).output.text;

    // 分两段：自定义在前，内置在后，一眼能分清谁给的。
    expect(text).toContain("自定义命令");
    expect(text).toContain("内置命令");
    expect(text.indexOf("room")).toBeLessThan(text.indexOf("内置命令"));
    // help 是库提供的，应该出现在内置组里
    expect(text.indexOf("内置命令")).toBeLessThan(text.indexOf("help"));
    // help 也是库给的，应该出现在内置组里
    expect(text.indexOf("help")).toBeGreaterThan(text.indexOf("内置命令"));
    expect(text).toContain("房间状态");
    expect(text).toContain("log.list");
  });

  test("调用方命令优先于同名内置命令", async () => {
    const { source } = setup({
      commands: [new Command({ name: "help", note: "自定义", run: () => ({ kind: "text", text: "mine" }) })],
    });
    const result = await source.exec("help", null);
    expect((result as { output: { text: string } }).output.text).toBe("mine");
  });

  test("日志进广播：按批推给页面", async () => {
    const { logger, source } = setup();
    const received: unknown[] = [];
    source.broadcast.attach({ send: (_event, data) => received.push(data), close: () => {} });

    logger.info("hello");
    logger.flush();

    expect(received).toHaveLength(1);
    expect((received[0] as Array<{ msg: string }>)[0]?.msg).toBe("hello");
  });

  test("默认主题 top 与 mem 都在", () => {
    const { source } = setup();
    expect(source.topics.map((topic) => topic.name)).toEqual(["top", "mem"]);
  });

  test("同名主题被调用方的覆盖", () => {
    const { source } = setup({
      topics: [new Topic({ name: "top", note: "自定义", intervalMs: 5000, read: () => ({ x: 1 }) })],
    });
    const top = source.topics.filter((topic) => topic.name === "top");
    expect(top).toHaveLength(1);
    expect(top[0]?.note).toBe("自定义");
  });

  test("超时返回 timeout", async () => {
    const { source } = setup({
      commands: [new Command({ name: "hang", note: "", run: () => new Promise<never>(() => {}) })],
    });
    const token = (await source.auth.login("admin", "secret")) as string;
    expect(await source.exec("hang", token)).toEqual({ ok: false, code: "timeout", error: "timeout" });
  });

  test("命令抛错只回 message", async () => {
    const { source } = setup({
      commands: [
        new Command({
          name: "boom",
          note: "",
          run: () => {
            throw new Error("detail");
          },
        }),
      ],
    });
    const token = (await source.auth.login("admin", "secret")) as string;
    expect(await source.exec("boom", token)).toEqual({
      ok: false,
      code: "command_failed",
      error: "Error: detail",
    });
  });

  test("dispose 摘掉 sink 并让后续命令失败", async () => {
    const { logger, source } = setup();
    source.dispose();

    logger.info("after");
    logger.flush();
    expect(source.broadcast.count()).toBe(0);

    expect(await source.exec("help", null)).toEqual({
      ok: false,
      code: "disposed",
      error: "shell disposed",
    });
  });
});

describe("日志来源", () => {
  test("不传 logger 时接管全局 logo", () => {
    const source = createShellSource({ auth });
    const received: Array<Array<{ msg?: string }>> = [];
    source.broadcast.attach({
      send: (_event, data) => received.push(data as Array<{ msg?: string }>),
      close: () => {},
    });

    logo.info("global-line");
    logo.flush();

    expect(received.flat().some((record) => record.msg === "global-line")).toBe(true);
    source.dispose();
  });
});

describe("未登录", () => {
  test("help 只列 auth 与 help", async () => {
    const { source } = setup();
    const result = await source.exec("help", null);
    const text = (result as { output: { text: string } }).output.text;

    expect(text).toContain("auth");
    expect(text).toContain("help");
    expect(text).not.toContain("log.list");
    expect(text).not.toContain("top");
    expect(text).not.toContain("sub");
  });

  test("自定义命令与受限命令都返回 unauthorized", async () => {
    const { source } = setup({
      commands: [new Command({ name: "room", note: "房间状态", run: () => ({ kind: "text", text: "" }) })],
    });

    expect(await source.exec("room", null)).toEqual({ ok: false, code: "unauthorized", error: "unauthorized" });
    expect(await source.exec("top", null)).toEqual({ ok: false, code: "unauthorized", error: "unauthorized" });
  });
});

describe("默认值与上下文", () => {
  test("title / version / user 默认值；自定义命令遮蔽同名内置", () => {
    const customTop = new Command({ name: "top", note: "自定义 top", run: () => ({ kind: "text", text: "mine" }) });
    const customHelp = new Command({ name: "help", note: "自定义 help", run: () => ({ kind: "text", text: "h" }) });
    const { source } = setup({
      commands: [customTop, customHelp],
      topics: [new Topic({ name: "top", note: "自定义主题", intervalMs: 5000, read: () => ({}) })],
    });

    expect(source.title).toBe("shell");
    expect(source.version).toBe("unknown");
    expect(source.user).toBeNull();
    expect(source.commands.filter((command) => command.name === "top")).toHaveLength(1);
    expect(source.commands.find((command) => command.name === "top")?.note).toBe("自定义 top");
    expect(source.commands.filter((command) => command.name === "help")).toHaveLength(1);
    expect(source.topics.filter((topic) => topic.name === "top")).toHaveLength(1);
  });

  test("默认主题 top / mem 的名字、说明、间隔与读取结果", async () => {
    const { source } = setup();
    const top = source.topics.find((topic) => topic.name === "top");
    const mem = source.topics.find((topic) => topic.name === "mem");
    expect(top?.note).toBe("进程指标");
    expect(top?.intervalMs).toBe(1000);
    expect(mem?.note).toBe("内存与事件循环");
    expect(mem?.intervalMs).toBe(5000);

    const topData = (await top?.read()) as Record<string, unknown>;
    expect(Object.keys(topData).sort()).toContain("runtime");
    const memData = (await mem?.read()) as Record<string, unknown>;
    expect(Object.keys(memData).sort()).toEqual(["heapUsed", "loopUtilization", "rss"]);
  });

  test("metrics 主题里的 connections 反映当前广播连接数", async () => {
    const { source } = setup({});
    const token = (await source.auth.login("admin", "secret")) as string;
    source.broadcast.attach({ send: () => {}, close: () => {} });
    const result = await source.exec("top", token);
    expect(result.ok).toBe(true);
    const output = (result as unknown as { ok: true; output: { rows: Array<[string, unknown]> } }).output;
    const row = output.rows.find(([metric]) => metric === "connections");
    expect(row?.[1]).toBe(1);
  });

  test("不传 timeoutMs 时用默认 10s，普通延迟命令能成功", async () => {
    const source = createShellSource({
      logger: newLogger({ flushIntervalMs: 0, batch: false }),
      auth,
      user: "dev",
      commands: [
        new Command({
          name: "slow",
          note: "",
          run: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return { kind: "text", text: "done" };
          },
        }),
      ],
    });
    expect(await source.exec("slow", null)).toEqual({ ok: true, output: { kind: "text", text: "done" } });
  });

  test("命令上下文拿到 args / user / log", async () => {
    const probe = new Command({
      name: "probe",
      note: "",
      run: (ctx) =>
        ({
          kind: "text",
          text: JSON.stringify({ args: ctx.args, user: ctx.user, hasLog: typeof ctx.log?.info === "function" }),
        }),
    });
    const source = createShellSource({
      logger: newLogger({ flushIntervalMs: 0, batch: false }),
      auth,
      commands: [probe],
    });
    const token = (await source.auth.login("admin", "secret")) as string;
    const result = await source.exec("probe a b", token);
    expect(result.ok).toBe(true);
    const text = (result as { ok: true; output: { text: string } }).output.text;
    expect(JSON.parse(text)).toEqual({ args: ["a", "b"], user: "admin", hasLog: true });
  });

  test("空命令 / 未知命令 / 未配日志目录给稳定文案", async () => {
    const { source } = setup();
    expect(await source.exec("   ", null)).toEqual({ ok: false, code: "bad_request", error: "空命令" });
    expect(await source.exec("nope", null)).toEqual({
      ok: false,
      code: "unknown_command",
      error: "unknown command: nope",
    });
    const token = (await source.auth.login("admin", "secret")) as string;
    const logList = await source.exec("log.list", token);
    expect(logList).toEqual({
      ok: false,
      code: "command_failed",
      error: "没有配置日志目录，log.list 不可用（Node 侧用 createLogFiles 传进来）",
    });
  });

  test("默认 basePath 是空串，log.list 生成 /log/* 链接", async () => {
    const logFiles = { list: async () => [{ name: "info.log", size: 1, modified: 1 }], read: async () => "" };
    const { source } = setup({ logFiles });
    expect(source.logFiles).toBe(logFiles);
    const token = (await source.auth.login("admin", "secret")) as string;
    const result = await source.exec("log.list", token);
    expect(result.ok).toBe(true);
    const output = (result as unknown as { ok: true; output: { rows: unknown[][] } }).output;
    expect((output.rows[0]?.[0] as { href: string }).href).toBe("/log/info.log");
    expect(setup().source.logFiles).toBeUndefined();
  });

  test("authenticate 错误与成功形态", async () => {
    const { source } = setup();
    expect(await source.authenticate("admin", "wrong")).toEqual({
      ok: false,
      error: "用户名或密码错误",
    });
    const ok = await source.authenticate("admin", "secret");
    expect(ok).toMatchObject({ ok: true, user: "admin" });
    expect(typeof (ok as { token?: unknown }).token).toBe("string");
  });

  test("命令结束后取消超时定时器", async () => {
    const originalSet = globalThis.setTimeout;
    const originalClear = globalThis.clearTimeout;
    const captured: unknown[] = [];
    const cleared: unknown[] = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      const handle = originalSet(fn, ms);
      captured.push(handle);
      return handle;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((handle?: unknown) => {
      cleared.push(handle);
      if (handle !== undefined) {
        originalClear(handle as never);
      }
    }) as typeof clearTimeout;
    try {
      const source = createShellSource({
        logger: newLogger({ flushIntervalMs: 0, batch: false }),
        auth,
        user: "dev",
      });
      await source.exec("help", null);
      expect(captured.length).toBeGreaterThan(0);
      expect(cleared).toContain(captured[0]);
    } finally {
      globalThis.setTimeout = originalSet;
      globalThis.clearTimeout = originalClear;
    }
  });

  test("dispose 幂等：关闭连接、移除 sink、停机只生效一次", async () => {
    const added: unknown[] = [];
    const removed: unknown[] = [];
    const fakeLogger = {
      addSink: (sink: unknown) => added.push(sink),
      removeSink: (sink: unknown) => removed.push(sink),
    } as unknown as Logger;
    const source = createShellSource({
      logger: fakeLogger,
      auth: { users: { admin: "secret" }, secret: "unit-test-secret" },
      user: "dev",
    });
    let closed = 0;
    source.broadcast.attach({
      send: () => {},
      close: () => {
        closed += 1;
      },
    });
    expect(added).toHaveLength(1);

    source.dispose();
    source.dispose();
    expect(closed).toBe(1);
    expect(removed).toHaveLength(1);
    expect(await source.exec("help", null)).toEqual({
      ok: false,
      code: "disposed",
      error: "shell disposed",
    });
  });
});

describe("basePath 归一化", () => {
  // log.list 的 href 直接用 source 里这个值拼。传 "shell" 会拼出相对链接，
  // 传 "/shell/" 会拼出 `/shell//log/x.log`；两者都该归一成 "/shell"。
  test.each(["shell", "/shell/", "//shell//", "/shell"])("%s → /shell/log/*", async (raw) => {
    const { source } = setup({
      basePath: raw,
      logFiles: {
        list: async () => [{ name: "info.log", size: 1, modified: 1 }],
        read: async () => "",
      },
    });
    const token = await source.auth.login("admin", "secret");
    const result = await source.exec("log.list", token);

    expect(result.ok).toBe(true);
    const output = (result as { ok: true; output: { kind: string; rows: unknown[][] } }).output;
    expect(output.kind).toBe("table");
    const first = output.rows[0]?.[0] as { href: string };
    expect(first.href.startsWith("/shell/log/")).toBe(true);
  });
});
