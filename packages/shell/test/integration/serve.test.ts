import { request as httpRequest } from "node:http";
import { connect, Socket } from "node:net";

import { describe, expect, test } from "bun:test";

import { serve } from "../../src/node.js";

describe("serve", () => {
  test("把 handler 挂到 node:http 上，返回实际端口", async () => {
    const server = await serve(async () => new Response("hello"), { port: 0 });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/`);
      expect(await res.text()).toBe("hello");
      expect(server.port).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  });

  test("POST 的 JSON body 能完整到达 handler", async () => {
    const server = await serve(
      async (req) => Response.json(await req.json()),
      { port: 0 },
    );
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ a: 1 }),
      });
      expect(await res.json()).toEqual({ a: 1 });
    } finally {
      await server.close();
    }
  });

  test("流式响应能完整送达", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("aa"));
        controller.enqueue(new TextEncoder().encode("bb"));
        controller.close();
      },
    });

    const server = await serve(async () => new Response(stream), { port: 0 });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/`);
      expect(await res.text()).toBe("aabb");
    } finally {
      await server.close();
    }
  });

  test("转发 method / url / 自定义响应头 / 无 body 响应", async () => {
    const server = await serve(
      async (req) => {
        if (new URL(req.url).pathname === "/empty") {
          return new Response(null, { status: 204, headers: { "x-test": "yes" } });
        }

        return Response.json({
          method: req.method,
          url: req.url,
          cookie: req.headers.get("set-cookie"),
        });
      },
      { port: 0 },
    );
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const empty = await fetch(`${base}/empty`);
      expect(empty.status).toBe(204);
      expect(empty.headers.get("x-test")).toBe("yes");
      expect(await empty.text()).toBe("");

      const body = (await (
        await fetch(`${base}/probe?x=1`, { method: "POST", body: "hi" })
      ).json()) as { method: string; url: string };
      expect(body.method).toBe("POST");
      expect(body.url).toBe(`${base}/probe?x=1`);

      const arrayHeader = await new Promise<string>((resolve, reject) => {
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port: server.port,
            path: "/probe",
            headers: { "set-cookie": ["a=1", "b=2"] },
          },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
              text += chunk;
            });
            res.on("end", () => resolve(text));
          },
        );
        req.on("error", reject);
        req.end();
      });
      expect(JSON.parse(arrayHeader)).toMatchObject({ cookie: expect.stringContaining("a=1") });
    } finally {
      await server.close();
    }
  });

  test("缺少 Host 头的 HTTP/1.0 请求也能构出 URL", async () => {
    const server = await serve(async (req) => new Response(req.url), { port: 0 });
    try {
      const text = await new Promise<string>((resolve, reject) => {
        const socket = connect(server.port, "127.0.0.1", () => {
          socket.write("GET / HTTP/1.0\r\n\r\n");
        });
        let data = "";
        socket.setEncoding("utf8");
        socket.on("data", (chunk: string) => {
          data += chunk;
        });
        socket.on("end", () => resolve(data));
        socket.on("error", reject);
      });
      expect(text.endsWith("http://localhost/")).toBe(true);
    } finally {
      await server.close();
    }
  });

  test("大流式响应完整送达（覆盖背压路径）", async () => {
    const chunk = new Uint8Array(64 * 1024).fill(97);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 32) {
          controller.close();
          return;
        }

        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const server = await serve(async () => new Response(stream), { port: 0 });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/`);
      const text = await res.text();
      expect(text.length).toBe(32 * 64 * 1024);
    } finally {
      await server.close();
    }
  });

  test("端口占用时 serve reject；close 不依赖 timer.unref", async () => {
    const first = await serve(async () => new Response("ok"), { port: 0 });
    try {
      await expect(serve(async () => new Response("x"), { port: first.port })).rejects.toBeDefined();

      const originalSet = globalThis.setTimeout;
      globalThis.setTimeout = (() => ({ fakeTimer: true })) as unknown as typeof setTimeout;
      try {
        await expect(first.close()).resolves.toBeUndefined();
      } finally {
        globalThis.setTimeout = originalSet;
      }
    } finally {
      await first.close().catch(() => {});
    }
  });

  test("连接关闭后从内部集合摘除：close 定时器不再 destroy 已关闭 socket", async () => {
    const server = await serve(async () => new Response("ok"), { port: 0 });
    const oneShot = (): Promise<void> =>
      new Promise((resolve, reject) => {
        const socket = connect(server.port, "127.0.0.1", () => {
          socket.write("GET / HTTP/1.0\r\nHost: x\r\n\r\n");
        });
        socket.on("data", () => {});
        socket.once("end", () => resolve());
        socket.once("error", reject);
      });

    await oneShot();
    await oneShot();
    await new Promise((resolve) => setTimeout(resolve, 50));

    const originalDestroy = Socket.prototype.destroy;
    let extraDestroy = 0;
    Socket.prototype.destroy = function patchedDestroy(this: Socket) {
      if (this.destroyed) {
        extraDestroy += 1;
      }

      return originalDestroy.call(this);
    };

    try {
      await server.close();
      await new Promise((resolve) => setTimeout(resolve, 320));
      expect(extraDestroy).toBe(0);
    } finally {
      Socket.prototype.destroy = originalDestroy;
    }
  });

  test("handler 抛错时返回 500 而不是崩掉进程", async () => {
    const server = await serve(async () => {
      throw new Error("boom");
    }, { port: 0 });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/`);
      expect(res.status).toBe(500);
    } finally {
      await server.close();
    }
  });

  test("close 之后端口能被重新绑定", async () => {
    const server = await serve(async () => new Response("x"), { port: 0 });
    const { port } = server;
    await server.close();

    // 不用 fetch 断言端口不可连：ephemeral 端口可能被并发的其它测试服务立刻复用，
    // 那样 fetch 会连到别人的服务上挂住（曾把整条门禁拖到超时）。重新 listen 同一
    // 端口是确定的：旧监听没释放就会 EADDRINUSE。
    const probe = await serve(async () => new Response("free"), { port });
    expect(probe.port).toBe(port);
    await probe.close();
  });
});
