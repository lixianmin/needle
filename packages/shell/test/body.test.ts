import { describe, expect, test } from "bun:test";

import { readTextLimited } from "../src/web/body.js";

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }

      controller.close();
    },
  });
}

describe("readTextLimited", () => {
  test("没有 body 返回空串", async () => {
    const req = new Request("https://x/", { method: "POST" });
    expect(await readTextLimited(req, 10)).toBe("");
  });

  test("content-length 超限直接返回 null；等于上限放行", async () => {
    const over = new Request("https://x/", {
      method: "POST",
      headers: { "content-length": "11" },
      body: "12345678901",
    });
    expect(await readTextLimited(over, 10)).toBeNull();

    const exact = new Request("https://x/", {
      method: "POST",
      headers: { "content-length": "10" },
      body: "1234567890",
    });
    expect(await readTextLimited(exact, 10)).toBe("1234567890");
  });

  test("非数字 content-length 按 0 处理，继续读 body", async () => {
    const req = new Request("https://x/", {
      method: "POST",
      headers: { "content-length": "abc" },
      body: "ok",
    });
    expect(await readTextLimited(req, 10)).toBe("ok");
  });

  test("边读边计数：chunked 超限返回 null 并取消流", async () => {
    let cancelled = false;
    let emitted = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        emitted += 1;
        controller.enqueue(new Uint8Array(6).fill(97));
      },
      cancel() {
        cancelled = true;
      },
    });
    const req = { headers: new Headers(), body: stream } as unknown as Request;

    expect(await readTextLimited(req, 8)).toBeNull();
    expect(cancelled).toBe(true);
    expect(emitted).toBeGreaterThanOrEqual(2);
  });

  test("多字节字符跨 chunk 正确解码，读完释放锁", async () => {
    const bytes = new TextEncoder().encode("你");
    const stream = streamOf([bytes.slice(0, 1), bytes.slice(1)]);
    const req = new Request("https://x/", { method: "POST", body: stream, duplex: "half" } as RequestInit);

    expect(await readTextLimited(req, 10)).toBe("你");
    expect(req.body?.locked).toBe(false);
  });

  test("流结束时 flush 解码器（截断的多字节序列变成替换符）", async () => {
    const stream = streamOf([new Uint8Array([0xe4])]);
    const req = new Request("https://x/", { method: "POST", body: stream, duplex: "half" } as RequestInit);

    expect(await readTextLimited(req, 10)).toBe("\uFFFD");
  });
});
