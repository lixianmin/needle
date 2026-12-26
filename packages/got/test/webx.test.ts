import { afterEach, describe, expect, test } from "bun:test";
import { bool, num, obj, str } from "@earendil-works/pi-schema";

import { webx } from "../src/webx/index.js";

const realFetch = globalThis.fetch;

/** 自调 `fetch` 的入参形状：几个假 fetch 都要写它，落成别名，避免每处各写一份联合类型。 */
type FetchInput = string | URL | Request;

afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Captured {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/**
 * 装一个假 fetch：回固定响应，请求记下来给断言用。
 *
 * 能这么替是因为 `webx` 在调用时才读 `globalThis.fetch`，不是在 import 时把它抓走。
 */
function stubFetch(respond: () => Response): Captured[] {
  const calls: Captured[] = [];
  globalThis.fetch = ((input: FetchInput, init?: RequestInit) => {
    calls.push({ url: input instanceof Request ? input.url : String(input), init });

    return Promise.resolve(respond());
  }) as typeof realFetch;

  return calls;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("webx.get", () => {
  test("200：response 那半边带状态码 / 头 / 解析后的 body，error 是 null", async () => {
    stubFetch(() => jsonResponse({ id: 7 }));

    const result = await webx.get<{ id: number }>("http://foreman.test/items");

    expect(result.error).toBeNull();
    expect(result.response?.status).toBe(200);
    expect(result.response?.headers.get("content-type")).toContain("application/json");
    expect(result.response?.data).toStrictEqual({ id: 7 });
  });

  test("response.url 透传最终地址（web_fetch 据此写最终 URL 与来源标记）", async () => {
    const response = jsonResponse({ id: 7 });
    Object.defineProperty(response, "url", { value: "https://final.test/items" });
    stubFetch(() => response);

    const result = await webx.get<{ id: number }>("http://foreman.test/items");

    expect(result.response?.url).toBe("https://final.test/items");
  });

  test("query 与 headers 透传：查询串进 URL，自定义头带上，method 是 GET", async () => {
    const calls = stubFetch(() => jsonResponse({}));

    await webx.get("http://foreman.test/items", {
      query: { q: "a b", n: 2 },
      headers: { "x-key": "k" },
    });

    const url = new URL(calls[0]?.url ?? "");
    expect(url.searchParams.get("q")).toBe("a b");
    expect(url.searchParams.get("n")).toBe("2");
    expect(new Headers(calls[0]?.init?.headers).get("x-key")).toBe("k");
    expect(calls[0]?.init?.method).toBe("GET");
  });

  test('query 里 undefined 的键不发：URL 上既不出现键也不出现 "undefined"', async () => {
    const calls = stubFetch(() => jsonResponse({}));

    await webx.get("http://foreman.test/items", { query: { keep: "1", skip: undefined } });

    const url = new URL(calls[0]?.url ?? "");
    expect(url.searchParams.has("skip")).toBe(false);
    expect(url.searchParams.get("keep")).toBe("1");
  });

  test("query 里的非字符串值走 JSON 序列化：NaN 在 URL 上是 null", async () => {
    const calls = stubFetch(() => jsonResponse({}));

    await webx.get("http://foreman.test/items", { query: { n: Number.NaN } });

    // `NaN` 是 `number`，query 不拦它；非字符串值一律走 `JSON.stringify`（`String(NaN)` 会给 `NaN`）。
    expect(new URL(calls[0]?.url ?? "").searchParams.get("n")).toBe("null");
  });

  test("query 与 URL 自带的查询串合并：两处都保留，同名键以 query 为准", async () => {
    const calls = stubFetch(() => jsonResponse({}));

    await webx.get("http://foreman.test/items?keep=1&q=old", { query: { q: "new" } });

    const url = new URL(calls[0]?.url ?? "");
    expect(url.searchParams.get("keep")).toBe("1");
    expect(url.searchParams.get("q")).toBe("new");
  });

  test("文本响应（非 JSON）：data 是原文，不炸", async () => {
    stubFetch(() => new Response("plain text", { status: 200 }));

    const result = await webx.get<string>("http://foreman.test/items");

    expect(result.error).toBeNull();
    expect(result.response?.data).toBe("plain text");
  });

  test("网络不可达：error 那半边，status 为 null，response 为 null", async () => {
    let attempts = 0;
    globalThis.fetch = (() => {
      attempts += 1;

      return Promise.reject(new TypeError("fetch failed"));
    }) as unknown as typeof realFetch;

    const result = await webx.get("http://foreman.test/items");

    expect(result.response).toBeNull();
    expect(result.error?.status).toBeNull();
    // 没拿到响应：kind 必须是 `network`，不是 `http`；文案带请求行（方法 + URL），
    // 不是 `String(error)` 那段 `TypeError: …` 全句——方法 / URL 要人一眼认出是哪一次调用。
    expect(result.error?.kind).toBe("network");
    expect(result.error?.message.startsWith('[GET] "http://foreman.test/items"')).toBe(true);
    expect(result.error?.message).toContain("fetch failed");
    // 网络错误也在重试清单里：GET 缺省多打一次，两次都失败才把 error 交出去。
    expect(attempts).toBe(2);
  });

  test("调用方不 import 任何类型：解构 + if (error) 就能收窄", async () => {
    // 这条用例的断言是次要的，编译期才是重点：`response` 在 else 分支里必须已不是 null，
    // 也就是说调用方不需要 import `WebResult` / `WebResponse` 这类名字。
    stubFetch(() => jsonResponse({ id: 1 }));

    const { response, error } = await webx.get<{ id: number }>("http://foreman.test/items");
    if (error !== null) {
      throw new Error(`不该失败：${error.message}`);
    }

    expect(response.data.id).toBe(1);
  });
});

describe("webx.post", () => {
  test("200：method 是 POST，body 序列化成 JSON", async () => {
    const calls = stubFetch(() => jsonResponse({ ok: true }));

    const result = await webx.post<{ ok: boolean }>("http://foreman.test/items", {
      body: { name: "n" },
    });

    expect(result.error).toBeNull();
    expect(result.response?.data).toStrictEqual({ ok: true });
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ name: "n" }));
  });

  test("数组 body：序列化成 JSON，并补 content-type: application/json", async () => {
    const calls = stubFetch(() => jsonResponse({}));

    // `body` 的类型只写了 plain object / BodyInit，但运行时口径包含数组（`bodyOf` 里那条分支）：
    // 这里显式绕过类型，钉住的就是数组那一支。
    await webx.post("http://foreman.test/items", {
      body: [1, 2] as unknown as Record<string, unknown>,
    });

    expect(calls[0]?.init?.body).toBe("[1,2]");
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe("application/json");
  });

  test("raw 字符串 body：原样交出去，不再包一层 JSON 引号", async () => {
    const calls = stubFetch(() => jsonResponse({}));

    await webx.post("http://foreman.test/items", { body: "a=1&b=2" });

    expect(calls[0]?.init?.body).toBe("a=1&b=2");
  });

  test("非 plain object 的 body（URLSearchParams）：原样交出去，不序列化、不补 content-type", async () => {
    const calls = stubFetch(() => jsonResponse({}));
    const form = new URLSearchParams({ a: "1" });

    await webx.post("http://foreman.test/items", { body: form });

    expect(calls[0]?.init?.body).toBe(form);
    // 原样交出去的 body 由调用方决定 type：本文件不替它补 content-type。
    expect(new Headers(calls[0]?.init?.headers).has("content-type")).toBe(false);
  });

  test("null body：原样交出去，不炸", async () => {
    const calls = stubFetch(() => jsonResponse({}));

    const result = await webx.post("http://foreman.test/items", { body: null });

    expect(result.error).toBeNull();
    expect(calls[0]?.init?.body).toBeNull();
  });

  test("调用方自己给的 content-type 不被覆盖", async () => {
    const calls = stubFetch(() => jsonResponse({}));

    await webx.post("http://foreman.test/items", {
      body: { a: 1 },
      headers: { "content-type": "text/plain" },
    });

    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe("text/plain");
  });

  test("非 2xx：error 那半边带状态码与服务端错误体，response 为 null", async () => {
    stubFetch(() => jsonResponse({ message: "boom" }, 500));

    const { response, error } = await webx.post("http://foreman.test/items", {
      body: { name: "n" },
    });

    expect(response).toBeNull();
    expect(error?.status).toBe(500);
    // 拿到非 2xx 的响应：kind 是 `http`（与没响应的 `network` 分开）。
    expect(error?.kind).toBe("http");
    expect(error?.data).toStrictEqual({ message: "boom" });
    // 文案四样齐全：方法 / URL / 状态码 / 正文预览（kvFailureText 拼人话时靠它认响应）。
    expect(error?.message).toBe('[POST] "http://foreman.test/items": 500 {"message":"boom"}');
  });
});

describe("重试：读接口缺省一次，写接口缺省不重试", () => {
  test("GET 撞 5xx：重试一次后成功，调用方只看到 200", async () => {
    let attempts = 0;
    globalThis.fetch = (() => {
      attempts += 1;

      return Promise.resolve(
        attempts === 1 ? jsonResponse({ message: "boom" }, 503) : jsonResponse({ id: 7 }),
      );
    }) as unknown as typeof realFetch;

    const result = await webx.get<{ id: number }>("http://foreman.test/items");

    expect(attempts).toBe(2);
    expect(result.error).toBeNull();
    expect(result.response?.data).toStrictEqual({ id: 7 });
  });

  test("POST 撞 5xx：缺省不重试，把 503 原样交给调用方", async () => {
    let attempts = 0;
    globalThis.fetch = (() => {
      attempts += 1;

      return Promise.resolve(jsonResponse({ message: "boom" }, 503));
    }) as unknown as typeof realFetch;

    const result = await webx.post("http://foreman.test/items", { body: { name: "n" } });

    expect(attempts).toBe(1);
    expect(result.error?.status).toBe(503);
    expect(result.error?.kind).toBe("http");
  });

  test("GET 一直 503：重试次数用完就收手，不会无限重打", async () => {
    let attempts = 0;
    globalThis.fetch = (() => {
      attempts += 1;

      return Promise.resolve(jsonResponse({ message: "boom" }, 503));
    }) as unknown as typeof realFetch;

    const result = await webx.get("http://foreman.test/items");

    expect(attempts).toBe(2);
    expect(result.error?.status).toBe(503);
  });

  test("GET 撞 4xx：不在重试清单里，只打一次", async () => {
    let attempts = 0;
    globalThis.fetch = (() => {
      attempts += 1;

      return Promise.resolve(jsonResponse({ code: "bad" }, 422));
    }) as unknown as typeof realFetch;

    const result = await webx.get("http://foreman.test/items");

    expect(attempts).toBe(1);
    expect(result.error?.status).toBe(422);
  });
});

describe("超时：传了就用自己的值中止，不传才是 5 秒", () => {
  /** 假 fetch：一直挂着，只在传进来的 signal 中止时 reject（同真 fetch：拒绝值就是中止理由）。 */
  function stubHangingFetch(): Captured[] {
    const calls: Captured[] = [];
    globalThis.fetch = ((input: FetchInput, init?: RequestInit) => {
      calls.push({ url: input instanceof Request ? input.url : String(input), init });

      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason);
        });
      });
    }) as typeof realFetch;

    return calls;
  }

  /**
   * 录下 `setTimeout` 挂的毫秒数：缺省 5 秒只看这个数，不真等 5 秒。
   * 回调仍交给真定时器——请求结束后 `clearTimeout`，不会真等到点。
   */
  function captureTimeoutDelays(): { delays: number[]; restore: () => void } {
    const delays: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((handler: () => void, timeout?: number) => {
      delays.push(timeout ?? -1);

      return realSetTimeout(handler, timeout);
    }) as unknown as typeof setTimeout;

    return {
      delays,
      restore: () => {
        globalThis.setTimeout = realSetTimeout;
      },
    };
  }

  test("get 传了 timeout：请求带 AbortSignal，到点被中止、落 network", async () => {
    const calls = stubHangingFetch();

    const result = await webx.get("http://foreman.test/items", { timeout: 20 });

    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.init?.signal?.aborted).toBe(true);
    expect(result.response).toBeNull();
    expect(result.error?.status).toBeNull();
    expect(result.error?.kind).toBe("network");
    // 超时单独标出来：调用方（评分重试）据此决定要不要重发
    expect(result.error?.timeout).toBe(true);
  });

  test("不是超时的网络错误：error.timeout 不标（重发没意义）", async () => {
    globalThis.fetch = (() =>
      Promise.reject(new TypeError("fetch failed"))) as unknown as typeof realFetch;

    const result = await webx.post("http://foreman.test/items", { body: { name: "n" } });

    expect(result.error?.kind).toBe("network");
    expect(result.error?.timeout).toBeUndefined();
  });

  test("get 不传 timeout：缺省 5 秒", async () => {
    stubFetch(() => jsonResponse({}));
    const { delays, restore } = captureTimeoutDelays();

    try {
      await webx.get("http://foreman.test/items");
    } finally {
      restore();
    }

    expect(delays).toStrictEqual([5_000]);
  });

  test("调用方自带 signal：不挂超时计时器，fetch 拿到的是它那个 signal", async () => {
    const calls = stubFetch(() => jsonResponse({}));
    const { delays, restore } = captureTimeoutDelays();
    const own = new AbortController();

    try {
      const result = await webx.get("http://foreman.test/items", { signal: own.signal });
      expect(result.error).toBeNull();
    } finally {
      restore();
    }

    // 中止由调用方负责：本文件不该再挂一个计时器替它中止。
    expect(delays).toStrictEqual([]);
    expect(calls[0]?.init?.signal).toBe(own.signal);
  });

  test("中止理由的文案带毫秒数、名字是 TimeoutError（日志里认得出是哪一次超时）", async () => {
    const reasons: Error[] = [];
    globalThis.fetch = ((_input: FetchInput, init?: RequestInit) => {
      const signal = init?.signal;

      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          reasons.push(signal.reason as Error);
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    }) as typeof realFetch;

    await webx.get("http://foreman.test/items", { timeout: 20 });

    expect(reasons[0]?.message).toBe("请求超过 20ms 未响应");
    expect(reasons[0]?.name).toBe("TimeoutError");
  });

  test("请求结束就清掉计时器（不把 5 秒的定时器留在进程里）", async () => {
    stubFetch(() => jsonResponse({}));
    const realClearTimeout = globalThis.clearTimeout;
    let cleared = 0;
    globalThis.clearTimeout = ((timer?: Parameters<typeof realClearTimeout>[0]) => {
      cleared += 1;
      realClearTimeout(timer);
    }) as typeof realClearTimeout;

    try {
      await webx.get("http://foreman.test/items");
    } finally {
      globalThis.clearTimeout = realClearTimeout;
    }

    expect(cleared).toBe(1);
  });

  test("post 传了 timeout：同样按那个毫秒数中止", async () => {
    const calls = stubHangingFetch();

    const result = await webx.post("http://foreman.test/items", {
      body: { name: "n" },
      timeout: 20,
    });

    expect(calls[0]?.init?.signal?.aborted).toBe(true);
    expect(result.error?.kind).toBe("network");
  });
});

describe("webx.stream", () => {
  /** 把响应流读成字符串：断言 body 真的能读出内容。 */
  async function readAll(body: ReadableStream<Uint8Array> | null): Promise<string> {
    const chunks: Uint8Array[] = [];
    if (body !== null) {
      for await (const chunk of body) {
        chunks.push(chunk);
      }
    }

    return new TextDecoder().decode(Buffer.concat(chunks));
  }

  test("2xx：response 那半边带状态码 / 头 / 可读 body，error 是 null", async () => {
    stubFetch(
      () =>
        new Response("data: 一块\n", {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
    );

    const { response, error } = await webx.stream("http://foreman.test/stream");

    expect(error).toBeNull();
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("text/event-stream");
    // 拿到的是还没读的流：调用方自己决定一次读多少、什么时候停
    expect(await readAll(response?.body ?? null)).toBe("data: 一块\n");
  });

  test("stream 的 response.url 也透传最终地址", async () => {
    const response = new Response("ok");
    Object.defineProperty(response, "url", { value: "https://final.test/stream" });
    stubFetch(() => response);

    const result = await webx.stream("http://foreman.test/stream");

    expect(result.response?.url).toBe("https://final.test/stream");
  });

  test("query 合并与请求体序列化跟 post 一致：缺省方法就是 POST", async () => {
    const calls = stubFetch(() => new Response("x"));

    await webx.stream("http://foreman.test/stream?keep=1", {
      query: { q: "新", skip: undefined },
      body: { input: "一句话。" },
      headers: { "x-key": "k" },
    });

    const url = new URL(calls[0]?.url ?? "");
    expect(url.searchParams.get("keep")).toBe("1");
    expect(url.searchParams.get("q")).toBe("新");
    expect(url.searchParams.has("skip")).toBe(false);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ input: "一句话。" }));
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("x-key")).toBe("k");
    expect(headers.get("content-type")).toBe("application/json");
  });

  test("非 2xx：response 为 null，error 带状态码与错误体（kind 是 http）", async () => {
    stubFetch(() => jsonResponse({ code: "tts_unavailable", message: "没装语音后端" }, 503));

    const { response, error } = await webx.stream("http://foreman.test/stream");

    expect(response).toBeNull();
    expect(error?.status).toBe(503);
    expect(error?.kind).toBe("http");
    // 错误体只读成文本预览：调用方拼人话时拿得到 code / message
    expect(error?.data).toStrictEqual({ code: "tts_unavailable", message: "没装语音后端" });
    expect(error?.message.startsWith('[POST] "http://foreman.test/stream": 503')).toBe(true);
  });

  test("超时：拿到响应头前被中止，落 error（kind 是 network），response 为 null", async () => {
    globalThis.fetch = ((_input: FetchInput, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      })) as typeof realFetch;

    const { response, error } = await webx.stream("http://foreman.test/stream", { timeout: 20 });

    expect(response).toBeNull();
    expect(error?.status).toBeNull();
    expect(error?.kind).toBe("network");
  });

  test("超时只覆盖响应头：body 还没读，计时器已经清掉", async () => {
    stubFetch(() => new Response("x", { status: 200 }));
    const realClearTimeout = globalThis.clearTimeout;
    let cleared = 0;
    globalThis.clearTimeout = ((timer?: Parameters<typeof realClearTimeout>[0]) => {
      cleared += 1;
      realClearTimeout(timer);
    }) as typeof realClearTimeout;

    try {
      await webx.stream("http://foreman.test/stream");
    } finally {
      globalThis.clearTimeout = realClearTimeout;
    }

    // 拿到响应头就收工：读流阶段的取消不归本文件管
    expect(cleared).toBe(1);
  });

  test("重试缺省与 post 一致：POST 撞 5xx 不重打，把错误交给调用方", async () => {
    let attempts = 0;
    globalThis.fetch = (() => {
      attempts += 1;

      return Promise.resolve(jsonResponse({ message: "boom" }, 503));
    }) as unknown as typeof realFetch;

    const { error } = await webx.stream("http://foreman.test/stream");

    expect(attempts).toBe(1);
    expect(error?.status).toBe(503);
    expect(error?.kind).toBe("http");
  });

  test("显式 GET：重试缺省与 get 一致，5xx 再打一次", async () => {
    let attempts = 0;
    globalThis.fetch = (() => {
      attempts += 1;

      return Promise.resolve(
        attempts === 1 ? jsonResponse({ message: "boom" }, 503) : new Response("ok"),
      );
    }) as unknown as typeof realFetch;

    const { response, error } = await webx.stream("http://foreman.test/stream", {
      method: "GET",
    });

    expect(attempts).toBe(2);
    expect(error).toBeNull();
    expect(response?.status).toBe(200);
  });
});

describe("webx 传 schema：返回的类型与运行时校验都跟着 schema 走", () => {
  const itemSchema = obj({ id: num() }, { open: true });

  test("schema 通过了：response.data 的字段直接可读（整份比，不看子集）", async () => {
    stubFetch(() => jsonResponse({ id: 7 }));

    const { response, error } = await webx.get("http://foreman.test/items", {
      schema: itemSchema,
    });
    if (error !== null) {
      throw new Error(`不该失败：${error.message}`);
    }

    expect(response.data).toStrictEqual({ id: 7 });
    // 下面这行是编译期断言：`data` 必须是 `Static<typeof itemSchema>`（`id: number`），
    // 不是 `unknown`，也不用调用方再写一遍类型。
    expect(response.data.id + 1).toBe(8);
  });

  test("post 也收 schema：body 照旧序列化，正文通过校验就带出去", async () => {
    const calls = stubFetch(() => jsonResponse({ written: true }));

    const { response } = await webx.post("http://foreman.test/write", {
      body: { k: "v" },
      schema: obj({ written: bool() }, { open: true }),
    });

    expect(response?.data).toStrictEqual({ written: true });
    expect(calls[0]?.init?.method).toBe("POST");
  });

  test("类型不对：落 error 那半边（status 照实是 200，不抛），message 带 url 与截断后的 JSON", async () => {
    stubFetch(() => jsonResponse({ id: "7" }));

    const { response, error } = await webx.get("http://foreman.test/items", {
      schema: itemSchema,
    });

    expect(response).toBeNull();
    expect(error?.status).toBe(200);
    expect(error?.kind).toBe("schema");
    expect(error?.message).toBe('响应正文不符合约定形状（http://foreman.test/items）：{"id":"7"}');
  });

  test("带 query 的 schema 失败：url 与文案都用合并 query 之后那一个地址", async () => {
    stubFetch(() => jsonResponse({ id: "7" }));

    const { error } = await webx.get("http://foreman.test/items", {
      query: { page: 2 },
      schema: itemSchema,
    });

    // 与 httpError / networkError 同一口径：WebError.url 是实际请求的那个地址
    expect(error?.url).toBe("http://foreman.test/items?page=2");
    expect(error?.message).toContain("http://foreman.test/items?page=2");
  });

  test("多余字段：保持 schema 开放口径，不判形状错", async () => {
    stubFetch(() => jsonResponse({ id: 7, extra: true }));

    const { response, error } = await webx.get("http://foreman.test/items", {
      schema: itemSchema,
    });

    expect(error).toBeNull();
    expect(response?.data as unknown).toStrictEqual({ id: 7, extra: true });
  });

  test("少字段：同样判形状认不出，脏数据不当成 schema 类型返回", async () => {
    stubFetch(() => jsonResponse({}));

    const { response, error } = await webx.get("http://foreman.test/items", {
      schema: itemSchema,
    });

    expect(response).toBeNull();
    expect(error?.kind).toBe("schema");
  });

  test("超长正文只截 120 字进文案（不把整份 body 写进日志）", async () => {
    const body = { id: 1, pad: "x".repeat(300) };
    stubFetch(() => jsonResponse(body));

    const { error } = await webx.get("http://foreman.test/items", {
      schema: obj({ id: str() }, { open: true }),
    });

    expect(error?.message.endsWith(JSON.stringify(body).slice(0, 120))).toBe(true);
    expect(error?.message).not.toContain("x".repeat(200));
  });

  test("不传 schema 的老调用：正文是什么就回什么，不校验", async () => {
    stubFetch(() => jsonResponse({ id: "7" }));

    const { response } = await webx.get<{ id: string }>("http://foreman.test/items");

    expect(response?.data).toStrictEqual({ id: "7" });
  });
});
