import { describe, expect, test } from "bun:test";

import { RewriteLlm, type RewriteLlmRequest } from "../src/agent-tools/sag/rewrite.js";
import {
  parseRewriteQuery,
  REWRITE_EVIDENCE_LIMIT,
  REWRITE_EVIDENCE_TEXT_CHARS,
  REWRITE_MAX_QUERY_CHARS,
  REWRITE_MAX_TOKENS,
  REWRITE_PROMPT_VERSION,
  REWRITE_SYSTEM_PROMPT,
  rewriteQueryFromLlm,
  rewriteUserMessageOf,
  weightedTokenCount,
} from "../src/agent-tools/sag/rewrite.js";
import type { Candidate } from "../src/agent-tools/sag/types.js";

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    id: "chunk-1",
    documentId: "u-1",
    parentUnitId: "u-1",
    title: "上下文工程",
    heading: "护栏",
    content: "上下文层护栏是这一节的中心概念。",
    position: "42",
    bm25: -3.2,
    score: 0.87,
    order: 0,
    hash: "h",
    ...overrides,
  };
}

function llmOf(
  result: unknown,
  opts: { throw?: Error } = {},
): {
  readonly llm: RewriteLlm;
  readonly requests: RewriteLlmRequest[];
} {
  const requests: RewriteLlmRequest[] = [];
  return {
    requests,
    llm: new RewriteLlm({
      model: "deepseek-flash",
      complete(request) {
        requests.push(request);
        if (opts.throw !== undefined) {
          return Promise.reject(opts.throw);
        }

        return Promise.resolve(result as Awaited<ReturnType<RewriteLlm["complete"]>>);
      },
    }),
  };
}

const USAGE = { prompt_tokens: 120, completion_tokens: 18, reasoning_tokens: 0 };

describe("改写提示词与证据消息", () => {
  test("固定系统提示词：版本与关键口径不变", () => {
    expect(REWRITE_PROMPT_VERSION).toBe("shallow2-rewrite-v1");
    expect(REWRITE_SYSTEM_PROMPT).toContain("你是检索查询改写器");
    expect(REWRITE_SYSTEM_PROMPT).toContain('输出 {"query": ""}');
    expect(REWRITE_SYSTEM_PROMPT).toContain("指代消解");
    expect(REWRITE_SYSTEM_PROMPT).toContain("桥接实体或关键术语");
    expect(REWRITE_SYSTEM_PROMPT).toContain("不超过 200 个字符");
    expect(REWRITE_SYSTEM_PROMPT).toContain("只输出一个 JSON 对象");
  });

  test("用户消息带原问题与 top-10 证据，正文截断 512 字", () => {
    const evidence = Array.from({ length: REWRITE_EVIDENCE_LIMIT + 2 }, (_, index) =>
      candidate({
        id: `e-${String(index)}`,
        title: `标题${String(index)}`,
        heading: `小节${String(index)}`,
        score: 0.9 - index * 0.01,
        content: `${String(index)}:` + "字".repeat(REWRITE_EVIDENCE_TEXT_CHARS + 10),
      }),
    );

    const message = rewriteUserMessageOf("原始问题", evidence);

    expect(message).toContain("原始问题：\n原始问题");
    expect(message).toContain("第一轮证据（按 judge 分数从高到低）：");
    expect(message).toContain("[1] score=0.900 title=标题0 heading=小节0");
    expect(message).toContain(`[${String(REWRITE_EVIDENCE_LIMIT)}] `);
    expect(message).not.toContain(`[${String(REWRITE_EVIDENCE_LIMIT + 1)}] `);
    const body = message.split("\n").find((line) => line.startsWith("text: 0:"));
    expect(body === undefined ? 0 : Array.from(body.replace("text: ", "")).length).toBe(
      REWRITE_EVIDENCE_TEXT_CHARS,
    );
    expect(rewriteUserMessageOf("q", [])).toContain("第一轮没有召回证据");
  });
});

describe("weightedTokenCount", () => {
  test("ASCII 按 1/4 记、非 ASCII 按 1 记，向上取整", () => {
    expect(weightedTokenCount("abcd")).toBe(1);
    expect(weightedTokenCount("abcde")).toBe(2);
    expect(weightedTokenCount("中文")).toBe(2);
    expect(weightedTokenCount("a中")).toBe(2);
  });
});

describe("parseRewriteQuery", () => {
  test("合法：取 query，合并空白、去首尾空白、去整体引号", () => {
    expect(parseRewriteQuery({ query: "  Bridge   entity \n test " })).toBe("Bridge entity test");
    expect(parseRewriteQuery({ query: '"桥接实体"' })).toBe("桥接实体");
    expect(parseRewriteQuery({ query: "“跨语言 query”" })).toBe("跨语言 query");
    expect(parseRewriteQuery({ query: "x".repeat(REWRITE_MAX_QUERY_CHARS) })).toBe(
      "x".repeat(REWRITE_MAX_QUERY_CHARS),
    );
  });

  test("空串 / 非法形状 / 超 200 字都返回 null", () => {
    for (const bad of [
      { query: "" },
      { query: "   " },
      { query: 42 },
      {},
      [],
      null,
      "text",
      { query: "x".repeat(REWRITE_MAX_QUERY_CHARS + 1) },
    ]) {
      expect(parseRewriteQuery(bad)).toBeNull();
    }
  });
});

describe("rewriteQueryFromLlm", () => {
  test("成功：带 temperature 0 / 关闭思考 / max_tokens / JSON 参数，解析并记 usage", async () => {
    const { llm, requests } = llmOf({
      json: { query: "  Bridge   entity " },
      usage: USAGE,
      model: "deepseek-flash",
    });

    const outcome = await rewriteQueryFromLlm(llm, "原始问题", [candidate()], {
      requestId: "c-rw-1",
    });

    expect(outcome).toStrictEqual({
      query: "Bridge entity",
      fallback: false,
      calls: 1,
      inputTokens: 120,
      outputTokens: 18,
      durationMs: outcome.durationMs,
    });
    expect(outcome.durationMs).toBeGreaterThanOrEqual(0);
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request).toMatchObject({
      maxTokens: REWRITE_MAX_TOKENS,
      temperature: 0,
      thinking: "disabled",
      json: true,
      requestId: "c-rw-1",
    });
    expect(request?.messages[0]).toStrictEqual({
      role: "system",
      content: REWRITE_SYSTEM_PROMPT,
    });
    expect(String(request?.messages[1]?.content)).toContain("原始问题");
  });

  test("空 / 非法 / 超长输出：回退原问题，仍记调用与 usage", async () => {
    for (const bad of [
      { query: "" },
      { query: "x".repeat(REWRITE_MAX_QUERY_CHARS + 1) },
      { query: 1 },
      null,
      [],
    ]) {
      const { llm } = llmOf({ json: bad, usage: USAGE, model: "deepseek-flash" });
      const outcome = await rewriteQueryFromLlm(llm, "原始问题", [candidate()]);

      expect(outcome.query).toBe("原始问题");
      expect(outcome.fallback).toBe(true);
      expect(outcome.calls).toBe(1);
      expect(outcome.inputTokens).toBe(120);
      expect(outcome.outputTokens).toBe(18);
      expect(outcome.error).toBe("改写输出为空或非法");
    }
  });

  test("端点没回 usage：按加权字符估算 token", async () => {
    const { llm } = llmOf({
      json: { query: "rewritten" },
      usage: { prompt_tokens: 0, completion_tokens: 0, reasoning_tokens: 0 },
      model: "deepseek-flash",
    });

    const outcome = await rewriteQueryFromLlm(llm, "原始问题", [candidate()]);

    expect(outcome.fallback).toBe(false);
    expect(outcome.inputTokens).toBeGreaterThan(0);
    expect(outcome.outputTokens).toBeGreaterThan(0);
  });

  test("调用抛错：回退原问题，outputTokens=0，记错误", async () => {
    const { llm } = llmOf(null, { throw: new Error("网络错误") });

    const outcome = await rewriteQueryFromLlm(llm, "原始问题", [candidate()]);

    expect(outcome.query).toBe("原始问题");
    expect(outcome.fallback).toBe(true);
    expect(outcome.calls).toBe(1);
    expect(outcome.outputTokens).toBe(0);
    expect(outcome.inputTokens).toBeGreaterThan(0);
    expect(outcome.error).toBe("网络错误");
  });

  test("超时：回退原问题，不阻塞", async () => {
    const llm = new RewriteLlm({
      complete: () => new Promise(() => undefined),
    });

    const outcome = await rewriteQueryFromLlm(llm, "原始问题", [candidate()], { timeoutMs: 5 });

    expect(outcome.query).toBe("原始问题");
    expect(outcome.fallback).toBe(true);
    expect(outcome.calls).toBe(1);
    expect(outcome.error).toContain("改写超时");
  });

  test("缺 key（llm=null）：直接回退，不发调用", async () => {
    const outcome = await rewriteQueryFromLlm(null, "原始问题", [candidate()]);

    expect(outcome).toMatchObject({
      query: "原始问题",
      fallback: true,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(outcome.error).toBe("没有配置改写 LLM");
  });
});
