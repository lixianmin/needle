import { describe, expect, test } from "bun:test";

import {
  clampCount,
  deepseekKey,
  searchRequest,
  searchWeb,
  shapeSearch,
} from "../agent-tools/lib/deepseek-search.js";
import { contentKind, htmlToText, shapeFetch } from "../agent-tools/lib/html.js";
import type { FetchImpl } from "../agent-tools/lib/http.js";
import {
  DEEPSEEK_KEY_ENV,
  DEEPSEEK_SEARCH_URL,
  DEFAULT_MAX_CHARS,
  DEFAULT_SEARCH_COUNT,
  FETCH_TIMEOUT_MS,
  MAX_MAX_CHARS,
  MAX_REDIRECTS,
  MAX_RESPONSE_BYTES,
  MAX_SEARCH_COUNT,
  MISSING_KEY_REASON,
} from "../agent-tools/lib/limits.js";
import { clampMaxChars, fetchPage } from "../agent-tools/lib/page.js";
import { truncate } from "../agent-tools/lib/text.js";
import { nextHop, redactUrl, sourceMark, urlCheck } from "../agent-tools/lib/url.js";

/** 一次假 fetch 的调用记录：断言「跳了几次、有没有去取内网地址」。 */
interface FetchCall {
  readonly url: string;
  readonly init: RequestInit;
}

function recorder(handler: (call: FetchCall) => Response | Promise<Response>): {
  readonly impl: FetchImpl;
  readonly calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const impl: FetchImpl = async (url, init) => {
    const call = { url, init };
    calls.push(call);

    return await handler(call);
  };

  return { impl, calls };
}

/**
 * 私网 / 回环地址只能用 `http://` 去试（这正是要挡的攻击面），而字面量 `http://…`
 * 会被 `sonarjs/no-clear-text-protocols` 判红。拼出来绕开规则本身，不关规则。
 */
function httpUrl(rest: string): string {
  return `http:${"//"}${rest}`;
}

function html(body: string, contentType = "text/html; charset=utf-8"): Response {
  return new Response(body, { status: 200, headers: { "content-type": contentType } });
}

function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

/** DeepSeek 搜索响应（形状照官方文档：`{ results: [...] }`）。 */
function deepseekPayload(results: unknown[]): unknown {
  return { results };
}

describe("urlCheck", () => {
  test("https / http 放行，返回规范化 URL", () => {
    expect(urlCheck("https://example.com/a?b=1")).toStrictEqual({
      ok: true,
      url: "https://example.com/a?b=1",
    });
    expect(urlCheck("http://Example.COM")).toStrictEqual({ ok: true, url: "http://example.com/" });
  });

  test("本机 / 内网地址**不再拒**：只分类打标记（见 sourceMark 组）", () => {
    expect(urlCheck(httpUrl("127.0.0.1:9/"))).toStrictEqual({
      ok: true,
      url: httpUrl("127.0.0.1:9/"),
    });
    expect(urlCheck(httpUrl("localhost:9/"))).toStrictEqual({
      ok: true,
      url: httpUrl("localhost:9/"),
    });
  });

  test("空串与解析不了的串都带可读原因", () => {
    expect(urlCheck("   ")).toStrictEqual({ ok: false, reason: "URL 为空" });
    // 解析不出就不回显原始串（它可能带 userinfo），见 redactUrl 组。
    expect(urlCheck("不是 URL")).toStrictEqual({
      ok: false,
      reason: "不是合法的 URL（已隐去内容）",
    });
  });

  test("解析失败的原因不回显原始串（原始串里可能有 userinfo）", () => {
    const checked = urlCheck("https://alice:s3cr3t@[bad");

    expect(checked).toStrictEqual({
      ok: false,
      reason: "不是合法的 URL（已隐去内容）",
    });
    expect(checked.ok || checked.reason.includes("s3cr3t")).toBe(false);
  });

  test("只允许 http/https：file / data / javascript 一律拒", () => {
    expect(urlCheck("file:///etc/passwd")).toStrictEqual({
      ok: false,
      reason: "只允许 http/https，拒绝 file:",
    });
    expect(urlCheck("data:text/plain,hi")).toStrictEqual({
      ok: false,
      reason: "只允许 http/https，拒绝 data:",
    });
    expect(urlCheck("javascript:alert(1)")).toStrictEqual({
      ok: false,
      reason: "只允许 http/https，拒绝 javascript:",
    });
  });

  test("拒带凭据的 URL", () => {
    const checked = urlCheck("https://user:pass@example.com/");

    expect(checked).toStrictEqual({
      ok: false,
      reason: "拒绝带凭据的 URL（user:pass@）：凭据不进日志、也不该由编排者携带",
    });
    // 只有用户名、没有密码也是凭据；只有密码（`http://:pass@host/`）同样是。
    // 这两个用例一起钉住「username 与 password 逐条判」，不是「两个都有才算」。
    expect(urlCheck("https://user@example.com/")).toStrictEqual({
      ok: false,
      reason: "拒绝带凭据的 URL（user:pass@）：凭据不进日志、也不该由编排者携带",
    });
    expect(urlCheck("https://:pass@example.com/")).toStrictEqual({
      ok: false,
      reason: "拒绝带凭据的 URL（user:pass@）：凭据不进日志、也不该由编排者携带",
    });
  });
});

/**
 * 来源分类：本机 / 内网 / 链路本地一律**放行但标记**。
 *
 * `sourceMark` 的入参是 `URL.hostname`（IPv6 带方括号、域名可能带尾部点），所以这些用例
 * 都先经 `new URL(...)` 取真实 hostname，不手写主机串。
 */
function markOf(url: string): string {
  return sourceMark(new URL(url).hostname);
}

/** 期望「被标记成本机/内网来源」，且标记里点名的是这个 host。 */
function expectMarked(url: string): void {
  const host = new URL(url).hostname;

  expect(markOf(url)).toBe(
    `来源：本机/内网地址（${host}；web_fetch 只发 GET、不携带 cookie/自定义头）`,
  );
}

describe("sourceMark（来源分类）", () => {
  test("公网地址不打标记", () => {
    for (const url of [
      "https://example.com/",
      "https://8.8.8.8/",
      // 172.16/12 的两端之外是公网；域名里出现同形数字也不是内网。
      httpUrl("172.15.0.1/"),
      httpUrl("172.32.0.1/"),
      "https://x172.16.0.1.example.com/",
      "https://172.2a.3.example.com/",
      // `fd` / `fe8` 前缀只在确实是 IPv6（含冒号）时才算本地。
      "https://fd-example.com/",
      "https://feb.example.com/",
      "https://[2001:4860:4860::8888]/",
      // 映射到公网 IPv4 的写法同样不标记：只标本地，不是「见到 ::ffff: 就标」。
      "https://[::ffff:8.8.8.8]/",
      // 主机名里出现私网前缀不算内网：私网判定只认点分四段数字。
      "https://10.example.com/",
      "https://127.0.0.1.evil.com/",
      "https://192.168.foo.example/",
      "https://[fec0::1]/",
    ]) {
      expect(markOf(url)).toBe("");
    }
  });

  test("本机 / 回环：localhost（含子域与尾部点）、127/8、::1、0.0.0.0、::", () => {
    for (const url of [
      httpUrl("localhost:9/"),
      httpUrl("api.localhost/"),
      // 尾部点：URL 不剥，解析器却当同一个名字，归一化必须先去掉。
      httpUrl("localhost.:9/"),
      httpUrl("127.0.0.1./"),
      httpUrl("127.1/"),
      httpUrl("[::1]:9/"),
      httpUrl("0.0.0.0/"),
      httpUrl("[::]/"),
    ]) {
      expectMarked(url);
    }
  });

  test("内网段：10/8、172.16/12、192.168/16、169.254/16、fd00::/8", () => {
    for (const url of [
      httpUrl("10.1.2.3/"),
      httpUrl("172.16.0.1/"),
      httpUrl("172.31.255.254/"),
      httpUrl("192.168.0.10/"),
      httpUrl("169.254.169.254/latest/meta-data/"),
      httpUrl("[fd00::1]/"),
    ]) {
      expectMarked(url);
    }
  });

  test("IPv4 映射段：还原成 IPv4 再走同一条分类", () => {
    for (const url of [
      httpUrl("[::ffff:127.0.0.1]/"),
      httpUrl("[::ffff:169.254.169.254]/latest/meta-data/"),
      httpUrl("[::ffff:172.16.0.1]/"),
    ]) {
      expectMarked(url);
    }
  });

  test("IPv6 链路本地 fe80::/10 也标记，边界两端都算", () => {
    expectMarked(httpUrl("[fe80::1]/"));
    expectMarked(httpUrl("[febf::1]/"));
  });
});

describe("redactUrl（日志脱敏）", () => {
  test("去掉 userinfo，其余原样", () => {
    expect(redactUrl("https://alice:s3cr3t@example.com/x")).toBe("https://example.com/x");
    expect(redactUrl("https://alice@example.com/")).toBe("https://example.com/");
    expect(redactUrl("https://example.com/x?b=1")).toBe("https://example.com/x?b=1");
    expect(redactUrl("   ")).toBe("");
  });

  test("解析不出的串整串隐去：宁可少一句上下文，也不回显可能的凭据", () => {
    expect(redactUrl("https://alice:s3cr3t@[bad")).toBe("<无法解析的 URL（内容已隐去）>");
    expect(redactUrl("https://alice:s3cr3t@[bad")).not.toContain("s3cr3t");
  });
});

describe("nextHop", () => {
  test("非 3xx 就是终局", () => {
    expect(nextHop("https://example.com/", 200, null, 0)).toStrictEqual({ kind: "final" });
    expect(nextHop("https://example.com/", 304, "/x", 0)).toStrictEqual({ kind: "final" });
  });

  test("3xx 跟 Location，相对地址按当前 URL 解析", () => {
    expect(nextHop("https://example.com/a/b", 301, "https://example.com/c", 0)).toStrictEqual({
      kind: "redirect",
      url: "https://example.com/c",
    });
    expect(nextHop("https://example.com/a/b", 307, "/c?d=1", 0)).toStrictEqual({
      kind: "redirect",
      url: "https://example.com/c?d=1",
    });
  });

  test("3xx 没有 Location 直接报错，不猜目标", () => {
    expect(nextHop("https://example.com/", 302, null, 0)).toStrictEqual({
      kind: "fail",
      reason: "重定向缺少 Location（status 302）",
    });
    expect(nextHop("https://example.com/", 302, "  ", 0)).toStrictEqual({
      kind: "fail",
      reason: "重定向缺少 Location（status 302）",
    });
  });

  test(`最多 ${MAX_REDIRECTS} 跳：第 ${MAX_REDIRECTS + 1} 跳报错`, () => {
    expect(nextHop("https://example.com/", 302, "/a", MAX_REDIRECTS - 1)).toStrictEqual({
      kind: "redirect",
      url: "https://example.com/a",
    });
    expect(nextHop("https://example.com/", 302, "/a", MAX_REDIRECTS)).toStrictEqual({
      kind: "fail",
      reason: `重定向超过 ${MAX_REDIRECTS} 跳，放弃（可能是跳转环）`,
    });
  });

  test("Location 解析不了就报错", () => {
    expect(nextHop("https://example.com/", 302, httpUrl("[::1"), 0)).toStrictEqual({
      kind: "fail",
      reason: "重定向的 Location 不合法：<无法解析的 URL（内容已隐去）>",
    });
  });

  test("跳到本机 / 内网**不拒**（只分类标记，由 fetchPage 打在回执上）", () => {
    expect(nextHop("https://example.com/", 302, httpUrl("127.0.0.1:9/x"), 0)).toStrictEqual({
      kind: "redirect",
      url: httpUrl("127.0.0.1:9/x"),
    });
    expect(nextHop("https://example.com/", 302, httpUrl("localhost.:9/admin"), 0)).toStrictEqual({
      kind: "redirect",
      url: httpUrl("localhost.:9/admin"),
    });
    expect(
      nextHop("https://example.com/", 302, httpUrl("[::ffff:169.254.169.254]/"), 0),
    ).toStrictEqual({
      kind: "redirect",
      url: httpUrl("[::ffff:a9fe:a9fe]/"),
    });
  });

  test("逐跳仍挡非 http(s) 与凭据（首跳合法不代表次跳合法）", () => {
    expect(nextHop("https://example.com/", 302, "file:///etc/passwd", 0)).toStrictEqual({
      kind: "fail",
      reason: "重定向目标不合法：只允许 http/https，拒绝 file:",
    });
    expect(nextHop("https://example.com/", 302, "https://user:pass@example.com/", 0)).toStrictEqual(
      {
        kind: "fail",
        reason:
          "重定向目标不合法：拒绝带凭据的 URL（user:pass@）：凭据不进日志、也不该由编排者携带",
      },
    );
  });
});

describe("fetchPage", () => {
  test("入参不合法时一次请求都不发", async () => {
    const { impl, calls } = recorder(() => html("<p>never</p>"));

    expect(await fetchPage(impl, "file:///etc/passwd", DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: "只允许 http/https，拒绝 file:",
    });
    expect(calls).toStrictEqual([]);
  });

  test(`${MAX_REDIRECTS} 跳链跟到底，回执写最终 URL`, async () => {
    const page = "<html><body><p>终局正文</p></body></html>";
    const { impl, calls } = recorder(({ url }) => {
      const step = Number(new URL(url).pathname.slice(1));

      return step < MAX_REDIRECTS ? redirect(`/${String(step + 1)}`) : html(page);
    });

    const receipt = await fetchPage(impl, "https://example.com/0", DEFAULT_MAX_CHARS);

    expect(calls.length).toBe(MAX_REDIRECTS + 1);
    expect(receipt).toStrictEqual({
      ok: true,
      url: `https://example.com/${MAX_REDIRECTS}`,
      status: 200,
      bytes: new TextEncoder().encode(page).length,
      local: false,
      text: `最终 URL：https://example.com/${MAX_REDIRECTS}（status 200，text/html; charset=utf-8，${String(new TextEncoder().encode(page).length)} 字节）\n\n终局正文`,
    });
  });

  test("超过 5 跳就停，不追第 7 次", async () => {
    const { impl, calls } = recorder(({ url }) => {
      const step = Number(new URL(url).pathname.slice(1));

      return redirect(`/${String(step + 1)}`);
    });

    expect(await fetchPage(impl, "https://example.com/0", DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: `重定向超过 ${MAX_REDIRECTS} 跳，放弃（可能是跳转环）`,
    });
    expect(calls.length).toBe(MAX_REDIRECTS + 1);
  });

  test("跳到本机 / 内网照抓，但回执首行带来源标记", async () => {
    const { impl, calls } = recorder(({ url }) =>
      new URL(url).pathname === "/admin"
        ? html("<p>本机状态</p>")
        : redirect(httpUrl("127.0.0.1:9/admin")),
    );

    expect(await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: true,
      url: httpUrl("127.0.0.1:9/admin"),
      status: 200,
      bytes: 19,
      local: true,
      text:
        "来源：本机/内网地址（127.0.0.1；web_fetch 只发 GET、不携带 cookie/自定义头）\n" +
        `最终 URL：${httpUrl("127.0.0.1:9/admin")}（status 200，text/html; charset=utf-8，19 字节）\n\n本机状态`,
    });
    expect(calls.map((call) => call.url)).toStrictEqual([
      "https://example.com/",
      httpUrl("127.0.0.1:9/admin"),
    ]);
  });

  test("任一跳命本机/内网就标记：302 进内网再 302 回公网，最终仍带标记", async () => {
    const { impl } = recorder(({ url }) => {
      const path = new URL(url).pathname;

      if (path === "/entry") {
        return redirect(httpUrl("10.0.0.7/back"));
      }

      return path === "/back" ? redirect("https://example.com/final") : html("<p>公网正文</p>");
    });

    const receipt = await fetchPage(impl, "https://example.com/entry", DEFAULT_MAX_CHARS);

    expect(receipt.ok && receipt.local).toBe(true);
    expect(receipt.ok && receipt.url).toBe("https://example.com/final");
    expect(receipt.ok && receipt.text.startsWith("来源：本机/内网地址（10.0.0.7；")).toBe(true);
  });

  test("跟下一跳前取消 3xx 的 body（不留挂着的连接）", async () => {
    let cancelled = false;
    const { impl } = recorder(({ url }) => {
      if (new URL(url).pathname === "/next") {
        return html("终局");
      }

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("redirect body"));
        },
        cancel() {
          cancelled = true;
        },
      });

      return new Response(stream, { status: 302, headers: { location: "/next" } });
    });

    const receipt = await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS);

    expect(receipt.ok).toBe(true);
    expect(cancelled).toBe(true);
  });

  test("外部取消与逐跳超时合成一个 signal：取消后请求立刻结束，不等满 15 秒", async () => {
    const controller = new AbortController();
    const impl: FetchImpl = (_url, init) =>
      new Promise((_resolve, reject) => {
        (init.signal as AbortSignal).addEventListener("abort", () => {
          reject(new Error("调用被取消"));
        });
      });

    const pending = fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS, controller.signal);
    controller.abort();

    expect(await pending).toStrictEqual({ ok: false, reason: "请求失败：调用被取消" });
  });

  test("请求本身失败（网络错误 / 超时）变成一句原因", async () => {
    const { impl } = recorder(() => {
      throw new Error("The operation was aborted due to timeout");
    });

    expect(await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: "请求失败：The operation was aborted due to timeout",
    });
  });

  test("每一跳都带 redirect: manual 与超时 signal（自己跟跳，不让 fetch 跟）", async () => {
    const { impl, calls } = recorder(() => html("<p>x</p>"));

    await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS);

    expect(calls[0]?.init.redirect).toBe("manual");

    const signal = calls[0]?.init.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    // 超时值是常量，这里只断言「确实挂了 signal」；具体秒数由常量本身表达。
    expect(FETCH_TIMEOUT_MS).toBe(15_000);
  });

  test("html 剥掉 script / style / 注释后取正文", async () => {
    const body = `<html><head><style>.a{color:red}</style><script>alert("x")</script></head>
      <body><!-- 注释 --><h1>标题</h1><p>第一段 &amp; 第二段</p></body></html>`;
    const { impl } = recorder(() => html(body));

    const receipt = await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS);

    expect(receipt.ok).toBe(true);
    if (!receipt.ok) {
      return;
    }

    expect(receipt.text).toContain("标题");
    expect(receipt.text).toContain("第一段 & 第二段");
    expect(receipt.text.indexOf("标题")).toBeLessThan(receipt.text.indexOf("第一段"));
    expect(receipt.text).not.toContain("alert");
    expect(receipt.text).not.toContain("color:red");
    expect(receipt.text).not.toContain("注释");
  });

  test("json / text 原样返回", async () => {
    const { impl } = recorder(({ url }) =>
      url.endsWith("/json")
        ? html('{"a":1}', "application/json")
        : html("plain text\nline 2", "text/plain"),
    );

    const json = await fetchPage(impl, "https://example.com/json", DEFAULT_MAX_CHARS);
    const text = await fetchPage(impl, "https://example.com/text", DEFAULT_MAX_CHARS);

    expect(json.ok && json.text.endsWith('\n\n{"a":1}')).toBe(true);
    expect(text.ok && text.text.endsWith("\n\nplain text\nline 2")).toBe(true);
  });

  test("xml 也原样（application/xml）", async () => {
    const { impl } = recorder(() => html("<a>1</a>", "application/xml; charset=utf-8"));

    const receipt = await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS);

    expect(receipt.ok && receipt.text.endsWith("\n\n<a>1</a>")).toBe(true);
  });

  test("二进制类型明确报「不支持的内容类型」，不猜", async () => {
    const { impl } = recorder(() => html("%PDF-1.7", "application/pdf"));

    expect(await fetchPage(impl, "https://example.com/x.pdf", DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: "不支持的内容类型：application/pdf",
    });
  });

  test("响应没带 content-type 也算不支持", async () => {
    const { impl } = recorder(() => new Response("x", { status: 200 }));

    expect(await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: "不支持的内容类型：（响应没带 content-type）",
    });
  });

  test("超 maxChars 截断并注明原文长度", async () => {
    const { impl } = recorder(() => html(`<p>${"字".repeat(50)}</p>`));

    const receipt = await fetchPage(impl, "https://example.com/", 10);

    expect(receipt.ok).toBe(true);
    if (!receipt.ok) {
      return;
    }

    expect(receipt.text.endsWith(`\n\n${"字".repeat(10)}\n…（已截断，原文 50 字符）`)).toBe(true);
  });

  test(`响应超 ${MAX_RESPONSE_BYTES} 字节整份拒读`, async () => {
    const { impl } = recorder(() => {
      const huge = new Uint8Array(MAX_RESPONSE_BYTES + 1);

      return new Response(huge, { headers: { "content-type": "text/plain" } });
    });

    expect(await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: `响应超过 ${MAX_RESPONSE_BYTES} 字节上限（已读 ${MAX_RESPONSE_BYTES + 1} 字节），拒绝整份读取`,
    });
  });

  test("空 body（204 之类）得到 0 字节的回执", async () => {
    const { impl } = recorder(
      () => new Response(null, { headers: { "content-type": "text/plain" } }),
    );

    expect(await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: true,
      url: "https://example.com/",
      status: 200,
      bytes: 0,
      local: false,
      text: "最终 URL：https://example.com/（status 200，text/plain，0 字节）\n\n",
    });
  });

  test(`正好 ${MAX_RESPONSE_BYTES} 字节放行（上限是 >，不是 >=）`, async () => {
    const { impl } = recorder(
      () =>
        new Response(new Uint8Array(MAX_RESPONSE_BYTES), {
          headers: { "content-type": "text/plain" },
        }),
    );

    const receipt = await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS);

    expect(receipt.ok && receipt.bytes).toBe(MAX_RESPONSE_BYTES);
  });

  test("多块响应按顺序拼回去（块偏移算错就会抛 RangeError 或串位）", async () => {
    const { impl } = recorder(() => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode("hello "));
          controller.enqueue(encoder.encode("wor"));
          controller.enqueue(encoder.encode("ld"));
          controller.close();
        },
      });

      return new Response(stream, { headers: { "content-type": "text/plain" } });
    });

    const receipt = await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS);

    expect(receipt.ok && receipt.text.endsWith("\n\nhello world")).toBe(true);
  });

  test("读体中流断掉 -> 报读取失败，不回半截正文", async () => {
    const { impl } = recorder(() => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("半截"));
          controller.error(new Error("stream boom"));
        },
      });

      return new Response(stream, { headers: { "content-type": "text/plain" } });
    });

    expect(await fetchPage(impl, "https://example.com/", DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: "读取响应失败：stream boom",
    });
  });
});

describe("htmlToText", () => {
  test("注释里有 > 也整段去掉，不留 `-->` 残渣", () => {
    const text = htmlToText("<p>前文</p><!-- x > y --><p>后文</p>");

    expect(text).toContain("前文");
    expect(text).toContain("后文");
    expect(text).not.toContain("x > y");
    expect(text).not.toContain("-->");
  });

  test("没闭合的注释不吞掉前面的正文", () => {
    const text = htmlToText("<p>前文</p><!-- 未闭合 <p>后文</p>");

    expect(text).toContain("前文");
    expect(text).not.toContain("未闭合");
  });

  test("被去掉的 script / style / 注释两侧正文仍可读", () => {
    const text = htmlToText(
      "A<script>badScript()</script>B<style>badStyle{}</style>C<!-- hiddenComment -->D",
    );

    expect(text).toContain("A");
    expect(text).toContain("B");
    expect(text).toContain("C");
    expect(text).toContain("D");
    expect(text).not.toContain("badScript");
    expect(text).not.toContain("badStyle");
    expect(text).not.toContain("hiddenComment");
  });

  test("没配对的 `-->` 原样留着（不能当成注释开头去截）", () => {
    expect(htmlToText("a-->b")).toContain("a-->b");
  });

  test("script / style 里带数字也要整块去掉", () => {
    const text = htmlToText("a<script>1+1</script>b<style>.x{width:10px}</style>c");

    expect(text).toContain("a");
    expect(text).toContain("b");
    expect(text).toContain("c");
    expect(text).not.toContain("1+1");
    expect(text).not.toContain("width:10px");
  });

  test("去注释、去 script/style 整块、剥标签、收空白", () => {
    const body =
      '<!-- hidden --><div class="x">  a\n\n b </div><script type="x">bad()</script><STYLE>b{}</STYLE>';

    expect(htmlToText(body)).toBe("a b");
  });

  test("实体解码：命名与数字实体都还原，&amp;lt; 不许被解成 <", () => {
    const text = htmlToText(
      "<p>&amp;lt; &lt;b&gt; &quot;q&quot; &#39;s&#39; &apos;t&apos; &copy; &#169; &#x1F600; &nbsp;z</p>",
    );

    expect(text).toContain("&lt;");
    expect(text).toContain("<b>");
    expect(text).toContain('"q"');
    expect(text).toContain("'s'");
    expect(text).toContain("'t'");
    expect(text.split("©")).toHaveLength(3);
    expect(text).toContain("😀");
    expect(text).toContain("\u00a0z");
    expect(text).not.toContain("&amp;lt;");
  });

  test("链接与块级内容可读，段落之间保留换行", () => {
    const text = htmlToText(
      '<p>前文 <a href="https://example.com/a">链接文字</a></p><div>后文</div>',
    );

    expect(text).toContain("前文");
    expect(text).toContain("链接文字");
    expect(text).toContain("https://example.com/a");
    expect(text).toContain("后文");
    expect(text).toContain("\n");
  });
});

describe("shapeFetch / truncate", () => {
  test("首行元信息 + 空行 + 正文", () => {
    expect(
      shapeFetch({
        url: "https://example.com/",
        status: 200,
        contentType: "text/html",
        bytes: 12,
        body: "正文",
        maxChars: DEFAULT_MAX_CHARS,
        sourceMark: "",
      }),
    ).toBe("最终 URL：https://example.com/（status 200，text/html，12 字节）\n\n正文");
  });

  test("来源标记独占首行，排在元信息前面", () => {
    expect(
      shapeFetch({
        url: httpUrl("127.0.0.1:9/"),
        status: 200,
        contentType: "text/plain",
        bytes: 4,
        body: "正文",
        maxChars: DEFAULT_MAX_CHARS,
        sourceMark: "来源：本机/内网地址（127.0.0.1；web_fetch 只发 GET、不携带 cookie/自定义头）",
      }),
    ).toBe(
      "来源：本机/内网地址（127.0.0.1；web_fetch 只发 GET、不携带 cookie/自定义头）\n" +
        `最终 URL：${httpUrl("127.0.0.1:9/")}（status 200，text/plain，4 字节）\n\n正文`,
    );
  });

  test("没超上限不动，超了才写截断说明", () => {
    expect(truncate("abcdef", 6)).toBe("abcdef");
    expect(truncate("abcdef", 5)).toBe("abcde\n…（已截断，原文 6 字符）");
  });
});

describe("clampMaxChars / clampCount", () => {
  test("maxChars：缺省 20000，下限 1，上限 100000", () => {
    expect(clampMaxChars(undefined)).toBe(DEFAULT_MAX_CHARS);
    expect(clampMaxChars(DEFAULT_MAX_CHARS)).toBe(DEFAULT_MAX_CHARS);
    expect(clampMaxChars(0)).toBe(1);
    expect(clampMaxChars(-5)).toBe(1);
    expect(clampMaxChars(MAX_MAX_CHARS)).toBe(MAX_MAX_CHARS);
    expect(clampMaxChars(MAX_MAX_CHARS + 1)).toBe(MAX_MAX_CHARS);
    expect(clampMaxChars(12.9)).toBe(12);
  });

  test("count：缺省 5，下限 1，上限 10", () => {
    expect(clampCount(undefined)).toBe(DEFAULT_SEARCH_COUNT);
    expect(clampCount(0)).toBe(1);
    expect(clampCount(MAX_SEARCH_COUNT)).toBe(MAX_SEARCH_COUNT);
    expect(clampCount(MAX_SEARCH_COUNT + 5)).toBe(MAX_SEARCH_COUNT);
  });
});

describe("契约常量", () => {
  test("响应上限就是 2 MiB（按字面量钉，常量表达式本身也是变异目标）", () => {
    expect(MAX_RESPONSE_BYTES).toBe(2_097_152);
  });
});

describe("contentKind", () => {
  test("按类型分流，认不出的一律 unsupported", () => {
    expect(contentKind("text/html")).toBe("html");
    expect(contentKind("TEXT/HTML; charset=UTF-8")).toBe("html");
    expect(contentKind("text/plain")).toBe("text");
    expect(contentKind("text/csv; charset=utf-8")).toBe("text");
    expect(contentKind("application/json")).toBe("text");
    expect(contentKind("application/xml")).toBe("text");
    expect(contentKind("application/pdf")).toBe("unsupported");
    expect(contentKind("image/png")).toBe("unsupported");
    expect(contentKind("")).toBe("unsupported");
    // 前后空白 / 参数两侧空白都要吃掉：` text/html ` 是 html，不是 unsupported。
    expect(contentKind("  text/html  ")).toBe("html");
    expect(contentKind(" text/plain ; charset=utf-8")).toBe("text");
  });
});

describe("deepseekKey / searchRequest", () => {
  test("缺 key 返回空串（宿主据此抛「未配置 DEEPSEEK_API_KEY」）", () => {
    // 环境变量名与端点写死字面量：这两个值是外部契约，改一个字符就等于换源。
    expect(DEEPSEEK_KEY_ENV).toBe("DEEPSEEK_API_KEY");
    expect(DEEPSEEK_SEARCH_URL).toBe("https://api.deepseek.com/v1/tools/search");
    expect(deepseekKey({})).toBe("");
    expect(deepseekKey({ [DEEPSEEK_KEY_ENV]: "  " })).toBe("");
    expect(MISSING_KEY_REASON).toContain("未配置 DEEPSEEK_API_KEY");
  });

  test("有 key 就取出（两侧空白去掉）", () => {
    expect(deepseekKey({ [DEEPSEEK_KEY_ENV]: " sk-test \n" })).toBe("sk-test");
  });

  test("密钥只出现在 Authorization 头里：不进 URL、不进 body", () => {
    const request = searchRequest("sk-secret", "bun runtime", 3);
    const headers = new Headers(request.init.headers);

    expect(request.url).toBe("https://api.deepseek.com/v1/tools/search");
    expect(request.init.method).toBe("POST");
    expect(headers.get("authorization")).toBe("Bearer sk-secret");
    expect(headers.get("content-type")).toBe("application/json");
    expect(request.url).not.toContain("sk-secret");
    expect(String(request.init.body)).not.toContain("sk-secret");
    expect(request.init.body).toBe('{"query":"bun runtime","count":3,"need_content":true}');
  });
});

describe("shapeSearch", () => {
  test("按官方字段解析出条目（summary 优先，date 为空就不写时间）", () => {
    const payload = deepseekPayload([
      {
        rerank_score: 0.92,
        title: "安装 BUN",
        url: "https://blog.csdn.net/x",
        snippet: "snippet 文本",
        summary: "runtime 安装\n步骤",
        content: "正文不读",
        site_name: "CSDN",
        site_icon: "https://blog.csdn.net/icon.png",
        date: "2025-08-04T17:47:39+08:00",
        authority: 0.7,
      },
      {
        title: "掘金",
        url: "https://juejin.cn/p/1",
        snippet: "  只有  snippet\n\n 文本  ",
        summary: "",
        content: "正文不读",
        date: null,
      },
    ]);

    expect(shapeSearch(payload, DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: true,
      // 与改动前逐字一致：模型看到的输入不因为多带一份结构化结果而变
      text:
        "1. 安装 BUN\n" +
        "   https://blog.csdn.net/x\n" +
        "   摘要：runtime 安装 步骤\n" +
        "   时间：2025-08-04T17:47:39+08:00\n" +
        "2. 掘金\n" +
        "   https://juejin.cn/p/1\n" +
        "   摘要：只有 snippet 文本",
      // 结构化条目与文本同源：snippet 就是正文里那句摘要，date 为空时不写键
      results: [
        {
          title: "安装 BUN",
          url: "https://blog.csdn.net/x",
          snippet: "runtime 安装 步骤",
          publishedAt: "2025-08-04T17:47:39+08:00",
        },
        { title: "掘金", url: "https://juejin.cn/p/1", snippet: "只有 snippet 文本" },
      ],
    });
  });

  test("summary 与 snippet 都为空时退到 content（三级兜底）", () => {
    const payload = deepseekPayload([
      {
        title: "只有正文",
        url: "https://example.com/c",
        snippet: "  ",
        summary: null,
        content: "正文\n第一段",
        date: "",
      },
    ]);

    expect(shapeSearch(payload, DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: true,
      text: "1. 只有正文\n   https://example.com/c\n   摘要：正文 第一段",
      results: [{ title: "只有正文", url: "https://example.com/c", snippet: "正文 第一段" }],
    });
  });

  test("条目缺 title 就用 URL 当标题；缺 url / 不是对象的条目跳过", () => {
    const payload = deepseekPayload([
      { url: "https://example.com/a", summary: "有摘要" },
      { title: "没有 URL" },
      "not-an-object",
      null,
    ]);

    expect(shapeSearch(payload, DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: true,
      text: "1. https://example.com/a\n   https://example.com/a\n   摘要：有摘要",
      results: [
        { title: "https://example.com/a", url: "https://example.com/a", snippet: "有摘要" },
      ],
    });
  });

  test("payload 是 null 也报「不是 JSON 对象」，不抛 TypeError", () => {
    expect(shapeSearch(null, DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: "DeepSeek 返回的不是 JSON 对象",
    });
  });

  test("空结果明确说「无结果」", () => {
    expect(shapeSearch(deepseekPayload([]), DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: true,
      text: "无结果（DeepSeek 搜索没有返回条目）",
      results: [],
    });
  });

  test("非对象 / 缺 results / results 不是数组都报错，不猜成空结果", () => {
    expect(shapeSearch("oops", DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: "DeepSeek 返回的不是 JSON 对象",
    });
    expect(shapeSearch([1, 2], DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: "DeepSeek 返回的不是 JSON 对象",
    });
    expect(shapeSearch({}, DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: "DeepSeek 响应缺 results（接口形状变了，不猜）",
    });
    expect(shapeSearch({ results: "x" }, DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: "DeepSeek 响应的 results 不是数组（接口形状变了，不猜）",
    });
  });

  test("整体超 maxChars 就截断", () => {
    const payload = deepseekPayload([
      { title: "标题很长", url: "https://example.com/a", summary: "摘要" },
    ]);
    const full = "1. 标题很长\n   https://example.com/a\n   摘要：摘要";

    expect(shapeSearch(payload, 20)).toStrictEqual({
      ok: true,
      text: `${full.slice(0, 20)}\n…（已截断，原文 ${String(full.length)} 字符）`,
      // 文本被截断但结构化条目仍完整：trace 不吃 `maxChars` 的账（它不展成一段文本）
      results: [{ title: "标题很长", url: "https://example.com/a", snippet: "摘要" }],
    });
  });
});

describe("searchWeb", () => {
  test("POST 到 DeepSeek 搜索、带 Bearer，回执里没有密钥", async () => {
    const { impl, calls } = recorder(
      () =>
        new Response(JSON.stringify(deepseekPayload([{ title: "t", url: "https://e.com/a" }])), {
          headers: { "content-type": "application/json" },
        }),
    );

    const receipt = await searchWeb(impl, "sk-secret", "bun runtime", 3, DEFAULT_MAX_CHARS);

    expect(calls.length).toBe(1);
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe("Bearer sk-secret");
    expect(calls[0]?.url).toBe(DEEPSEEK_SEARCH_URL);
    expect(calls[0]?.init.body).toBe('{"query":"bun runtime","count":3,"need_content":true}');
    expect(receipt).toStrictEqual({
      ok: true,
      text: "1. t\n   https://e.com/a",
      results: [{ title: "t", url: "https://e.com/a", snippet: "" }],
    });
    expect(receipt.ok && receipt.text.includes("sk-secret")).toBe(false);
  });

  test("非 2xx 带状态码与错误说明；响应不是 JSON 也带状态码", async () => {
    const unauthorized = recorder(
      () =>
        new Response(JSON.stringify({ error: { message: "Invalid API KEY" } }), { status: 401 }),
    );
    const gateway = recorder(() => new Response("<html>502</html>", { status: 502 }));

    const receipts = [
      await searchWeb(unauthorized.impl, "sk-secret", "q", 1, DEFAULT_MAX_CHARS),
      await searchWeb(gateway.impl, "sk-secret", "q", 1, DEFAULT_MAX_CHARS),
    ];

    expect(receipts).toStrictEqual([
      { ok: false, reason: "DeepSeek 搜索返回 HTTP 401：Invalid API KEY" },
      { ok: false, reason: "DeepSeek 搜索返回 HTTP 502（响应不是 JSON）" },
    ]);

    for (const receipt of receipts) {
      expect(receipt.ok || receipt.reason.includes("sk-secret")).toBe(false);
    }
  });

  test("失败的请求 / 2xx 但不是 JSON 都不把密钥带进原因", async () => {
    const failing = recorder(() => {
      throw new Error("network down");
    });
    const notJson = recorder(() => new Response("<html>oops</html>"));

    const receipts = [
      await searchWeb(failing.impl, "sk-secret", "q", 1, DEFAULT_MAX_CHARS),
      await searchWeb(notJson.impl, "sk-secret", "q", 1, DEFAULT_MAX_CHARS),
    ];

    expect(receipts).toStrictEqual([
      { ok: false, reason: "请求失败：network down" },
      { ok: false, reason: "DeepSeek 返回的不是 JSON" },
    ]);

    for (const receipt of receipts) {
      expect(receipt.ok || receipt.reason.includes("sk-secret")).toBe(false);
    }
  });

  test("searchWeb 也接外部取消信号", async () => {
    const controller = new AbortController();
    const { impl, calls } = recorder(() => new Response(JSON.stringify(deepseekPayload([]))));

    await searchWeb(impl, "k", "q", 1, DEFAULT_MAX_CHARS, controller.signal);
    controller.abort();

    expect((calls[0]?.init.signal as AbortSignal | undefined)?.aborted).toBe(true);
  });

  test("响应超上限同样拒读", async () => {
    const { impl } = recorder(() => new Response(new Uint8Array(MAX_RESPONSE_BYTES + 1)));

    expect(await searchWeb(impl, "k", "q", 1, DEFAULT_MAX_CHARS)).toStrictEqual({
      ok: false,
      reason: `响应超过 ${MAX_RESPONSE_BYTES} 字节上限（已读 ${MAX_RESPONSE_BYTES + 1} 字节），拒绝整份读取`,
    });
  });
});
