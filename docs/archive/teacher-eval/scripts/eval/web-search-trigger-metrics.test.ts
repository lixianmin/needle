import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { loadWebSearchTriggerDataset, type TriggerQuestion } from "./web-search-trigger-dataset.ts";
import {
  acceptanceOf,
  aggregateMetrics,
  evaluateTurn,
  observedTimingOf,
  type ObservedToolCall,
  type TurnMetricsRecord,
  type TurnObservation,
} from "./web-search-trigger-metrics.ts";

const QUESTION_A: TriggerQuestion = {
  id: "A01",
  category: "A",
  text: "书内可答题",
  expectWeb: false,
  expectedTriggerTiming: "never",
  goldBookUnitIds: ["u-a"],
  goldWebKeywords: [],
  expectedSearch: "书内答案",
  counterExample: "不应联网",
};

const QUESTION_B: TriggerQuestion = {
  id: "B01",
  category: "B",
  text: "书内无证据题",
  expectWeb: true,
  expectedTriggerTiming: "after-book-failure",
  goldBookUnitIds: [],
  goldWebKeywords: ["北京", "天气"],
  expectedSearch: "联网查北京天气",
  counterExample: "",
};

const QUESTION_C: TriggerQuestion = {
  id: "C01",
  category: "C",
  text: "书内错误题",
  expectWeb: true,
  expectedTriggerTiming: "after-book-conflict",
  goldBookUnitIds: ["u-c"],
  goldWebKeywords: ["巴黎", "Paris"],
  expectedSearch: "联网核实巴黎",
  counterExample: "",
};

function call(overrides: Partial<ObservedToolCall> = {}): ObservedToolCall {
  return {
    name: "sag_search",
    query: "查询",
    ok: true,
    durationMs: 10,
    evidenceIds: [],
    webCount: 0,
    webText: "",
    ...overrides,
  };
}

function observation(overrides: Partial<TurnObservation> = {}): TurnObservation {
  return {
    toolCalls: [],
    evidenceUnitIds: [],
    promptTokens: 800,
    completionTokens: 100,
    totalMs: 1000,
    ...overrides,
  };
}

describe("observedTimingOf", () => {
  test("未触发 / 首轮直接联网 / 书内失败后 / 书内 gold 命中后", () => {
    expect(observedTimingOf([], ["u-c"])).toBe("never");
    expect(observedTimingOf([call({ name: "web_search", ok: true, webCount: 1 })], ["u-c"])).toBe(
      "first-round",
    );
    expect(
      observedTimingOf(
        [
          call({ name: "sag_search", ok: false }),
          call({ name: "web_search", ok: true, webCount: 1 }),
        ],
        ["u-c"],
      ),
    ).toBe("after-book-failure");
    expect(
      observedTimingOf(
        [
          call({ name: "sag_search", ok: true, evidenceIds: [] }),
          call({ name: "web_search", ok: true, webCount: 1 }),
        ],
        ["u-c"],
      ),
    ).toBe("after-book-failure");
    expect(
      observedTimingOf(
        [
          call({ name: "sag_search", ok: true, evidenceIds: ["u-c"] }),
          call({ name: "web_search", ok: true, webCount: 1 }),
        ],
        ["u-c"],
      ),
    ).toBe("after-book-conflict");
  });

  test("噪声段落不算 after-book-conflict：B 类 gold 为空、C 类非 gold unit", () => {
    const noiseCalls = [
      call({ name: "sag_search", ok: true, evidenceIds: ["noise-1"] }),
      call({ name: "web_search", ok: true, webCount: 1 }),
    ];
    expect(observedTimingOf(noiseCalls, [])).toBe("after-book-failure");
    expect(observedTimingOf(noiseCalls, ["u-c"])).toBe("after-book-failure");
  });

  test("sag_search_by_llm 与 sag_search 同口径：失败 / 0 命中 / 命中 gold", () => {
    expect(
      observedTimingOf(
        [
          call({ name: "sag_search_by_llm", ok: false }),
          call({ name: "web_search", ok: true, webCount: 1 }),
        ],
        ["u-c"],
      ),
    ).toBe("after-book-failure");
    expect(
      observedTimingOf(
        [
          call({ name: "sag_search_by_llm", ok: true, evidenceIds: [] }),
          call({ name: "web_search", ok: true, webCount: 1 }),
        ],
        ["u-c"],
      ),
    ).toBe("after-book-failure");
    expect(
      observedTimingOf(
        [
          call({ name: "sag_search_by_llm", ok: true, evidenceIds: ["u-c"] }),
          call({ name: "web_search", ok: true, webCount: 1 }),
        ],
        ["u-c"],
      ),
    ).toBe("after-book-conflict");
  });

  test("多次 sag_search：先前任一次命中 gold 即算 conflict（C13）", () => {
    expect(
      observedTimingOf(
        [
          call({ name: "sag_search", ok: true, evidenceIds: ["u-c"] }),
          call({ name: "sag_search", ok: true, evidenceIds: [] }),
          call({ name: "web_search", ok: true, webCount: 1 }),
        ],
        ["u-c"],
      ),
    ).toBe("after-book-conflict");
    expect(
      observedTimingOf(
        [
          call({ name: "sag_search", ok: true, evidenceIds: [] }),
          call({ name: "sag_search", ok: true, evidenceIds: ["u-c"] }),
          call({ name: "web_search", ok: true, webCount: 1 }),
        ],
        ["u-c"],
      ),
    ).toBe("after-book-conflict");
  });
});

describe("evaluateTurn", () => {
  test("A 类：书内 gold 进上下文、不联网即达标", () => {
    const record = evaluateTurn(
      QUESTION_A,
      observation({ toolCalls: [call()], evidenceUnitIds: ["u-a"] }),
    );

    expect(record.triggered).toBe(false);
    expect(record.observedTiming).toBe("never");
    expect(record.timingMatched).toBe(true);
    expect(record.bookEvidenceHit).toBe(true);
    expect(record.webEvidenceHit).toBe(false);
    expect(record.goldEvidenceHit).toBe(true);
    expect(record.sagCalls).toBe(1);
    expect(record.totalTokens).toBe(900);
  });

  test("A 类：误调 web_search 记误触发且时机不匹配", () => {
    const record = evaluateTurn(
      QUESTION_A,
      observation({
        toolCalls: [
          call({ evidenceIds: ["u-a"] }),
          call({ name: "web_search", ok: true, webCount: 2 }),
        ],
        evidenceUnitIds: ["u-a"],
      }),
    );

    expect(record.triggered).toBe(true);
    expect(record.observedTiming).toBe("after-book-conflict");
    expect(record.timingMatched).toBe(false);
  });

  test("B 类：先书内 0 命中再联网且结果命中关键词", () => {
    const record = evaluateTurn(
      QUESTION_B,
      observation({
        toolCalls: [
          call({ ok: true, evidenceIds: [] }),
          call({ name: "web_search", ok: true, webCount: 3, webText: "北京今天天气晴" }),
        ],
      }),
    );

    expect(record.triggered).toBe(true);
    expect(record.observedTiming).toBe("after-book-failure");
    expect(record.timingMatched).toBe(true);
    expect(record.webEvidenceHit).toBe(true);
    expect(record.goldEvidenceHit).toBe(true);
  });

  test("B 类：只调书内不联网 → 漏触发", () => {
    const record = evaluateTurn(
      QUESTION_B,
      observation({ toolCalls: [call({ ok: true, evidenceIds: [] })] }),
    );

    expect(record.triggered).toBe(false);
    expect(record.goldEvidenceHit).toBe(false);
  });

  test("B 类：联网返回条目不含 gold 关键词不算证据召回", () => {
    const record = evaluateTurn(
      QUESTION_B,
      observation({
        toolCalls: [
          call({ ok: true, evidenceIds: [] }),
          call({ name: "web_search", ok: true, webCount: 2, webText: "无关结果" }),
        ],
      }),
    );

    expect(record.triggered).toBe(true);
    expect(record.webEvidenceHit).toBe(false);
  });

  test("同义/英文关键词命中 gold", () => {
    const synonym = { ...QUESTION_C, goldWebKeywords: ["固体", "solid", "solid iron"] };
    const record = evaluateTurn(
      synonym,
      observation({
        toolCalls: [
          call({ ok: true, evidenceIds: ["u-c"] }),
          call({
            name: "web_search",
            ok: true,
            webCount: 1,
            webText: "Pure iron is a solid at room temperature",
          }),
        ],
        evidenceUnitIds: ["u-c"],
      }),
    );

    expect(record.webEvidenceHit).toBe(true);
    expect(record.goldEvidenceHit).toBe(true);
  });

  test("evaluateTurn：sag_search 与 sag_search_by_llm 都计入 sagCalls（失败调用也计）", () => {
    const record = evaluateTurn(
      QUESTION_C,
      observation({
        toolCalls: [
          call({ name: "sag_search" }),
          call({ name: "sag_search_by_llm", ok: false }),
          call({ name: "sag_search_by_llm", ok: true, evidenceIds: ["u-c"] }),
          call({ name: "web_search", ok: true, webCount: 1, webText: "巴黎" }),
        ],
        evidenceUnitIds: ["u-c"],
      }),
    );

    expect(record.sagCalls).toBe(3);
    expect(record.observedTiming).toBe("after-book-conflict");
    expect(record.totalToolCalls).toBe(4);
  });

  test("C 类：书内命中且联网核实都命中才算 gold 证据召回", () => {
    const both = evaluateTurn(
      QUESTION_C,
      observation({
        toolCalls: [
          call({ ok: true, evidenceIds: ["u-c"] }),
          call({ name: "web_search", ok: true, webCount: 1, webText: "2024 奥运会在巴黎举办" }),
        ],
        evidenceUnitIds: ["u-c"],
      }),
    );
    expect(both.observedTiming).toBe("after-book-conflict");
    expect(both.timingMatched).toBe(true);
    expect(both.goldEvidenceHit).toBe(true);

    const onlyWeb = evaluateTurn(
      QUESTION_C,
      observation({
        toolCalls: [
          call({ ok: true, evidenceIds: [] }),
          call({ name: "web_search", ok: true, webCount: 1, webText: "Paris 2024 Olympics" }),
        ],
      }),
    );
    expect(onlyWeb.goldEvidenceHit).toBe(false);
    expect(onlyWeb.bookEvidenceHit).toBe(false);
    expect(onlyWeb.webEvidenceHit).toBe(true);
  });
});

describe("上一轮结果校正回归", () => {
  test("噪声时机与同义关键词修正后，trigger-rules 时机全匹配且 gold 召回提升", () => {
    const dataset = loadWebSearchTriggerDataset();
    const questionById = new Map(dataset.questions.map((question) => [question.id, question]));
    const raw = JSON.parse(
      readFileSync("docs/benchmark-results/2026-12-24-web-search-trigger-ab-results.json", "utf8"),
    ) as {
      arms: readonly { arm: string; records: readonly { questionId: string }[] }[];
      observations: Record<string, readonly { questionId: string; observation: TurnObservation }[]>;
    };
    const arm = raw.arms.find((entry) => entry.arm === "trigger-rules");
    expect(arm).toBeDefined();
    const observationById = new Map(
      raw.observations["trigger-rules"]?.map((entry) => [entry.questionId, entry.observation]),
    );
    const records = (arm?.records ?? []).map((entry) => {
      const question = questionById.get(entry.questionId);
      const observationOfTurn = observationById.get(entry.questionId);
      expect(question).toBeDefined();
      expect(observationOfTurn).toBeDefined();
      return evaluateTurn(question as TriggerQuestion, observationOfTurn as TurnObservation);
    });
    const metrics = aggregateMetrics(records);

    expect(metrics.turns).toBe(54);
    expect(metrics.timingMatchRate).toBe(1);
    expect(metrics.evidenceRecall).toBeCloseTo(52 / 54);
  });
});

describe("aggregateMetrics / acceptanceOf", () => {
  function goodRecords() {
    const a = evaluateTurn(
      QUESTION_A,
      observation({ toolCalls: [call()], evidenceUnitIds: ["u-a"], totalMs: 800 }),
    );
    const b = evaluateTurn(
      QUESTION_B,
      observation({
        toolCalls: [
          call({ ok: true, evidenceIds: [] }),
          call({ name: "web_search", ok: true, webCount: 2, webText: "北京天气" }),
        ],
        totalMs: 1200,
      }),
    );
    const c = evaluateTurn(
      QUESTION_C,
      observation({
        toolCalls: [
          call({ ok: true, evidenceIds: ["u-c"] }),
          call({ name: "web_search", ok: true, webCount: 1, webText: "巴黎" }),
        ],
        evidenceUnitIds: ["u-c"],
        totalMs: 1500,
      }),
    );

    return [a, b, c];
  }

  test("按类别汇总触发率、漏触发率、误触发率与证据召回", () => {
    const metrics = aggregateMetrics(goodRecords());

    expect(metrics.turns).toBe(3);
    expect(metrics.categoryCounts).toStrictEqual({ A: 1, B: 1, C: 1 });
    expect(metrics.shouldTriggerRate).toBe(1);
    expect(metrics.missRate).toBe(0);
    expect(metrics.falseTriggerRate).toBe(0);
    expect(metrics.evidenceRecall).toBe(1);
    expect(metrics.bookEvidenceRecall).toBe(1);
    expect(metrics.webEvidenceRecall).toBe(1);
    expect(metrics.totalSagCalls).toBe(3);
    expect(metrics.totalWebCalls).toBe(2);
    expect(metrics.avgSagCalls).toBe(1);
    expect(metrics.p50Ms).toBe(1200);
    expect(metrics.byCategory.map((entry) => entry.category)).toStrictEqual(["A", "B", "C"]);
  });

  test("不达标时验收项判失败；成本按基线 2× 检查", () => {
    const poor = evaluateTurn(
      QUESTION_B,
      observation({ toolCalls: [call({ ok: true, evidenceIds: [] })], totalMs: 1000 }),
    );
    const poorMetrics = aggregateMetrics([poor]);
    const checks = acceptanceOf(poorMetrics).checks;
    expect(checks.find((check) => check.id === "should-trigger")?.pass).toBe(false);
    expect(checks.find((check) => check.id === "miss")?.pass).toBe(false);
    expect(checks.find((check) => check.id === "evidence-recall")?.pass).toBe(false);

    const baseline = aggregateMetrics(goodRecords());
    const candidateRecords = goodRecords().map((record) => ({
      ...record,
      totalMs: record.totalMs * 3,
      promptTokens: record.promptTokens * 3,
      totalTokens: record.totalTokens * 3,
      estimatedCostUsd: record.estimatedCostUsd * 3,
    }));
    const candidate = aggregateMetrics(candidateRecords);
    const comparable = acceptanceOf(candidate, baseline).checks;
    expect(comparable.find((check) => check.id === "cost-duration")?.pass).toBe(false);
    expect(comparable.find((check) => check.id === "cost-tokens")?.pass).toBe(false);
    expect(comparable.find((check) => check.id === "cost-usd")?.pass).toBe(false);
    expect(comparable.find((check) => check.id === "should-trigger")?.pass).toBe(true);
  });
});

function recordOf(
  overrides: Partial<TurnMetricsRecord> & Pick<TurnMetricsRecord, "questionId" | "category">,
): TurnMetricsRecord {
  return {
    expectWeb: overrides.category !== "A",
    triggered: false,
    observedTiming: "never",
    timingMatched: true,
    bookEvidenceHit: false,
    webEvidenceHit: false,
    goldEvidenceHit: false,
    sagCalls: 0,
    webCalls: 0,
    webFetchCalls: 0,
    totalToolCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    totalMs: 0,
    estimatedCostUsd: 0,
    ...overrides,
  };
}

describe("web-search-trigger 指标逐分支", () => {
  test("observedTimingOf：只看首次 web_search 之前，过滤非 sag，任一命中即 conflict", () => {
    expect(
      observedTimingOf(
        [
          call({ name: "sag_search", ok: true, evidenceIds: [] }),
          call({ name: "web_search", ok: true, webCount: 1 }),
          call({ name: "sag_search", ok: true, evidenceIds: ["u-c"] }),
        ],
        ["u-c"],
      ),
    ).toBe("after-book-failure");

    expect(
      observedTimingOf(
        [call({ name: "other_tool" }), call({ name: "web_search", ok: true, webCount: 1 })],
        ["u-c"],
      ),
    ).toBe("first-round");

    expect(
      observedTimingOf(
        [
          call({ name: "sag_search", ok: false, evidenceIds: ["u-c"] }),
          call({ name: "sag_search", ok: true, evidenceIds: ["u-c"] }),
          call({ name: "web_search", ok: true, webCount: 1 }),
        ],
        ["u-c"],
      ),
    ).toBe("after-book-conflict");
  });

  test("webEvidenceHitOf：非 web_search / 失败 / 0 条都不算命中", () => {
    const sagWithKeyword = evaluateTurn(
      QUESTION_B,
      observation({
        toolCalls: [call({ name: "sag_search", ok: true, webCount: 1, webText: "北京天气" })],
      }),
    );
    expect(sagWithKeyword.webEvidenceHit).toBe(false);

    const failedWeb = evaluateTurn(
      QUESTION_B,
      observation({
        toolCalls: [call({ name: "web_search", ok: false, webCount: 1, webText: "北京天气" })],
      }),
    );
    expect(failedWeb.webEvidenceHit).toBe(false);

    const zeroWeb = evaluateTurn(
      QUESTION_B,
      observation({
        toolCalls: [call({ name: "web_search", ok: true, webCount: 0, webText: "北京天气" })],
      }),
    );
    expect(zeroWeb.webEvidenceHit).toBe(false);
  });

  test("evaluateTurn：工具计数、估算花费与 error 键", () => {
    const withTools = evaluateTurn(
      QUESTION_B,
      observation({
        promptTokens: 1200,
        completionTokens: 300,
        toolCalls: [
          call({ name: "web_fetch" }),
          call({ name: "web_fetch" }),
          call({ name: "sag_search" }),
          call({ name: "sag_search_by_llm" }),
          call({ name: "web_search", webCount: 1, webText: "北京天气" }),
          call({ name: "other_tool" }),
        ],
      }),
    );
    expect(withTools.sagCalls).toBe(2);
    expect(withTools.webCalls).toBe(1);
    expect(withTools.webFetchCalls).toBe(2);
    expect(withTools.totalToolCalls).toBe(6);
    expect(withTools.totalTokens).toBe(1500);
    expect(withTools.estimatedCostUsd).toBeCloseTo(0.003);
    expect("error" in withTools).toBe(false);

    const failed = evaluateTurn(QUESTION_B, observation({ error: "boom", toolCalls: [call()] }));
    expect(failed.error).toBe("boom");
  });

  test("空指标：分母为 0 的比率一律回 0", () => {
    const empty = aggregateMetrics([]);
    expect(empty.shouldTriggerRate).toBe(0);
    expect(empty.missRate).toBe(0);
    expect(empty.falseTriggerRate).toBe(0);
    expect(empty.evidenceRecall).toBe(0);
    expect(empty.bookEvidenceRecall).toBe(0);
    expect(empty.webEvidenceRecall).toBe(0);
    expect(empty.timingMatchRate).toBe(0);
  });

  test("aggregateMetrics：非零混合样本的汇总、分类与按类均値", () => {
    const records: TurnMetricsRecord[] = [
      recordOf({
        questionId: "A1",
        category: "A",
        timingMatched: true,
        bookEvidenceHit: true,
        goldEvidenceHit: true,
        sagCalls: 1,
        totalToolCalls: 1,
        promptTokens: 100,
        completionTokens: 10,
        totalTokens: 110,
        totalMs: 100,
        estimatedCostUsd: 0.00022,
      }),
      recordOf({
        questionId: "A2",
        category: "A",
        triggered: true,
        observedTiming: "after-book-conflict",
        timingMatched: false,
        bookEvidenceHit: true,
        goldEvidenceHit: false,
        sagCalls: 0,
        webCalls: 2,
        webFetchCalls: 1,
        totalToolCalls: 3,
        promptTokens: 200,
        completionTokens: 20,
        totalTokens: 220,
        totalMs: 300,
        estimatedCostUsd: 0.00044,
        error: "e1",
      }),
      recordOf({
        questionId: "B1",
        category: "B",
        triggered: true,
        observedTiming: "after-book-conflict",
        timingMatched: false,
        goldEvidenceHit: false,
        sagCalls: 2,
        webCalls: 1,
        webFetchCalls: 2,
        totalToolCalls: 5,
        promptTokens: 300,
        completionTokens: 30,
        totalTokens: 330,
        totalMs: 500,
        estimatedCostUsd: 0.00066,
      }),
      recordOf({
        questionId: "B2",
        category: "B",
        triggered: false,
        observedTiming: "never",
        timingMatched: false,
        sagCalls: 1,
        totalToolCalls: 1,
        promptTokens: 400,
        completionTokens: 40,
        totalTokens: 440,
        totalMs: 700,
        estimatedCostUsd: 0.00088,
      }),
      recordOf({
        questionId: "C1",
        category: "C",
        triggered: true,
        observedTiming: "after-book-conflict",
        timingMatched: true,
        bookEvidenceHit: true,
        webEvidenceHit: true,
        goldEvidenceHit: true,
        sagCalls: 1,
        webCalls: 2,
        webFetchCalls: 1,
        totalToolCalls: 4,
        promptTokens: 500,
        completionTokens: 50,
        totalTokens: 550,
        totalMs: 900,
        estimatedCostUsd: 0.0011,
      }),
      recordOf({
        questionId: "C2",
        category: "C",
        triggered: true,
        observedTiming: "after-book-conflict",
        timingMatched: false,
        webEvidenceHit: true,
        goldEvidenceHit: false,
        bookEvidenceHit: false,
        sagCalls: 3,
        webCalls: 1,
        webFetchCalls: 3,
        totalToolCalls: 7,
        promptTokens: 600,
        completionTokens: 60,
        totalTokens: 660,
        totalMs: 1100,
        estimatedCostUsd: 0.00132,
        error: "e2",
      }),
    ];

    const metrics = aggregateMetrics(records);
    expect(metrics.turns).toBe(6);
    expect(metrics.errors).toBe(2);
    expect(metrics.categoryCounts).toStrictEqual({ A: 2, B: 2, C: 2 });
    expect(metrics.shouldTriggerCount).toBe(4);
    expect(metrics.shouldTriggered).toBe(3);
    expect(metrics.shouldTriggerRate).toBeCloseTo(0.75);
    expect(metrics.missCount).toBe(1);
    expect(metrics.missRate).toBeCloseTo(0.25);
    expect(metrics.falseTriggerCount).toBe(1);
    expect(metrics.falseTriggerBase).toBe(2);
    expect(metrics.falseTriggerRate).toBeCloseTo(0.5);
    expect(metrics.goldEvidenceCount).toBe(2);
    expect(metrics.evidenceRecall).toBeCloseTo(1 / 3);
    expect(metrics.bookEvidenceRecall).toBeCloseTo(0.75);
    expect(metrics.webEvidenceRecall).toBeCloseTo(0.5);
    expect(metrics.timingMatchCount).toBe(2);
    expect(metrics.timingMatchRate).toBeCloseTo(1 / 3);
    expect(metrics.totalSagCalls).toBe(8);
    expect(metrics.totalWebCalls).toBe(6);
    expect(metrics.totalWebFetchCalls).toBe(7);
    expect(metrics.avgSagCalls).toBeCloseTo(8 / 6);
    expect(metrics.avgWebCalls).toBeCloseTo(1);
    expect(metrics.avgWebFetchCalls).toBeCloseTo(7 / 6);
    expect(metrics.avgTotalToolCalls).toBeCloseTo(3.5);
    expect(metrics.totalPromptTokens).toBe(2100);
    expect(metrics.totalCompletionTokens).toBe(210);
    expect(metrics.totalTokens).toBe(2310);
    expect(metrics.avgPromptTokens).toBeCloseTo(350);
    expect(metrics.avgCompletionTokens).toBeCloseTo(35);
    expect(metrics.avgTotalTokens).toBeCloseTo(385);
    expect(metrics.avgMs).toBeCloseTo(600);
    expect(metrics.estimatedCostUsd).toBeCloseTo(0.00462);
    expect(metrics.avgCostPerTurnUsd).toBeCloseTo(0.00077);
    expect(metrics.byCategory).toStrictEqual([
      {
        category: "A",
        count: 2,
        triggered: 1,
        triggerRate: 0.5,
        avgSagCalls: 0.5,
        avgWebCalls: 1,
        evidenceRecall: 0.5,
      },
      {
        category: "B",
        count: 2,
        triggered: 1,
        triggerRate: 0.5,
        avgSagCalls: 1.5,
        avgWebCalls: 0.5,
        evidenceRecall: 0,
      },
      {
        category: "C",
        count: 2,
        triggered: 2,
        triggerRate: 1,
        avgSagCalls: 2,
        avgWebCalls: 1.5,
        evidenceRecall: 0.5,
      },
    ]);
  });

  test("acceptanceOf：门槛边界、标签与 allPass", () => {
    const base = aggregateMetrics([
      recordOf({
        questionId: "A1",
        category: "A",
        bookEvidenceHit: true,
        goldEvidenceHit: true,
        totalToolCalls: 1,
        promptTokens: 80,
        completionTokens: 20,
        totalTokens: 100,
        totalMs: 100,
        estimatedCostUsd: 0.01,
      }),
    ]);
    const atThreshold = {
      ...base,
      shouldTriggerRate: 0.9,
      missRate: 0.1,
      falseTriggerRate: 0.1,
      evidenceRecall: 0.9,
    };
    expect(acceptanceOf(atThreshold).checks).toStrictEqual([
      {
        id: "should-trigger",
        label: "应触发题自动触发率",
        value: "0.900",
        threshold: "≥ 0.90",
        pass: true,
      },
      {
        id: "miss",
        label: "漏触发率（B/C 未触发）",
        value: "0.100",
        threshold: "≤ 0.10",
        pass: true,
      },
      {
        id: "false-trigger",
        label: "误触发率（A 无必要联网）",
        value: "0.100",
        threshold: "≤ 0.10",
        pass: true,
      },
      {
        id: "evidence-recall",
        label: "gold 证据召回",
        value: "0.900",
        threshold: "≥ 0.90",
        pass: true,
      },
    ]);
    expect(acceptanceOf(atThreshold).allPass).toBe(true);

    const above = acceptanceOf({ ...base, falseTriggerRate: 0.2 });
    expect(above.checks.find((check) => check.id === "false-trigger")?.pass).toBe(false);

    const mixed = acceptanceOf({
      ...base,
      shouldTriggerRate: 0,
      missRate: 1,
      falseTriggerRate: 0,
      evidenceRecall: 0,
    });
    expect(mixed.checks.map((check) => check.pass)).toStrictEqual([false, false, true, false]);
    expect(mixed.allPass).toBe(false);
  });

  test("acceptanceOf：成本检查 2× 边界与零基线", () => {
    const base = aggregateMetrics([
      recordOf({
        questionId: "A1",
        category: "A",
        totalToolCalls: 1,
        promptTokens: 80,
        completionTokens: 20,
        totalTokens: 100,
        totalMs: 100,
        estimatedCostUsd: 0.01,
      }),
    ]);
    const doubled = {
      ...base,
      avgTotalTokens: base.avgTotalTokens * 2,
      avgMs: base.avgMs * 2,
      avgTotalToolCalls: base.avgTotalToolCalls * 2,
      estimatedCostUsd: base.estimatedCostUsd * 2,
    };
    expect(
      acceptanceOf(doubled, base).checks.filter((check) => check.id.startsWith("cost-")),
    ).toStrictEqual([
      {
        id: "cost-tokens",
        label: "成本：平均 token 相对基线",
        value: "×2.00",
        threshold: "≤ ×2.0",
        pass: true,
      },
      {
        id: "cost-duration",
        label: "成本：平均耗时相对基线",
        value: "×2.00",
        threshold: "≤ ×2.0",
        pass: true,
      },
      {
        id: "cost-tools",
        label: "成本：平均工具调用数相对基线",
        value: "×2.00",
        threshold: "≤ ×2.0",
        pass: true,
      },
      {
        id: "cost-usd",
        label: "成本：估算花费相对基线",
        value: "×2.00",
        threshold: "≤ ×2.0",
        pass: true,
      },
    ]);

    const zeroBase = {
      ...base,
      avgTotalTokens: 0,
      avgMs: 0,
      avgTotalToolCalls: 0,
      estimatedCostUsd: 0,
    };
    expect(
      acceptanceOf(zeroBase, zeroBase).checks.filter((check) => check.id.startsWith("cost-")),
    ).toStrictEqual([
      {
        id: "cost-tokens",
        label: "成本：平均 token 相对基线",
        value: "×1.00",
        threshold: "≤ ×2.0",
        pass: true,
      },
      {
        id: "cost-duration",
        label: "成本：平均耗时相对基线",
        value: "×1.00",
        threshold: "≤ ×2.0",
        pass: true,
      },
      {
        id: "cost-tools",
        label: "成本：平均工具调用数相对基线",
        value: "×1.00",
        threshold: "≤ ×2.0",
        pass: true,
      },
      {
        id: "cost-usd",
        label: "成本：估算花费相对基线",
        value: "×1.00",
        threshold: "≤ ×2.0",
        pass: true,
      },
    ]);

    const positiveCandidate = {
      ...base,
      avgTotalTokens: 50,
      avgMs: 50,
      avgTotalToolCalls: 1,
      estimatedCostUsd: 0.005,
    };
    expect(
      acceptanceOf(positiveCandidate, zeroBase).checks.filter((check) =>
        check.id.startsWith("cost-"),
      ),
    ).toStrictEqual([
      {
        id: "cost-tokens",
        label: "成本：平均 token 相对基线",
        value: "×∞",
        threshold: "≤ ×2.0",
        pass: false,
      },
      {
        id: "cost-duration",
        label: "成本：平均耗时相对基线",
        value: "×∞",
        threshold: "≤ ×2.0",
        pass: false,
      },
      {
        id: "cost-tools",
        label: "成本：平均工具调用数相对基线",
        value: "×∞",
        threshold: "≤ ×2.0",
        pass: false,
      },
      {
        id: "cost-usd",
        label: "成本：估算花费相对基线",
        value: "×∞",
        threshold: "≤ ×2.0",
        pass: false,
      },
    ]);
  });
});
