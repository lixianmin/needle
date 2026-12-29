/**
 * `scripts/eval/retrieval-plan-report.ts` 的用例：引用计数、事件 → 指标、按计划汇总、两张表、题单校验。
 * 全是纯函数，喂合成事件，不起库、不联网。
 */
import { describe, expect, test } from "bun:test";

import type { AgentLoopEvent } from "../../app/chat/agent-loop.ts";
import type { RetrievalTrace } from "../../core/chat/trace.ts";
import type { ChatStep } from "../../core/chat/types.ts";
import {
  citationsOf,
  type EvalQuestion,
  metricsOf,
  parseQuestions,
  summarizeOf,
  summaryTableOf,
  tableOf,
  type TurnMetrics,
} from "./retrieval-plan-report.ts";

const QUESTION: EvalQuestion = {
  id: "Q01",
  bookId: "b-1",
  kind: "fact",
  text: "护栏是什么？",
  expects: ["护栏"],
};

const USAGE = { prompt_tokens: 10, completion_tokens: 4, reasoning_tokens: 0 };

/** 一次检索 trace：`rounds` 条数就是 hop 数。 */
function traceOf(rounds: number, evidence: readonly string[]): RetrievalTrace {
  return {
    scorer: "systemone",
    degraded: false,
    durationMs: 5,
    rounds: Array.from({ length: rounds }, (_, index) => ({
      round: (index === 0 ? 1 : 2) as 1 | 2,
      queryTokens: ["护栏"],
      seeds: [],
      candidates: [],
      evidenceUnitIds: evidence,
      durationMs: 2,
    })),
  };
}

function llmStep(round: number): ChatStep {
  return {
    kind: "llm",
    round,
    model: "fake",
    durationMs: 3,
    usage: USAGE,
    stopReason: "stop",
    toolNames: ["sag_search"],
  };
}

function retrievalStep(round: number, trace: RetrievalTrace): ChatStep {
  return { kind: "retrieval", round, trace };
}

function toolStep(name: string): ChatStep {
  return {
    kind: "tool",
    round: 2,
    name,
    query: "护栏",
    ok: false,
    durationMs: 1,
    evidenceIds: [],
    error: "预算",
  };
}

function stepEvent(step: ChatStep): AgentLoopEvent {
  return { type: "step", step };
}

describe("citationsOf", () => {
  test("数出正文里的全部 id，并分出哪些在证据集里", () => {
    const text = "第一句 [u-1]。第二句 [u-1, u-2] 和 [u-9]。";
    const result = citationsOf(text, new Set(["u-1", "u-2"]));

    expect(result.cited).toStrictEqual(["u-1", "u-2", "u-9"]);
    expect(result.fromEvidence).toStrictEqual(["u-1", "u-2"]);
  });

  test("`[unitId=…]` 前缀跟服务端一样剥掉；重复只算一次", () => {
    const result = citationsOf("[unitId=u-1] 与 [u-1]，[u-1, u-2]", new Set(["u-1"]));

    expect(result.cited).toStrictEqual(["u-1", "u-2"]);
    expect(result.fromEvidence).toStrictEqual(["u-1"]);
  });
});

describe("metricsOf", () => {
  test("两次模型调用 + 两次检索：轮数、证据、引用、句子、token 一起算出来", () => {
    const events: AgentLoopEvent[] = [
      stepEvent(llmStep(1)),
      stepEvent(retrievalStep(1, traceOf(2, ["u-1"]))),
      stepEvent(llmStep(2)),
      stepEvent(toolStep("sag_search")),
      {
        type: "answer",
        text: "[u-1] 护栏是中心概念。[u-9] 编的。",
        usage: USAGE,
        model: "fake",
        evidence: [{ unitId: "u-1", page: 42 }],
      },
    ];

    const metrics = metricsOf("SAG-1", QUESTION, events, 1234);

    expect(metrics).toStrictEqual({
      plan: "SAG-1",
      questionId: "Q01",
      kind: "fact",
      llmCalls: 2,
      // 一次真检索 + 一次被计划闸拦下的调用
      sagCalls: 2,
      hops: 2,
      evidence: 1,
      cited: 2,
      citedFromEvidence: 1,
      sentences: 2,
      totalMs: 1234,
      promptTokens: 20,
      completionTokens: 8,
    });
  });

  test("无 trace 的 sag_search 与 sag_search_by_llm 都计 sagCalls、不计轮数", () => {
    const events: AgentLoopEvent[] = [
      stepEvent(toolStep("sag_search")),
      stepEvent(toolStep("sag_search_by_llm")),
    ];

    const metrics = metricsOf("shallow-2", QUESTION, events, 5);

    expect(metrics.sagCalls).toBe(2);
    expect(metrics.hops).toBe(0);
  });

  test("没有 answer：指标按已发生的步统计，error 照实写", () => {
    const events: AgentLoopEvent[] = [
      stepEvent(llmStep(1)),
      { type: "error", message: "检索不可用：超时", stage: "retrieval" },
    ];

    const metrics = metricsOf("shallow-2", QUESTION, events, 10);

    expect(metrics.error).toBe("检索不可用：超时");
    expect(metrics.llmCalls).toBe(1);
    expect(metrics.evidence).toBe(0);
    expect(metrics.sentences).toBe(0);
  });
});

/** 一行合成指标：只填汇总要用的字段。 */
function rowOf(plan: "SAG-1" | "shallow-2", llmCalls: number, totalMs: number): TurnMetrics {
  return {
    plan,
    questionId: `Q-${String(llmCalls)}`,
    kind: "fact",
    llmCalls,
    sagCalls: 1,
    hops: 1,
    evidence: 2,
    cited: 1,
    citedFromEvidence: 1,
    sentences: 2,
    totalMs,
    promptTokens: 10,
    completionTokens: 4,
  };
}

describe("summarizeOf", () => {
  test("按计划各一行：均值与分位用同一份分布函数", () => {
    const summaries = summarizeOf([
      rowOf("SAG-1", 2, 100),
      rowOf("SAG-1", 4, 300),
      rowOf("shallow-2", 6, 500),
    ]);

    expect(summaries.map((row) => row.plan)).toStrictEqual(["SAG-1", "shallow-2"]);
    expect(summaries[0]?.count).toBe(2);
    expect(summaries[0]?.fields.llmCalls.mean).toBe(3);
    expect(summaries[0]?.fields.totalMs.p90).toBe(300);
    expect(summaries[1]?.fields.llmCalls.mean).toBe(6);
    // 没有数据的那一侧：count = 0，分布全 0（不是 NaN）
    expect(summarizeOf([rowOf("SAG-1", 2, 100)])[1]?.count).toBe(0);
    expect(summarizeOf([rowOf("SAG-1", 2, 100)])[1]?.fields.llmCalls.mean).toBe(0);
  });

  test("失败题数单独数：失败的指标仍然进分布", () => {
    const failed: TurnMetrics = { ...rowOf("SAG-1", 1, 5), error: "模型报错" };
    const summary = summarizeOf([failed, rowOf("SAG-1", 3, 5)])[0];

    expect(summary?.errorCount).toBe(1);
    expect(summary?.count).toBe(2);
  });
});

describe("表格", () => {
  test("每题一行：表头列名固定，失败的题 err 列写原因", () => {
    const rows: TurnMetrics[] = [
      rowOf("SAG-1", 2, 100),
      { ...rowOf("shallow-2", 3, 200), error: "模型报错" },
    ];
    const text = tableOf(rows);
    const lines = text.split("\n");

    expect(lines[0]).toContain("plan");
    expect(lines[0]).toContain("citedFromEvidence");
    expect(lines[2]).toContain("模型报错");
    expect(lines[1]?.endsWith("-")).toBe(true);
  });

  test("汇总表：指标一行一个，两个计划并排，末尾写失败题数", () => {
    const text = summaryTableOf(summarizeOf([rowOf("SAG-1", 2, 100), rowOf("shallow-2", 3, 200)]));
    const lines = text.split("\n");

    expect(lines[0]).toContain("SAG-1 n=1");
    expect(lines[0]).toContain("shallow-2 n=1");
    expect(lines.some((line) => line.startsWith("llmCalls"))).toBe(true);
    expect(text).toContain("SAG-1 失败 0 题");
  });
});

describe("parseQuestions", () => {
  test("合法题单原样读出", () => {
    const text = JSON.stringify([
      { id: "Q1", bookId: "b", kind: "fact", text: "问", expects: ["要点"] },
    ]);

    expect(parseQuestions(text)).toStrictEqual([
      { id: "Q1", bookId: "b", kind: "fact", text: "问", expects: ["要点"] },
    ]);
  });

  test("空数组 / 缺字段 / 类型不认识都当场报错", () => {
    expect(() => parseQuestions("[]")).toThrow("非空");
    expect(() => parseQuestions(JSON.stringify([{ id: "Q1" }]))).toThrow("第 1 题");
    expect(() =>
      parseQuestions(
        JSON.stringify([{ id: "Q1", bookId: "b", kind: "其它", text: "问", expects: [] }]),
      ),
    ).toThrow("第 1 题");
  });
});
