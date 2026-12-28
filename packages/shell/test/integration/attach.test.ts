import { createServer, type Server } from "node:http";

import { describe, expect, test } from "bun:test";

import { attach } from "../../src/node.js";

/** 假 Shell：只要一个 (Request) => Response，够 attach 用。 */
function fakeShell() {
  return {
    handler: async (req: Request) => new Response(`shell:${new URL(req.url).pathname}`),
  };
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? address.port : 0);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error === undefined || error === null ? resolve() : reject(error)));
  });
}

describe("attach", () => {
  test("已有 server：/shell 交给 Shell，其余交回原 handler", async () => {
    const server = createServer((_req, res) => res.end("app"));
    attach(server, fakeShell(), { basePath: "/shell" });
    const port = await listen(server);
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/other`)).text()).toBe("app");
      expect(await (await fetch(`http://127.0.0.1:${port}/shell`)).text()).toBe("shell:/shell");
      expect(await (await fetch(`http://127.0.0.1:${port}/shell/x?y=1`)).text()).toBe(
        "shell:/shell/x",
      );
    } finally {
      await close(server);
    }
  });

  test("basePath 归一化：空串 / 根路径 / 尾部斜杠 / 无前导斜杠 / 带尾斜杠的路径", async () => {
    for (const basePath of ["", "/", "/shell/", "shell"] as const) {
      const server = createServer((_req, res) => res.end("app"));
      attach(server, fakeShell(), { basePath });
      const port = await listen(server);
      try {
        if (basePath === "") {
          expect(await (await fetch(`http://127.0.0.1:${port}/anything`)).text()).toBe(
            "shell:/anything",
          );
        } else {
          expect(await (await fetch(`http://127.0.0.1:${port}/shell/x`)).text()).toBe(
            "shell:/shell/x",
          );
        }
      } finally {
        await close(server);
      }
    }

    const server = createServer((_req, res) => res.end("app"));
    attach(server, fakeShell(), { basePath: "/shell" });
    const port = await listen(server);
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/shell/`)).text()).toBe("shell:/shell/");
    } finally {
      await close(server);
    }
  });

  test("前缀按段匹配：/shellfoo 不算 Shell", async () => {
    const server = createServer((_req, res) => res.end("app"));
    attach(server, fakeShell(), { basePath: "/shell" });
    const port = await listen(server);
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/shellfoo`)).text()).toBe("app");
    } finally {
      await close(server);
    }
  });

  test("省略 basePath 时接管全部请求", async () => {
    const server = createServer((_req, res) => res.end("app"));
    attach(server, fakeShell());
    const port = await listen(server);
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/anything`)).text()).toBe(
        "shell:/anything",
      );
    } finally {
      await close(server);
    }
  });

  test("没有原 handler 时，前缀外的请求返回 404 而不是挂起", async () => {
    const server = createServer();
    attach(server, fakeShell(), { basePath: "/shell" });
    const port = await listen(server);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/other`);
      expect(response.status).toBe(404);
      await response.text();
    } finally {
      await close(server);
    }
  });

  test("POST 的 body 能完整到达 Shell handler", async () => {
    const server = createServer((_req, res) => res.end("app"));
    attach(
      server,
      { handler: async (req: Request) => Response.json({ body: await req.text() }) },
      { basePath: "/shell" },
    );
    const port = await listen(server);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/shell/exec`, {
        method: "POST",
        body: "top",
      });
      expect(await response.json()).toEqual({ body: "top" });
    } finally {
      await close(server);
    }
  });
});
