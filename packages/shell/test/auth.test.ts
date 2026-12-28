import { newLogger } from "@needle/logo";
import { describe, expect, test } from "bun:test";

import { createAuth } from "../src/auth.js";
import { createAuthRoute } from "../src/authenticate.js";
import { createShellSource } from "../src/source.js";

const options = { users: { admin: "secret" }, secret: "unit-test-secret" } as const;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  const encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_");
  let end = encoded.length;
  while (end > 0 && encoded[end - 1] === "=") {
    end -= 1;
  }

  return encoded.slice(0, end);
}

async function forge(payload: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const payloadText = bytesToBase64Url(encoder.encode(payload));
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payloadText)));
  return `${payloadText}.${bytesToBase64Url(signature)}`;
}

describe("createAuth", () => {
  test("密码正确时签发可验证的 token", async () => {
    const auth = createAuth({ ...options, now: () => 1000 });
    const token = await auth.login("admin", "secret");

    expect(token).toBeString();
    expect(await auth.verify(token)).toEqual({ sub: "admin" });
  });

  test("密码错误返回 null", async () => {
    const auth = createAuth(options);
    expect(await auth.login("admin", "nope")).toBeNull();
  });

  test("不存在的用户返回 null", async () => {
    const auth = createAuth(options);
    expect(await auth.login("ghost", "secret")).toBeNull();
  });

  test("过期 token 验不过", async () => {
    let clock = 1000;
    const auth = createAuth({ ...options, ttlMs: 500, now: () => clock });
    const token = await auth.login("admin", "secret");

    clock = 1600;
    expect(await auth.verify(token)).toBeNull();
  });

  test("篡改 payload 验不过", async () => {
    const auth = createAuth(options);
    const token = (await auth.login("admin", "secret")) as string;
    const [payload, signature] = token.split(".") as [string, string];
    const tampered = `${payload.slice(0, -1)}${payload.endsWith("A") ? "B" : "A"}.${signature}`;

    expect(await auth.verify(tampered)).toBeNull();
  });

  test("垃圾输入返回 null 而不抛", async () => {
    const auth = createAuth(options);
    for (const input of ["", "a.b", "!!!", "!!!.???", null]) {
      expect(await auth.verify(input)).toBeNull();
    }
  });

  test("换 secret 签的 token 验不过", async () => {
    const first = createAuth({ users: { admin: "secret" }, secret: "one" });
    const second = createAuth({ users: { admin: "secret" }, secret: "two" });
    const token = await first.login("admin", "secret");

    expect(await second.verify(token)).toBeNull();
  });

  test("默认 ttl 是 12 小时：边界前后一秒", async () => {
    let clock = 0;
    const auth = createAuth({ ...options, now: () => clock });
    const token = await auth.login("admin", "secret");
    const ttl = 12 * 60 * 60 * 1000;

    clock = ttl - 1;
    expect(await auth.verify(token)).toEqual({ sub: "admin" });
    clock = ttl;
    expect(await auth.verify(token)).toBeNull();
  });

  test("密码是正确口令加长一段也不行（不能跳过长度比较）", async () => {
    const auth = createAuth(options);
    expect(await auth.login("admin", "secretX")).toBeNull();
    expect(await auth.login("admin", "secre")).toBeNull();
  });

  test("相同 secret 的不同实例能互验；给 secret 时不打印临时密钥警告", async () => {
    const warnings: unknown[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      const first = createAuth({ users: { admin: "secret" }, secret: "same-secret" });
      const second = createAuth({ users: { admin: "secret" }, secret: "same-secret" });
      const token = await first.login("admin", "secret");
      expect(await second.verify(token)).toEqual({ sub: "admin" });
      expect(warnings).toHaveLength(0);
    } finally {
      console.warn = originalWarn;
    }
  });

  test("签发的 token 是 base64url 无填充；多一段也不行", async () => {
    const auth = createAuth(options);
    const token = (await auth.login("admin", "secret")) as string;
    for (const part of token.split(".")) {
      expect(part).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(part).not.toContain("=");
    }

    expect(await auth.verify(`${token}.extra`)).toBeNull();
  });

  test("载荷不是对象、字段类型不对、JSON 坏掉都返回 null", async () => {
    const clock = 1000;
    const auth = createAuth({ ...options, now: () => clock });
    const future = 999999;

    for (const payload of ["null", "123", "[]", "not-json", JSON.stringify({ sub: 42, exp: future }), JSON.stringify({ sub: "a", exp: "x" })]) {
      const token = await forge(payload, options.secret);
      expect(await auth.verify(token)).toBeNull();
    }

    const atBoundary = await forge(JSON.stringify({ sub: "a", exp: clock }), options.secret);
    expect(await auth.verify(atBoundary)).toBeNull();

    const validPayload = await forge(JSON.stringify({ sub: "a", exp: future }), options.secret);
    expect(await auth.verify(`${validPayload}.***`)).toBeNull();
  });

  test("没传 secret 时不抛，登录仍然可用", async () => {
    const warnings: unknown[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      const auth = createAuth({ users: { admin: "secret" } });
      const token = await auth.login("admin", "secret");
      expect(await auth.verify(token)).toEqual({ sub: "admin" });
      expect(warnings).toHaveLength(1);
      expect(String(warnings[0])).toContain("[logo] 未提供 auth.secret");
    } finally {
      console.warn = originalWarn;
    }
  });
});

describe("/auth 请求体上限", () => {
  test("chunked 请求不带 content-length 也挡得住", async () => {
    const source = createShellSource({
      logger: newLogger({ flushIntervalMs: 0, batch: false }),
      auth: { users: { admin: "secret" }, secret: "unit-test-secret" },
    });
    const handler = createAuthRoute({ source });

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("x".repeat(2000)));
        controller.close();
      },
    });
    const res = await handler(new Request("https://x/auth", { method: "POST", body, duplex: "half" } as RequestInit));

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      code: "payload_too_large",
      message: "payload too large",
    });
  });
});

describe("/auth 请求体解析", () => {
  test("body 不是 JSON、user 与 password 不是字符串都返回 400", async () => {
    const source = createShellSource({
      logger: newLogger({ flushIntervalMs: 0, batch: false }),
      auth: { users: { admin: "secret" }, secret: "unit-test-secret" },
    });
    const handler = createAuthRoute({ source });

    const notJson = await handler(new Request("https://x/auth", { method: "POST", body: "not json" }));
    expect(notJson.status).toBe(400);
    expect(await notJson.json()).toEqual({ code: "bad_request", message: "body 必须是 JSON" });

    const wrongTypes = [
      { user: 1 },
      { user: "admin", password: 1 },
      { user: 1, password: "secret" },
    ];
    for (const payload of wrongTypes) {
      const wrongType = await handler(
        new Request("https://x/auth", { method: "POST", body: JSON.stringify(payload) }),
      );
      expect(wrongType.status).toBe(400);
      expect(await wrongType.json()).toEqual({
        code: "bad_request",
        message: "user 与 password 都必须是字符串",
      });
    }
  });
});

describe("配置校验", () => {
  test("空 secret 在构造时就报错", () => {
    expect(() => createAuth({ users: { admin: "secret" }, secret: "" })).toThrow(/secret/);
  });

  // 宿主照 docs/best-practices 的写法传 process.env.XXX!，环境变量没配时运行时是 undefined。
  // 不校验就编码成 0 字节，登录时「空口令 == 空口令」成立，等于空密码即可登录。
  test("口令为空串在构造时就报错", () => {
    expect(() => createAuth({ users: { admin: "" }, secret: "s" })).toThrow(/口令/);
  });

  test("口令缺失（漏配环境变量）在构造时就报错", () => {
    const users = { admin: undefined as unknown as string };
    expect(() => createAuth({ users, secret: "s" })).toThrow(/口令/);
  });

  test("口令非字符串在构造时就报错", () => {
    const users = { admin: 123 as unknown as string };
    expect(() => createAuth({ users, secret: "s" })).toThrow(/口令/);
  });
});
