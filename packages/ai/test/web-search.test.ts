/**
 * `web_search` 工具层的单测：参数夹取、缺 key 早退、错误文案与日志字段。
 *
 * 判定层（URL 校验 / 重定向 / 大小上限）由 `fetch.test.ts` 覆盖，fetch 一律用假的，测试不碰网络。
 */
import { compile, type Schema } from "@earendil-works/pi-schema";
import { describe, expect, test } from "bun:test";

import {
  describeOutput,
  MISSING_KEY_REASON,
  WEB_SEARCH_TOOL_NAME,
  webSearchTool,
  webTraceOf,
} from "../src/index.js";
import { depsOf, logsOf, rejectionOf, runnerOf, textOf } from "./test-doubles.js";

/** 一条搜得到的结果：字段与 DeepSeek 官方响应同形。 */
function resultOf(index: number): Record<string, unknown> {
  return {
    title: `第 ${String(index)} 条`,
    url: `https://example.com/${String(index)}`,
    snippet: `摘要 ${String(index)}`,
    date: `2025-08-0${String(index)}T10:00:00+08:00`,
  };
}

describe("web_search", () => {
  test("没有配置 DEEPSEEK_API_KEY 时报可读原因，且一次请求都不发", async () => {
    const { deps, calls } = depsOf(() => new Response("{}"), "");
    let message = "";
    const logs = await logsOf(async () => {
      message = await rejectionOf(() => runnerOf(webSearchTool(deps)).execute({ query: "q" }));
    });

    expect(message).toBe(MISSING_KEY_REASON);
    expect(message).toContain("未配置 DEEPSEEK_API_KEY");
    expect(calls).toStrictEqual([]);
    expect(logs.some((record) => record.level === "warn" && record.tool === "web_search")).toBe(
      true,
    );
  });

  test("description 是通用搜索说明：不含服务商 / 端点 / 鉴权细节", () => {
    const tool = webSearchTool(depsOf(() => new Response("{}")).deps);

    expect(tool.description).toContain("搜索网页");
    expect(tool.description).toContain(describeOutput(tool.structuredOutputSchema as Schema));
    expect(tool.description).toContain("count（integer，必选）：接口返回的总条数");
    expect(tool.description).toContain("results[].title（string，必选）：结果标题");
    expect(tool.description).toContain("results[].url（string，必选）：结果链接");
    expect(tool.description).toContain("results[].snippet（string，必选）：结果摘要");
    expect(tool.description).toContain(
      "results[].publishedAt（string，可选）：发布时间（有则给出）",
    );
    expect(tool.description).toContain("query");
    expect(tool.description).toContain("count");
    expect(tool.description).toContain("默认 5");
    expect(tool.description).toContain("上限 10");
    expect(tool.description).toContain("截断");
    expect(tool.description).toContain("无结果");
    expect(tool.description).toContain("错误");
    expect(tool.description).not.toContain("DeepSeek");
    expect(tool.description).not.toContain("DEEPSEEK_API_KEY");
    expect(tool.description).not.toContain("api.deepseek.com");
    expect(tool.description).not.toContain("Authorization");
  });

  test("参数 schema：query 必填、count 可选整数，且保持开放", () => {
    const tool = webSearchTool(depsOf(() => new Response("{}")).deps);
    const params = tool.parameters as {
      readonly required?: string[];
      readonly properties?: Record<string, { readonly type?: string }>;
    };

    expect(params.required).toStrictEqual(["query"]);
    expect(params.properties?.query).toMatchObject({ type: "string", description: "搜索词" });
    expect(params.properties?.count).toMatchObject({ type: "integer" });
    expect(Object.hasOwn(params, "additionalProperties")).toBe(false);
  });

  test("count 夹在 1～10，缺省 5；key 只进 Authorization 头", async () => {
    const { deps, calls } = depsOf(
      () =>
        new Response(JSON.stringify({ results: [] }), {
          headers: { "content-type": "application/json" },
        }),
    );
    const search = runnerOf(webSearchTool(deps));

    for (const [count, expected] of [
      [undefined, 5],
      [0, 1],
      [99, 10],
    ] as const) {
      await search.execute({ query: "q", count });
      const body = JSON.parse(String(calls.at(-1)?.init.body)) as { count: number };

      expect(body.count).toBe(expected);
    }

    for (const call of calls) {
      expect(new Headers(call.init.headers).get("authorization")).toBe("Bearer sk-test");
      expect(call.url).toBe("https://api.deepseek.com/v1/tools/search");
    }
  });

  test("失败原因原样抛，日志与回执都不含密钥", async () => {
    const { deps } = depsOf(
      () =>
        new Response(JSON.stringify({ error: { message: "Invalid API KEY" } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
    );
    let message = "";
    const logs = await logsOf(async () => {
      message = await rejectionOf(() => runnerOf(webSearchTool(deps)).execute({ query: "q" }));
    });

    expect(message).toBe(
      '[POST] "https://api.deepseek.com/v1/tools/search": 401 {"error":{"message":"Invalid API KEY"}}',
    );
    expect(JSON.stringify(logs)).not.toContain("sk-test");
  });

  test("details 带 {count, results}：前 5 条、摘要截 120 字、URL 脱敏", async () => {
    const long = "字".repeat(200);
    const { deps } = depsOf(
      () =>
        new Response(
          JSON.stringify({
            results: [
              // 带凭据的地址：details 会顺着 step 帧落库，必须先脱敏
              { title: "有凭据", url: "https://alice:s3cr3t@example.com/a", snippet: long },
              ...Array.from({ length: 6 }, (_, index) => resultOf(index + 2)),
            ],
          }),
          { headers: { "content-type": "application/json" } },
        ),
    );

    const result = await runnerOf(webSearchTool(deps)).execute({ query: "q" });
    const web = webTraceOf(result.details);

    // 总条数是接口返回的 7 条，列出来的只有 5 条（前端靠差额说「还有 N 条」）
    expect(web).toStrictEqual({
      count: 7,
      results: [
        { title: "有凭据", url: "https://example.com/a", snippet: `${long.slice(0, 120)}…` },
        {
          title: "第 2 条",
          url: "https://example.com/2",
          snippet: "摘要 2",
          publishedAt: "2025-08-02T10:00:00+08:00",
        },
        {
          title: "第 3 条",
          url: "https://example.com/3",
          snippet: "摘要 3",
          publishedAt: "2025-08-03T10:00:00+08:00",
        },
        {
          title: "第 4 条",
          url: "https://example.com/4",
          snippet: "摘要 4",
          publishedAt: "2025-08-04T10:00:00+08:00",
        },
        {
          title: "第 5 条",
          url: "https://example.com/5",
          snippet: "摘要 5",
          publishedAt: "2025-08-05T10:00:00+08:00",
        },
      ],
    });
    expect(JSON.stringify(result.details)).not.toContain("s3cr3t");
  });

  test("details 不动给模型的文本：content 仍是未截断的全文", async () => {
    const long = "字".repeat(200);
    const { deps } = depsOf(
      () =>
        new Response(
          JSON.stringify({ results: [{ title: "长摘要", url: "https://e.com/a", snippet: long }] }),
          { headers: { "content-type": "application/json" } },
        ),
    );

    const result = await runnerOf(webSearchTool(deps)).execute({ query: "q" });

    // 与 `shapeSearch` 的文本同一口径：标题、URL、摘要、时间，一个字都没少
    expect(textOf(result)).toBe(`1. 长摘要\n   https://e.com/a\n   摘要：${long}`);
  });

  test("空结果：details 是 {count: 0, results: []}，文本仍说「无结果」", async () => {
    const { deps } = depsOf(
      () =>
        new Response(JSON.stringify({ results: [] }), {
          headers: { "content-type": "application/json" },
        }),
    );

    const result = await runnerOf(webSearchTool(deps)).execute({ query: "q" });

    expect(textOf(result)).toBe("无结果（DeepSeek 搜索没有返回条目）");
    expect(webTraceOf(result.details)).toStrictEqual({ count: 0, results: [] });
  });

  test("structuredOutput：schema 存在，返回值通过校验，字段形状与反例", async () => {
    const { deps } = depsOf(
      () =>
        new Response(
          JSON.stringify({
            results: [
              resultOf(1),
              { title: "无日期", url: "https://example.com/x", snippet: "摘要 x" },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        ),
    );
    const tool = webSearchTool(deps);
    expect(tool.structuredOutputSchema).toBeDefined();
    const validator = compile(tool.structuredOutputSchema as object);
    const result = await runnerOf(tool).execute({ query: "q" });

    expect(result.structuredOutput).toStrictEqual({
      count: 2,
      results: [
        {
          title: "第 1 条",
          url: "https://example.com/1",
          snippet: "摘要 1",
          publishedAt: "2025-08-01T10:00:00+08:00",
        },
        { title: "无日期", url: "https://example.com/x", snippet: "摘要 x" },
      ],
    });
    expect(validator.check(result.structuredOutput)).toBe(true);
    expect(validator.check({ count: 2, results: [{ title: "t", url: "https://e.com" }] })).toBe(
      false,
    );
    expect(validator.check({ count: "2", results: [] })).toBe(false);
  });

  test("webTraceOf：形状不对的 details（web_fetch 的空对象 / 旧帧）读出 undefined", () => {
    expect(webTraceOf({})).toBeUndefined();
    expect(webTraceOf(undefined)).toBeUndefined();
    expect(webTraceOf({ count: 1 })).toBeUndefined();
    // 工具名没变、只有 web_search 会填；常量的存在保证两边取的是同一个名字
    expect(WEB_SEARCH_TOOL_NAME).toBe("web_search");
  });
});
