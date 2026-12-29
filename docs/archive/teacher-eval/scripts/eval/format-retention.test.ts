/**
 * 新指标与记忆代理单测（spec 12-18T11-50 任务 1.2 / 1.3 / 1.4）：
 * knowledgePerSec / knowledgePerKTok / 首屏、expectsHitRate 归一化子串、两段即时回忆解析与失败路径。
 */
import { describe, expect, test } from "bun:test";

import type { LlmClient, LlmRequest, LlmResult } from "../../core/llm/client.ts";
import type { ClaimCheck } from "./format-blind.ts";
import {
  densityMetricsOf,
  expectsHitRateOf,
  firstScreenMsOf,
  immediateRecallOf,
  keyPointsMessagesOf,
  normalizeExpectText,
  parseKeyPoints,
  parseRecallHits,
  recallMessagesOf,
  supportedClaimsOf,
} from "./format-retention.ts";

const CLAIMS: readonly ClaimCheck[] = [
  { text: "甲", verdict: "supported" },
  { text: "乙", verdict: "supported" },
  { text: "丙", verdict: "unsupported" },
  { text: "丁", verdict: "contradicted" },
];

function fakeComplete(
  responses: readonly (LlmResult | Error)[],
  seen: LlmRequest[] = [],
): LlmClient {
  let index = 0;
  return {
    complete(request: LlmRequest): Promise<LlmResult> {
      seen.push(request);
      const response = responses[Math.min(index, responses.length - 1)];
      index += 1;
      if (response instanceof Error) {
        return Promise.reject(response);
      }

      return Promise.resolve(response as LlmResult);
    },
  };
}

function resultOf(json: unknown, prompt = 10, completion = 4): LlmResult {
  return {
    json,
    usage: { prompt_tokens: prompt, completion_tokens: completion, reasoning_tokens: 0 },
    model: "fake",
  };
}

describe("密度指标", () => {
  test("supportedClaims 只数 supported；密度按秒与千 token 算；首屏 = 首包 + renderMs", () => {
    const density = densityMetricsOf({
      claims: CLAIMS,
      totalMs: 2000,
      promptTokens: 100,
      completionTokens: 100,
      firstByteMs: 50,
      renderMs: 2,
    });

    expect(supportedClaimsOf(CLAIMS)).toBe(2);
    expect(density).toStrictEqual({
      supportedClaims: 2,
      knowledgePerSec: 1,
      knowledgePerKTok: 10,
      firstScreenMs: 52,
    });
  });

  test("零分母记 null 不出现 Infinity；首包或渲染缺失时首屏 null", () => {
    const zeroMs = densityMetricsOf({
      claims: CLAIMS,
      totalMs: 0,
      promptTokens: 0,
      completionTokens: 0,
      firstByteMs: null,
      renderMs: 5,
    });

    expect(zeroMs.knowledgePerSec).toBeNull();
    expect(zeroMs.knowledgePerKTok).toBeNull();
    expect(zeroMs.firstScreenMs).toBeNull();
    expect(firstScreenMsOf(null, 5)).toBeNull();
    expect(firstScreenMsOf(10, null)).toBeNull();
    expect(firstScreenMsOf(10, 0)).toBe(10);
    const noClaims = densityMetricsOf({
      claims: [],
      totalMs: 1000,
      promptTokens: 100,
      completionTokens: 0,
      firstByteMs: 1,
      renderMs: 1,
    });
    expect(noClaims.supportedClaims).toBe(0);
    expect(noClaims.knowledgePerSec).toBe(0);
  });
});

describe("expectsHitRate", () => {
  test("归一化空白 / 大小写后按子串命中；部分命中给比例", () => {
    expect(normalizeExpectText("  Harness   工程 ")).toBe("harness 工程");
    expect(
      expectsHitRateOf("Agent 的核心循环：思考、行动与观察。", ["思考", "行动", "观察", "反思"]),
    ).toBe(0.75);
    expect(expectsHitRateOf("这是 Harness 工程 的要点", ["harness", "提示 工程"])).toBe(0.5);
    expect(expectsHitRateOf("上下文 决定 能力上限", ["上下文", "能力上限"])).toBe(1);
  });

  test("空 expects 回 null；空要点不命中", () => {
    expect(expectsHitRateOf("任何内容", [])).toBeNull();
    expect(expectsHitRateOf("任何内容", ["", "  "])).toBe(0);
    expect(expectsHitRateOf("", ["要点"])).toBe(0);
  });
});

describe("immediateRecall 两段调用", () => {
  test("prompt：第一段只读渲染可见文本与结构摘要；第二段只看问题与关键点", () => {
    const keyMessages = keyPointsMessagesOf({
      question: "问题？",
      visibleText: "渲染后的可见文本",
      structureSummary: "标题 1 · 可见字数 8",
    });
    const keyUser = keyMessages[1]?.content as string;
    expect(keyUser).toContain("【渲染后可见文本】\n渲染后的可见文本");
    expect(keyUser).toContain("【渲染结构摘要】\n标题 1 · 可见字数 8");
    expect(keyUser).not.toContain("current");
    expect(keyUser).not.toContain("html");

    const recallMessages = recallMessagesOf({
      question: "问题？",
      keyPoints: ["要点一", "要点二"],
      expects: ["期望甲", "期望乙"],
    });
    const recallUser = recallMessages[1]?.content as string;
    expect(recallUser).toBe(
      [
        "问题：问题？",
        "",
        "【读者复述的关键点】",
        "- 要点一\n- 要点二",
        "",
        "【期望要点】",
        "1. 期望甲\n2. 期望乙",
        "",
        "按 system 里的规则判断命中编号，只输出 JSON。",
      ].join("\n"),
    );
    const emptyRecall = recallMessagesOf({ question: "问", keyPoints: [], expects: ["甲"] });
    expect(emptyRecall[1]?.content).toContain("【读者复述的关键点】\n（无）");
  });

  test("解析关键点最多 6 条；解析命中编号去重映射回期望", () => {
    expect(parseKeyPoints({ keyPoints: [" 甲 ", "乙"] })).toStrictEqual(["甲", "乙"]);
    expect(parseKeyPoints({ keyPoints: ["1", "2", "3", "4", "5", "6", "7"] })).toStrictEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
    ]);
    expect(() => parseKeyPoints(null)).toThrow(/JSON 对象/);
    expect(() => parseKeyPoints({})).toThrow(/keyPoints/);
    expect(() => parseKeyPoints({ keyPoints: [" "] })).toThrow(/缺失/);
    expect(parseRecallHits({ hitIndices: [2, 1, 2] }, ["甲", "乙", "丙"])).toStrictEqual([
      "甲",
      "乙",
    ]);
    expect(parseRecallHits({ hitIndices: [] }, ["甲"])).toStrictEqual([]);
    expect(() => parseRecallHits(null, ["甲"])).toThrow(/JSON 对象/);
    expect(() => parseRecallHits({}, ["甲"])).toThrow(/hitIndices/);
    expect(() => parseRecallHits({ hitIndices: [0] }, ["甲"])).toThrow(/越界/);
    expect(() => parseRecallHits({ hitIndices: [2] }, ["甲"])).toThrow(/越界/);
    expect(() => parseRecallHits({ hitIndices: [1.5] }, ["甲"])).toThrow(/越界/);
  });

  test("成功：两段请求都带用量，命中率 = 命中数 / 期望数", async () => {
    const seen: LlmRequest[] = [];
    const llm = fakeComplete(
      [resultOf({ keyPoints: ["思考", "行动"] }, 6, 2), resultOf({ hitIndices: [1, 3] }, 5, 1)],
      seen,
    );
    const outcome = await immediateRecallOf(llm, {
      questionId: "Q01",
      format: "html",
      round: 2,
      question: "核心循环？",
      visibleText: "原文秘密内容：思考、行动、观察。",
      structureSummary: "标题 0 · 可见字数 16",
      expects: ["思考", "行动", "观察"],
    });

    expect(seen).toHaveLength(2);
    expect(seen.map((request) => request.requestId)).toStrictEqual([
      "format-recall-Q01-html-2-keypoints",
      "format-recall-Q01-html-2-hits",
    ]);
    expect(seen[0]?.json).toBe(true);
    expect(seen[1]?.json).toBe(true);
    const firstUser = seen[0]?.messages[1]?.content as string;
    const secondUser = seen[1]?.messages[1]?.content as string;
    expect(firstUser).toContain("原文秘密内容");
    expect(secondUser).not.toContain("原文秘密内容");
    expect(secondUser).toContain("- 思考\n- 行动");
    expect(outcome).toStrictEqual({
      keyPoints: ["思考", "行动"],
      hits: ["思考", "观察"],
      total: 3,
      immediateRecall: 2 / 3,
      promptTokens: 11,
      completionTokens: 3,
    });
  });

  test("第一段失败 / 第二段失败都折成 immediateRecall null 并保留错误与用量", async () => {
    const firstFailed = await immediateRecallOf(fakeComplete([new Error("断网")]), {
      questionId: "Q01",
      format: "current",
      round: 1,
      question: "问？",
      visibleText: "答。",
      structureSummary: "标题 0",
      expects: ["甲"],
    });
    expect(firstFailed.immediateRecall).toBeNull();
    expect(firstFailed.error).toContain("断网");
    expect(firstFailed.keyPoints).toStrictEqual([]);
    expect(firstFailed.total).toBe(1);

    const secondFailed = await immediateRecallOf(
      fakeComplete([resultOf({ keyPoints: ["甲"] }, 4, 2), resultOf({ hitIndices: ["x"] }, 3, 1)]),
      {
        questionId: "Q01",
        format: "current",
        round: 1,
        question: "问？",
        visibleText: "答。",
        structureSummary: "标题 0",
        expects: ["甲"],
      },
    );
    expect(secondFailed.immediateRecall).toBeNull();
    expect(secondFailed.keyPoints).toStrictEqual(["甲"]);
    expect(secondFailed.error).toContain("hitIndices");
    expect(secondFailed.promptTokens).toBe(7);
    expect(secondFailed.completionTokens).toBe(3);
  });

  test("expects 为空时只做第一段，命中率记 null", async () => {
    const seen: LlmRequest[] = [];
    const outcome = await immediateRecallOf(
      fakeComplete([resultOf({ keyPoints: ["要点"] }, 4, 2)], seen),
      {
        questionId: "Q01",
        format: "current",
        round: 1,
        question: "问？",
        visibleText: "答。",
        structureSummary: "标题 0",
        expects: [],
      },
    );

    expect(seen).toHaveLength(1);
    expect(outcome).toStrictEqual({
      keyPoints: ["要点"],
      hits: [],
      total: 0,
      immediateRecall: null,
      promptTokens: 4,
      completionTokens: 2,
    });
  });
});
