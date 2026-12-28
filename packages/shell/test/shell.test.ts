import { newLogger } from "@needle/logo";
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";

import { createBrowserShell, createServerShell } from "../src/index.js";
import { Topic } from "../src/types.js";
import { TEST_VERSION } from "./fixtures.js";

function setup(basePath?: string) {
  const logger = newLogger({ flushIntervalMs: 0, batch: false });
  const shell_ = createServerShell({
    logger,
    auth: { users: { admin: "secret" }, secret: "unit-test-secret" },
    version: TEST_VERSION,
    ...(basePath === undefined ? {} : { basePath }),
  });
  return { logger, shell: shell_ };
}

const get = (path: string, token?: string): Request =>
  new Request(`http://x${path}`, {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });

const post = (path: string, body: unknown, token?: string): Request =>
  new Request(`http://x${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });

describe("createServerShell", () => {
  test("根路径返回页面", async () => {
    const { shell: api } = setup();
    const res = await api.handler(get("/"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");

    // 静态托管的默认入口别名
    expect((await api.handler(get("/index.html"))).status).toBe(200);
  });

  test("auth 路由换 token：错口令 401，对口令拿到 token", async () => {
    const { shell: api } = setup();

    const bad = await api.handler(post("/auth", { user: "admin", password: "wrong" }));
    expect(bad.status).toBe(401);

    const good = await api.handler(post("/auth", { user: "admin", password: "secret" }));
    const body = (await good.json()) as { token?: string };
    expect(typeof body.token).toBe("string");
  });

  test("health 返回 ok", async () => {
    const { shell: api } = setup();
    const res = await api.handler(get("/health"));
    expect(await res.json()).toEqual({ ok: true });
  });

  test("events 不带 token 返回 401", async () => {
    const { shell: api } = setup();
    expect((await api.handler(get("/events"))).status).toBe(401);
  });

  test("events 带有效 token 返回事件流", async () => {
    const { shell: api } = setup();
    const token = (await api.source.auth.login("admin", "secret")) as string;

    const res = await api.handler(get("/events", token));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    await res.body?.cancel();
  });

  test("exec 接线可用：公开命令不需要 token", async () => {
    const { shell: api } = setup();
    const res = await api.handler(post("/exec", { line: "help" }));
    expect(res.status).toBe(200);
    // 序列化走平台内置的 Response.json；Bun 会额外带 charset，只断言主类型。
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(((await res.json()) as { data?: unknown }).data).toBeDefined();
  });

  test("exec 受限命令需要 token", async () => {
    const { shell: api } = setup();
    expect((await api.handler(post("/exec", { line: "top" }))).status).toBe(401);

    const token = (await api.source.auth.login("admin", "secret")) as string;
    expect((await api.handler(post("/exec", { line: "top" }, token))).status).toBe(200);
  });

  test("basePath 生效，其它路径 404", async () => {
    const { shell: api } = setup("/dbg");
    expect((await api.handler(get("/dbg"))).status).toBe(200);
    expect((await api.handler(get("/dbg/"))).status).toBe(200);
    expect((await api.handler(get("/dbg/health"))).status).toBe(200);
    expect((await api.handler(get("/"))).status).toBe(404);
    expect((await api.handler(get("/health"))).status).toBe(404);
  });

  test("log.list 列出日志文件，/log 路由能取全文", async () => {
    const logger = newLogger({ flushIntervalMs: 0, batch: false });
    const files: Record<string, string> = { "info.log": '{"msg":"line1"}\n' };
    const api = createServerShell({
      logger,
      auth: { users: { admin: "secret" }, secret: "unit-test-secret" },
      basePath: "/shell",
      logFiles: {
        list: async () => [{ name: "info.log", size: 18, modified: 1_700_000_000_000 }],
        read: async (name) => files[name] ?? null,
      },
    });

    const token = (await api.source.auth.login("admin", "secret")) as string;
    const res = await api.handler(post("/shell/exec", { line: "log.list" }, token));
    const body = (await res.json()) as {
      data: { rows: Array<Array<{ text: string; href: string } | number | string>> };
    };
    const cell = body.data.rows[0]?.[0] as { text: string; href: string };
    expect(cell.text).toBe("info.log");

    // 带 Authorization 头能取全文
    expect((await api.handler(get(cell.href, token))).status).toBe(200);

    // 没有头 401，名字不存在 404
    expect((await api.handler(get("/shell/log/info.log"))).status).toBe(401);
    expect((await api.handler(get("/shell/log/nope.log", token))).status).toBe(404);

    api.dispose();
  });

  test("dispose 之后返回 503 并摘掉 sink", async () => {
    const { logger, shell: api } = setup();
    api.dispose();

    expect((await api.handler(post("/exec", { line: "help" }))).status).toBe(503);

    logger.info("after");
    logger.flush();
    // dispose 之后不会再往任何连接推；用 broadcast 的连接数近似验证已摘干净。
    expect(api.source.broadcast.count()).toBe(0);
  });

  test("未知路径 404，message 能定位到是哪条请求没命中", async () => {
    const { shell: api } = setup();
    const res = await api.handler(get("/nope"));
    expect(res.status).toBe(404);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe("not_found");
    // message 必须带方法与路径，只回 "not found" 等于没回
    expect(body.message).toContain("GET");
    expect(body.message).toContain("/nope");
  });

  test("本地 user 模式跳过 token 鉴权：/events 与 /log 直接可用", async () => {
    const api = createServerShell({
      logger: newLogger({ flushIntervalMs: 0, batch: false }),
      auth: { users: {} },
      user: "local-dev",
      logFiles: { list: async () => [], read: async (name) => (name === "info.log" ? "ok" : null) },
    });
    const events = await api.handler(get("/events"));
    expect(events.status).toBe(200);
    await events.body?.cancel();
    const log = await api.handler(get("/log/info.log"));
    expect(log.status).toBe(200);
    expect(await log.text()).toBe("ok");
    api.dispose();
  });

  test("/log 鉴权失败与无 logFiles 时的 404 文案；成功响应头与全文", async () => {
    const { shell: api } = setup();
    const token = (await api.source.auth.login("admin", "secret")) as string;

    const denied = await api.handler(get("/log/info.log"));
    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual({ code: "unauthorized", message: "未登录或 token 无效" });

    const noFiles = await api.handler(get("/log/info.log", token));
    expect(noFiles.status).toBe(404);
    expect(await noFiles.json()).toEqual({ code: "not_found", message: "日志文件不存在" });

    const withFiles = createServerShell({
      logger: newLogger({ flushIntervalMs: 0, batch: false }),
      auth: { users: { admin: "secret" }, secret: "unit-test-secret" },
      logFiles: { list: async () => [], read: async (name) => (name === "info.log" ? "line\n" : null) },
    });
    const fileToken = (await withFiles.source.auth.login("admin", "secret")) as string;
    const ok = await withFiles.handler(get("/log/info.log", fileToken));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.text()).toBe("line\n");

    const missing = await withFiles.handler(get("/log/nope.log", fileToken));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ code: "not_found", message: "日志文件不存在" });
    api.dispose();
    withFiles.dispose();
  });

  test("events 未登录文案与非 Bearer 头；topics 查询串生效", async () => {
    const { shell: api } = setup();
    const denied = await api.handler(get("/events"));
    expect(await denied.json()).toEqual({ code: "unauthorized", message: "未登录或 token 无效" });

    const basic = await api.handler(
      new Request("https://x/events", { headers: { authorization: "Basic abc" } }),
    );
    expect(basic.status).toBe(401);

    let reads = 0;
    const fast = createServerShell({
      logger: newLogger({ flushIntervalMs: 0, batch: false }),
      auth: { users: { admin: "secret" }, secret: "unit-test-secret" },
      topics: [
        new Topic({
          name: "fast",
          note: "快主题",
          intervalMs: 1000,
          read: async () => {
            reads += 1;
            return { v: 1 };
          },
        }),
      ],
    });
    const token = (await fast.source.auth.login("admin", "secret")) as string;
    const res = await fast.handler(get("/events?topics=fast", token));
    const reader = res.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 1400;
    while (Date.now() < deadline && !text.includes("event: topic")) {
      const chunk = await Promise.race([
        reader?.read(),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), deadline - Date.now())),
      ]);
      if (chunk === undefined || chunk.done) {
        break;
      }

      text += decoder.decode(chunk.value);
    }

    await reader?.cancel();
    expect(text).toContain("event: topic");
    expect(reads).toBeGreaterThan(0);
    api.dispose();
    fast.dispose();
  });

  test("topicSpec 传给页面；未传时不带 data-topics", async () => {
    const withTopics = createServerShell({
      logger: newLogger({ flushIntervalMs: 0, batch: false }),
      auth: { users: {} },
      user: "dev",
      topicSpec: "top:5000",
    });
    const page = await (await withTopics.handler(get("/"))).text();
    expect(page).toContain('data-topics="top:5000"');

    const bare = createServerShell({
      logger: newLogger({ flushIntervalMs: 0, batch: false }),
      auth: { users: {} },
      user: "dev",
    });
    expect(await (await bare.handler(get("/"))).text()).not.toContain("data-topics");
    withTopics.dispose();
    bare.dispose();
  });

  test("dispose 会真的释放 source（后续命令报 disposed）", async () => {
    const { shell: api } = setup();
    api.dispose();
    const res = await api.handler(post("/exec", { line: "help" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ code: "service_unavailable", message: "shell disposed" });
    expect(await api.source.exec("help", null)).toEqual({
      ok: false,
      code: "disposed",
      error: "shell disposed",
    });
  });
});

describe("createBrowserShell", () => {
  test("dispose 同时卸载视图并释放 source", async () => {
    const window = new Window({ url: "http://localhost/" });
    const previousStorage = (globalThis as { localStorage?: Storage }).localStorage;
    (globalThis as { localStorage?: Storage }).localStorage = window.localStorage as unknown as Storage;
    try {
      const element = window.document.createElement("div") as unknown as HTMLElement;
      window.document.body.append(element as never);
      const shell = createBrowserShell({ element, auth: { users: {} }, user: "dev" });
      expect(element.childElementCount).toBe(1);
      shell.dispose();
      expect(element.childElementCount).toBe(0);
      await expect(shell.source.exec("help", null)).resolves.toMatchObject({
        ok: false,
        code: "disposed",
      });
    } finally {
      (globalThis as { localStorage?: Storage }).localStorage = previousStorage;
    }
  });
});
