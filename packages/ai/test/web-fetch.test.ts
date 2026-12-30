/**
 * `web_fetch` 工具层的单测：参数夹取、协议白名单、成功日志字段与失败脱敏。
 *
 * 判定层（URL 校验 / 重定向 / 大小上限）由 `fetch.test.ts` 覆盖，fetch 一律用假的，测试不碰网络。
 */
import { compile, type Schema } from "@earendil-works/pi-schema";
import { describe, expect, test } from "bun:test";

import { MAX_MAX_CHARS } from "../src/agent-tools/lib/limits.js";
import { describeOutput, webFetchTool } from "../src/index.js";
import { depsOf, logsOf, rejectionOf, runnerOf, textOf } from "./test-doubles.js";

describe("web_fetch", () => {
  test("参数 schema：url 必填、maxChars 可选整数、raw 可选布尔且带描述，且保持开放", () => {
    const tool = webFetchTool(depsOf(() => new Response("x")).deps);
    const params = tool.parameters as {
      readonly required?: string[];
      readonly properties?: Record<string, { readonly type?: string; readonly description?: string }>;
    };

    expect(params.required).toStrictEqual(["url"]);
    expect(params.properties?.url).toMatchObject({ type: "string" });
    expect(params.properties?.maxChars).toMatchObject({ type: "integer" });
    expect(params.properties?.raw).toMatchObject({ type: "boolean" });
    expect(params.properties?.raw?.description).toContain("text/html");
    expect(Object.hasOwn(params, "additionalProperties")).toBe(false);
  });

  test("raw 缺省或 false：HTML 仍转纯文本，不含 script / style", async () => {
    const page =
      "<html><head><style>.a{color:red}</style></head><body><script>alert(1)</script><p>正文</p></body></html>";
    for (const params of [
      { url: "https://example.com/" },
      { url: "https://example.com/", raw: false },
    ]) {
      const { deps } = depsOf(
        () => new Response(page, { headers: { "content-type": "text/html" } }),
      );
      const text = textOf(await runnerOf(webFetchTool(deps)).execute(params));

      expect(text).toContain("最终 URL：https://example.com/");
      expect(text).toContain("正文");
      expect(text).not.toContain("<script>");
      expect(text).not.toContain("<style>");
    }
  });

  test("raw: true：HTML 返回解码后的原文含 script / style，保留首行元信息", async () => {
    const page =
      "<html><head><style>.a{color:red}</style></head><body><script>fetch('/api')</script><p>正文</p></body></html>";
    const { deps } = depsOf(
      () => new Response(page, { headers: { "content-type": "text/html" } }),
    );
    const text = textOf(
      await runnerOf(webFetchTool(deps)).execute({ url: "https://example.com/", raw: true }),
    );

    expect(text.startsWith("最终 URL：https://example.com/（status 200，text/html，")).toBe(true);
    expect(text).toContain("<script>fetch('/api')</script>");
    expect(text).toContain("<style>.a{color:red}</style>");
  });

  test("raw: true：非 HTML 与默认结果相同", async () => {
    const body = "{\"a\":1}";
    const run = async (raw?: boolean) => {
      const { deps } = depsOf(
        () => new Response(body, { headers: { "content-type": "application/json" } }),
      );
      return textOf(
        await runnerOf(webFetchTool(deps)).execute({
          url: "https://example.com/",
          ...(raw === undefined ? {} : { raw }),
        }),
      );
    };

    expect(await run(true)).toBe(await run());
  });

  test("raw: true：HTML 仍按 maxChars 截断", async () => {
    const page = `<p>${"a".repeat(100)}</p>`;
    const { deps } = depsOf(
      () => new Response(page, { headers: { "content-type": "text/html" } }),
    );
    const text = textOf(
      await runnerOf(webFetchTool(deps)).execute({
        url: "https://example.com/",
        raw: true,
        maxChars: 20,
      }),
    );

    expect(text).toContain(`\n\n${page.slice(0, 20)}\n…（已截断，原文 ${page.length} 字符）`);
  });

  test("maxChars 夹取：0 → 1，超过上限 → 100000", async () => {
    const body = "字".repeat(MAX_MAX_CHARS + 1);
    const { deps } = depsOf(
      () => new Response(body, { headers: { "content-type": "text/plain" } }),
    );
    const fetcher = runnerOf(webFetchTool(deps));

    const tiny = await fetcher.execute({ url: "https://example.com/", maxChars: 0 });
    expect(textOf(tiny).endsWith("\n\n字\n…（已截断，原文 100001 字符）")).toBe(true);

    const capped = await fetcher.execute({
      url: "https://example.com/",
      maxChars: MAX_MAX_CHARS + 1,
    });
    // 入参是 100001，实际按上限 100000 截断。
    expect(textOf(capped)).toContain(
      `\n\n${"字".repeat(MAX_MAX_CHARS)}\n…（已截断，原文 100001 字符）`,
    );
  });

  test("只放 http/https：file 直接报原因，不发请求", async () => {
    const { deps, calls } = depsOf(() => new Response("x"));
    const message = await rejectionOf(() =>
      runnerOf(webFetchTool(deps)).execute({ url: "file:///etc/passwd" }),
    );

    expect(message).toBe("只允许 http/https，拒绝 file:");
    expect(calls).toStrictEqual([]);
  });

  test("成功日志带 { tool, url, status, bytes, contentType, durationMs }，不记正文", async () => {
    const page = "<p>正文</p>";
    const { deps } = depsOf(() => new Response(page, { headers: { "content-type": "text/html" } }));
    let resultText = "";
    const logs = await logsOf(async () => {
      const result = await runnerOf(webFetchTool(deps)).execute({
        url: "https://example.com/",
      });
      resultText = textOf(result);
    });

    const record = logs.find((entry) => entry.level === "info" && entry.tool === "web_fetch");
    expect(record).toBeDefined();
    expect(record?.url).toBe("https://example.com/");
    expect(record?.status).toBe(200);
    expect(record?.bytes).toBe(new TextEncoder().encode(page).length);
    expect(record?.contentType).toBe("text/html");
    expect(typeof record?.durationMs).toBe("number");
    expect(record?.text).toBeUndefined();
    expect(resultText).toContain("最终 URL：https://example.com/");
  });

  test("description 同步：自动跟跳与 5 MiB 读取上限，不再写逐跳复验 / 2 MiB 拒读", () => {
    const tool = webFetchTool(depsOf(() => new Response("x")).deps);

    expect(tool.description).toContain("自动跟跳");
    expect(tool.description).toContain("5 MiB");
    expect(tool.description).not.toContain("每跳复验");
    expect(tool.description).not.toContain("最多 5 跳");
    expect(tool.description).not.toContain("2 MiB");
    expect(tool.description).toContain(describeOutput(tool.structuredOutputSchema as Schema));
    expect(tool.description).toContain("url（string，必选）：最终 URL");
    expect(tool.description).toContain("status（integer，必选）：HTTP 状态码");
    expect(tool.description).toContain("local（boolean，必选）：是否本机 / 内网地址");
  });

  test("structuredOutput：schema 存在，返回值通过校验，字段形状与反例", async () => {
    const page = "<p>正文</p>";
    const { deps } = depsOf(() => new Response(page, { headers: { "content-type": "text/html" } }));
    const tool = webFetchTool(deps);
    expect(tool.structuredOutputSchema).toBeDefined();
    const validator = compile(tool.structuredOutputSchema as object);
    const result = await runnerOf(tool).execute({ url: "https://example.com/" });

    expect(result.structuredOutput).toStrictEqual({
      url: "https://example.com/",
      status: 200,
      contentType: "text/html",
      bytes: new TextEncoder().encode(page).length,
      text: textOf(result),
      local: false,
    });
    expect(validator.check(result.structuredOutput)).toBe(true);
    expect(validator.check({ ...(result.structuredOutput as object), status: "200" })).toBe(false);
    expect(validator.check({ url: "https://example.com/", status: 200 })).toBe(false);
  });

  test("失败日志脱敏：入参的 userinfo 不回显", async () => {
    const { deps } = depsOf(() => new Response("x"));
    let message = "";
    const logs = await logsOf(async () => {
      message = await rejectionOf(() =>
        runnerOf(webFetchTool(deps)).execute({
          url: "https://alice:s3cr3t@example.com/",
        }),
      );
    });

    expect(message).toContain("拒绝带凭据的 URL");
    const record = logs.find((entry) => entry.level === "warn" && entry.tool === "web_fetch");
    expect(record?.url).toBe("https://example.com/");
    expect(JSON.stringify(logs)).not.toContain("s3cr3t");
  });
});
