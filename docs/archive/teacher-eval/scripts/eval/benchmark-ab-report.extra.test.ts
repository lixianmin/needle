import { describe, expect, test } from "bun:test";

import type { BenchmarkQuestion } from "./benchmark.ts";
import type { AbArm, BlindSlot, BlindVerdict, JudgeSideScore } from "./benchmark-ab-blind.ts";
import {
  type AbJudgementRecord,
  type AbManifest,
  abReportMarkdownOf,
  type AbSample,
  type AbTurnRecord,
  recallPrecisionOf,
  summarizeAbOf,
  turnRecordOf,
} from "./benchmark-ab-report.ts";

const Q1: BenchmarkQuestion = {
  id: "q1",
  version: "v1",
  bookId: "b-1",
  scope: { kind: "book" },
  kind: "fact",
  text: "问题一？",
  expects: ["思考"],
  answerType: "short",
  answerable: true,
  mustCite: true,
  goldUnitIds: ["u-1", "u-2"],
  costBudget: 12000,
  source: "test",
  sourceRef: "test#1",
};

const Q2: BenchmarkQuestion = {
  ...Q1,
  id: "q2",
  kind: "multi-hop",
  text: "问题二？",
  expects: ["观察"],
  goldUnitIds: [],
};

function sampleOf(overrides: Partial<AbSample> = {}): AbSample {
  return {
    answer: "思考之后行动 [u-1]。",
    evidenceUnitIds: ["u-1"],
    promptTokens: 100,
    completionTokens: 20,
    reasoningTokens: 5,
    modelCalls: 2,
    retrievalCalls: 1,
    retrievalMs: 120,
    totalMs: 1000,
    firstByteMs: 200,
    formatValid: true,
    ...overrides,
  };
}

function sideOf(
  factual: number,
  coverage: number,
  supported: number,
  readability: number,
): JudgeSideScore {
  return { factual, coverage, supported, readability, note: "" };
}

const VERDICT_BASE: BlindVerdict = {
  sides: {
    jia: sideOf(5, 4, 5, 4),
    yi: sideOf(3, 3, 3, 3),
    bing: sideOf(2, 2, 2, 2),
  },
  winner: "jia",
  why: "",
};

function judgementOf(
  questionId: string,
  round: number,
  armBySlot: Record<string, AbArm>,
  verdict: BlindVerdict | null,
  winner: AbArm | "tie" | null,
  tokens: { prompt: number; completion: number; reasoning: number },
  failed = false,
  error?: string,
): AbJudgementRecord {
  return {
    questionId,
    round,
    slots: Object.keys(armBySlot) as BlindSlot[],
    armBySlot,
    judgeFailed: failed,
    verdict,
    winner,
    ...(error === undefined ? {} : { judgeError: error }),
    promptTokens: tokens.prompt,
    completionTokens: tokens.completion,
    reasoningTokens: tokens.reasoning,
  };
}

function fixtureTurns(): AbTurnRecord[] {
  const turns: AbTurnRecord[] = [];
  const push = (question: BenchmarkQuestion, arm: AbArm, round: number, sample: AbSample) => {
    turns.push(turnRecordOf({ question, round, arm, sample }));
  };

  push(
    Q1,
    "SAG-1",
    1,
    sampleOf({ answer: "思考之后行动 [u-1][u-2]。", evidenceUnitIds: ["u-1", "u-2"] }),
  );
  push(
    Q1,
    "SAG-1",
    2,
    sampleOf({
      answer: "没有引用。",
      evidenceUnitIds: ["u-1"],
      promptTokens: 50,
      completionTokens: 10,
      reasoningTokens: 0,
      modelCalls: 1,
      retrievalCalls: 1,
      retrievalMs: 100,
      totalMs: 800,
      firstByteMs: 150,
    }),
  );
  push(
    Q2,
    "SAG-1",
    1,
    sampleOf({
      answer: "观察结果 [u-1]。",
      promptTokens: 60,
      completionTokens: 5,
      reasoningTokens: 1,
      modelCalls: 1,
      retrievalCalls: 2,
      retrievalMs: 60,
      totalMs: 500,
      firstByteMs: 100,
    }),
  );
  push(
    Q1,
    "shallow-2",
    1,
    sampleOf({
      answer: "思考之后行动 [u-1]。",
      promptTokens: 80,
      completionTokens: 10,
      reasoningTokens: 0,
      modelCalls: 1,
      retrievalCalls: 2,
      retrievalMs: 80,
      totalMs: 900,
      firstByteMs: 150,
    }),
  );
  push(
    Q2,
    "shallow-2",
    1,
    sampleOf({
      answer: "观察 [u-1]。",
      promptTokens: 10,
      completionTokens: 0,
      reasoningTokens: 0,
      modelCalls: 1,
      retrievalCalls: 1,
      retrievalMs: 30,
      totalMs: 300,
      firstByteMs: 50,
      error: "模型超时",
    }),
  );
  push(
    Q1,
    "bitter-3",
    1,
    sampleOf({
      answer: "思考之后行动 [u-9]。",
      promptTokens: 50,
      completionTokens: 5,
      reasoningTokens: 0,
      modelCalls: 1,
      retrievalCalls: 3,
      retrievalMs: 40,
      totalMs: 700,
      firstByteMs: 100,
    }),
  );
  push(
    Q2,
    "bitter-3",
    1,
    sampleOf({
      answer: "观察 [u-1]。",
      promptTokens: 40,
      completionTokens: 5,
      reasoningTokens: 0,
      modelCalls: 1,
      retrievalCalls: 3,
      retrievalMs: 30,
      totalMs: 600,
      firstByteMs: 90,
    }),
  );
  return turns;
}

function fixtureJudgements(): AbJudgementRecord[] {
  return [
    judgementOf(
      "q1",
      1,
      { jia: "SAG-1", yi: "shallow-2", bing: "bitter-3" },
      VERDICT_BASE,
      "SAG-1",
      {
        prompt: 20,
        completion: 10,
        reasoning: 5,
      },
    ),
    judgementOf(
      "q2",
      1,
      { jia: "shallow-2", yi: "bitter-3", bing: "SAG-1" },
      {
        sides: {
          jia: sideOf(4, 4, 4, 4),
          yi: sideOf(1, 2, 3, 4),
          bing: sideOf(3, 3, 3, 3),
        },
        winner: "yi",
        why: "",
      },
      "bitter-3",
      { prompt: 30, completion: 15, reasoning: 2 },
    ),
    judgementOf(
      "q1",
      2,
      { jia: "bitter-3", yi: "SAG-1", bing: "shallow-2" },
      {
        sides: {
          jia: sideOf(2, 2, 2, 2),
          yi: sideOf(4, 4, 4, 4),
          bing: sideOf(3, 3, 3, 3),
        },
        winner: "tie",
        why: "",
      },
      "tie",
      { prompt: 12, completion: 8, reasoning: 1 },
    ),
    judgementOf(
      "q2",
      2,
      { jia: "SAG-1", yi: "shallow-2", bing: "bitter-3" },
      null,
      null,
      { prompt: 10, completion: 5, reasoning: 1 },
      true,
      "非法 JSON",
    ),
  ];
}

function fixtureSummary(pricePerKToken?: number) {
  return summarizeAbOf({
    suite: "v1",
    version: "v1",
    sha256: "a".repeat(64),
    seed: 1,
    repeat: 2,
    arms: ["SAG-1", "shallow-2", "bitter-3"],
    createdAt: "2026-12-23T08:00:00+08:00",
    questions: [Q1, Q2],
    turns: fixtureTurns(),
    judgements: fixtureJudgements(),
    ...(pricePerKToken === undefined ? {} : { pricePerKToken }),
  });
}

function fixtureManifest(overrides: Partial<AbManifest> = {}): AbManifest {
  return {
    suite: "v1",
    version: "v1",
    dataset: { file: "questions.jsonl", sha256: "a".repeat(64) },
    arms: ["SAG-1", "shallow-2", "bitter-3"],
    git: { sha: "deadbeef", dirty: false },
    corpus: { books: [{ bookId: "b-1", fileHash: "hash", unitCount: 10, lastUnitId: "u-10" }] },
    schemaVersion: 9,
    config: {
      provider: "deepseek",
      model: "deepseek-flash",
      thinkingLevel: "off",
      judgeModel: "judge-x",
      judgePromptVersion: "benchmark-ab-blind-v1",
      judgeSelf: false,
    },
    judge: {
      enabled: true,
      model: "judge-x",
      promptVersion: "benchmark-ab-blind-v1",
      self: false,
    },
    seed: 1,
    repeat: 2,
    env: {
      uptimeSeconds: 100,
      loadavg: 1.5,
      concurrentGates: 2,
      state: "busy",
      emptyLoad: false,
    },
    createdAt: "2026-12-23T08:00:00+08:00",
    hardLimit: { maxTokens: 2_000_000, pricePerKToken: 2 },
    ...overrides,
  };
}

describe("recallPrecisionOf 与 turnRecordOf 边界", () => {
  test("无 gold 记 null；top8 截断；空 evidence 精准记 0", () => {
    expect(recallPrecisionOf(["u-1"], [])).toStrictEqual({
      recallAt8: null,
      precisionAt8: null,
    });
    expect(recallPrecisionOf([], ["u-1"])).toStrictEqual({ recallAt8: 0, precisionAt8: 0 });
    const evidence = Array.from({ length: 10 }, (_, index) => `u-${String(index + 1)}`);
    expect(recallPrecisionOf(evidence, ["u-1", "u-9"])).toStrictEqual({
      recallAt8: 0.5,
      precisionAt8: 0.125,
    });
    expect(recallPrecisionOf([], ["u-1", "u-2"])).toStrictEqual({
      recallAt8: 0,
      precisionAt8: 0,
    });
  });

  test("turnRecordOf 缺省 reasoning=0、cost 用 metrics、error 进硬闸、无 blind 键", () => {
    const sample = sampleOf({
      answer: "思考 [u-1][u-9]。",
      evidenceUnitIds: ["u-1"],
      promptTokens: 9000,
      completionTokens: 3001,
      reasoningTokens: undefined,
    });
    const record = turnRecordOf({ question: Q1, round: 1, arm: "SAG-1", sample });
    expect(record.usage).toStrictEqual({
      promptTokens: 9000,
      completionTokens: 3001,
      reasoningTokens: 0,
      totalTokens: 12001,
    });
    expect(record.citedIds).toStrictEqual(["u-1", "u-9"]);
    expect(record.invalidCitations).toBe(1);
    expect(record.citedFromEvidence).toBe(1);
    expect(record.hardGatePassed).toBe(false);
    expect(record.expectsHitRate).toBe(1);
    expect(record.citationDensity).toBe(1);
    expect(record.evidenceUtilization).toBe(1);
    expect(record.rubric.items.find((item) => item.name === "cost")?.value).toBe(12001);
    expect(record.rubric.items.find((item) => item.name === "cost")?.pass).toBe(false);
    expect("blind" in record).toBe(false);
    expect("error" in record).toBe(false);

    const withError = turnRecordOf({
      question: Q1,
      round: 1,
      arm: "SAG-1",
      sample: sampleOf({ error: "boom" }),
      blind: {
        slot: "jia",
        scores: VERDICT_BASE.sides["jia"] as JudgeSideScore,
        winner: "SAG-1",
        judgeFailed: false,
      },
    });
    expect(withError.error).toBe("boom");
    expect(withError.hardGatePassed).toBe(false);
    expect(withError.rubric.items.find((item) => item.name === "hard-gate")?.reason).toContain(
      "error: boom",
    );
    expect(withError.blind).toStrictEqual({
      slot: "jia",
      scores: VERDICT_BASE.sides["jia"] as JudgeSideScore,
      winner: "SAG-1",
      judgeFailed: false,
    });
  });
});

describe("summarizeAbOf 指标、质量与配对差", () => {
  test("每臂指标与成本精确", () => {
    const summary = fixtureSummary(2);
    expect(summary.turns).toBe(7);
    const byArm = Object.fromEntries(summary.metrics.map((item) => [item.arm, item]));
    const deep1 = byArm["SAG-1"] as (typeof summary.metrics)[number];
    expect(deep1.turns).toBe(3);
    expect(deep1.errorTurns).toBe(0);
    expect(deep1.passRate).toBeCloseTo(2 / 3, 10);
    expect(deep1.hardGateFailures).toBe(0);
    expect(deep1.recallAt8).toBeCloseTo(0.75, 10);
    expect(deep1.precisionAt8).toBeCloseTo(1, 10);
    expect(deep1.goldTurns).toBe(2);
    expect(deep1.citedFromEvidenceMean).toBeCloseTo(1, 10);
    expect(deep1.retrievalCallsTotal).toBe(4);
    expect(deep1.modelCallsTotal).toBe(4);
    expect(deep1.promptTokensTotal).toBe(210);
    expect(deep1.completionTokensTotal).toBe(35);
    expect(deep1.reasoningTokensTotal).toBe(6);
    expect(deep1.totalTokensTotal).toBe(245);
    expect(deep1.estimatedCost).toBeCloseTo(0.49, 10);
    expect(deep1.quality.judged).toBe(3);
    expect(deep1.quality.win).toBe(1);
    expect(deep1.quality.tie).toBe(1);
    expect(deep1.quality.loss).toBe(1);
    expect(deep1.quality.winRate).toBeCloseTo(1 / 3, 10);
    expect(deep1.quality.axes).toStrictEqual({
      factual: 4,
      coverage: 11 / 3,
      supported: 4,
      readability: 11 / 3,
    });

    const shallow2 = byArm["shallow-2"] as (typeof summary.metrics)[number];
    expect(shallow2.turns).toBe(2);
    expect(shallow2.errorTurns).toBe(1);
    expect(shallow2.passRate).toBe(0);
    expect(shallow2.hardGateFailures).toBe(1);
    expect(shallow2.goldTurns).toBe(1);
    expect(shallow2.retrievalCallsTotal).toBe(3);
    expect(shallow2.promptTokensTotal).toBe(90);
    expect(shallow2.estimatedCost).toBeCloseTo(0.2, 10);
    expect(shallow2.quality.axes).toStrictEqual({
      factual: 10 / 3,
      coverage: 10 / 3,
      supported: 10 / 3,
      readability: 10 / 3,
    });

    const raw1 = byArm["bitter-3"] as (typeof summary.metrics)[number];
    expect(raw1.turns).toBe(2);
    expect(raw1.invalidCitations).toBe(1);
    expect(raw1.hardGateFailures).toBe(1);
    expect(raw1.citedFromEvidenceMean).toBe(0.5);
    expect(raw1.retrievalCallsTotal).toBe(6);
    expect(raw1.modelCallsTotal).toBe(2);
    expect(raw1.totalTokensTotal).toBe(100);
    expect(raw1.estimatedCost).toBeCloseTo(0.2, 10);
    expect(raw1.quality.axes).toStrictEqual({
      factual: 5 / 3,
      coverage: 2,
      supported: 7 / 3,
      readability: 8 / 3,
    });
    expect(raw1.quality.win).toBe(1);
    expect(raw1.quality.tie).toBe(1);
    expect(raw1.quality.loss).toBe(1);
  });

  test("judge 汇总、阻断、结论与 pairwise 精确", () => {
    const summary = fixtureSummary(2);
    expect(summary.judge).toStrictEqual({
      promptVersion: "benchmark-ab-blind-v1",
      calls: 4,
      judged: 3,
      failures: 1,
      failureRate: 0.25,
      promptTokens: 72,
      completionTokens: 38,
      reasoningTokens: 9,
      totalTokens: 110,
      estimatedCost: 0.22,
    });
    expect(summary.cost).toStrictEqual({
      pricePerKToken: 2,
      armsEstimatedCost: 0.89,
      judgeEstimatedCost: 0.22,
      totalEstimatedCost: 1.11,
    });
    expect(summary.blocking).toStrictEqual(["存在 error 轮次：1"]);
    expect(summary.verdict).toBe("blocked");
    expect(summary.questions).toHaveLength(2);
    expect(summary.questions[0]?.arms).toStrictEqual([
      {
        arm: "SAG-1",
        rounds: 2,
        passRate: 0.5,
        errorCount: 0,
        hardGateFailures: 0,
        recallAt8: 0.75,
        precisionAt8: 1,
        totalMsMean: 900,
      },
      {
        arm: "shallow-2",
        rounds: 1,
        passRate: 0,
        errorCount: 0,
        hardGateFailures: 0,
        recallAt8: 0.5,
        precisionAt8: 1,
        totalMsMean: 900,
      },
      {
        arm: "bitter-3",
        rounds: 1,
        passRate: 0,
        errorCount: 0,
        hardGateFailures: 1,
        recallAt8: 0.5,
        precisionAt8: 1,
        totalMsMean: 700,
      },
    ]);
    expect(summary.questions[1]?.arms).toStrictEqual([
      {
        arm: "SAG-1",
        rounds: 1,
        passRate: 1,
        errorCount: 0,
        hardGateFailures: 0,
        recallAt8: null,
        precisionAt8: null,
        totalMsMean: 500,
      },
      {
        arm: "shallow-2",
        rounds: 1,
        passRate: 0,
        errorCount: 1,
        hardGateFailures: 1,
        recallAt8: null,
        precisionAt8: null,
        totalMsMean: 300,
      },
      {
        arm: "bitter-3",
        rounds: 1,
        passRate: 1,
        errorCount: 0,
        hardGateFailures: 0,
        recallAt8: null,
        precisionAt8: null,
        totalMsMean: 600,
      },
    ]);
    expect(
      summary.pairwise.map((pair) => ({
        left: pair.left,
        right: pair.right,
        judged: pair.judged,
        leftWins: pair.leftWins,
        rightWins: pair.rightWins,
        ties: pair.ties,
        otherWins: pair.otherWins,
        factualDiff: pair.axes.factual.diffMean,
        coverageDiff: pair.axes.coverage.diffMean,
        supportedDiff: pair.axes.supported.diffMean,
        readabilityDiff: pair.axes.readability.diffMean,
        overallDiff: pair.overall.diffMean,
      })),
    ).toStrictEqual([
      {
        left: "SAG-1",
        right: "shallow-2",
        judged: 3,
        leftWins: 1,
        rightWins: 0,
        ties: 1,
        otherWins: 1,
        factualDiff: -2 / 3,
        coverageDiff: -1 / 3,
        supportedDiff: -2 / 3,
        readabilityDiff: -1 / 3,
        overallDiff: -1 / 2,
      },
      {
        left: "SAG-1",
        right: "bitter-3",
        judged: 3,
        leftWins: 1,
        rightWins: 1,
        ties: 1,
        otherWins: 0,
        factualDiff: -7 / 3,
        coverageDiff: -5 / 3,
        supportedDiff: -5 / 3,
        readabilityDiff: -1,
        overallDiff: -5 / 3,
      },
      {
        left: "shallow-2",
        right: "bitter-3",
        judged: 3,
        leftWins: 0,
        rightWins: 1,
        ties: 1,
        otherWins: 1,
        factualDiff: -5 / 3,
        coverageDiff: -4 / 3,
        supportedDiff: -1,
        readabilityDiff: -2 / 3,
        overallDiff: -7 / 6,
      },
    ]);
  });

  test("无 judgements 与无价格：零值、null 成本与结论排序", () => {
    const summary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: ["SAG-1", "shallow-2"],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [Q2],
      turns: [],
      judgements: [],
    });
    expect(summary.metrics.every((item) => item.passRate === 0)).toBe(true);
    expect(summary.metrics.every((item) => item.quality.winRate === 0)).toBe(true);
    expect(summary.metrics.every((item) => item.estimatedCost === null)).toBe(true);
    expect(summary.judge.failureRate).toBe(0);
    expect(summary.judge.estimatedCost).toBeNull();
    expect(summary.cost).toStrictEqual({
      pricePerKToken: null,
      armsEstimatedCost: null,
      judgeEstimatedCost: null,
      totalEstimatedCost: null,
    });
    expect(summary.pairwise[0]?.judged).toBe(0);
    expect(summary.pairwise[0]?.overall.diffMean).toBeNull();
    expect(summary.conclusion).toStrictEqual([
      "- 召回@8（高者好，仅 gold 题）：SAG-1=- > shallow-2=-",
      "- 精准@8（高者好，仅 gold 题）：SAG-1=- > shallow-2=-",
      "- 检索耗时均值 ms（低者好）：SAG-1=- > shallow-2=-",
      "- 总耗时均值 ms（低者好）：SAG-1=- > shallow-2=-",
      "- 确定性 rubric 通过率（高者好）：SAG-1=0.000 > shallow-2=0.000",
      "- 盲评四轴总均值（高者好）：SAG-1=- > shallow-2=-",
      "- 盲评胜率（高者好）：SAG-1=0.000 > shallow-2=0.000",
      "- 总 token（低者好）：SAG-1=0 > shallow-2=0",
    ]);
  });

  test("aborted 阻断文案：自定义理由与缺省理由", () => {
    const base = {
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: ["SAG-1"] as AbArm[],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [Q1],
      turns: [],
      judgements: [],
      aborted: true,
    };
    expect(summarizeAbOf({ ...base, abortReason: "自定义中止" }).blocking).toStrictEqual([
      "自定义中止",
    ]);
    expect(summarizeAbOf(base).blocking).toStrictEqual(["运行中止"]);
  });

  test("不一致的 judgeFailed/verdict 组合被质量与配对过滤", () => {
    const inconsistentFailed = judgementOf(
      "q1",
      1,
      { jia: "SAG-1", yi: "shallow-2" },
      VERDICT_BASE,
      "SAG-1",
      { prompt: 1, completion: 1, reasoning: 0 },
      true,
    );
    const inconsistentNull = judgementOf(
      "q1",
      1,
      { jia: "SAG-1", yi: "shallow-2" },
      null,
      null,
      { prompt: 1, completion: 1, reasoning: 0 },
      false,
    );
    const summary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: ["SAG-1", "shallow-2"],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [],
      turns: [],
      judgements: [inconsistentFailed, inconsistentNull],
    });
    expect(summary.judge.calls).toBe(2);
    expect(summary.judge.judged).toBe(0);
    expect(summary.judge.failures).toBe(2);
    expect(summary.metrics.every((item) => item.quality.judged === 0)).toBe(true);
    expect(summary.pairwise[0]?.judged).toBe(0);
    expect(summary.pairwise[0]?.overall.diffMean).toBeNull();
  });

  test("armBySlot 缺臂 / 缺 side / undefined 键都不抛错且被过滤", () => {
    const missingArm = judgementOf("q1", 1, { jia: "SAG-1" }, VERDICT_BASE, "SAG-1", {
      prompt: 1,
      completion: 0,
      reasoning: 0,
    });
    const missingLeft = judgementOf("q1", 1, { yi: "shallow-2" }, VERDICT_BASE, "shallow-2", {
      prompt: 1,
      completion: 0,
      reasoning: 0,
    });
    const summary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: ["SAG-1", "shallow-2"],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [],
      turns: [],
      judgements: [missingArm, missingLeft],
    });
    expect(summary.pairwise[0]?.judged).toBe(0);
    expect(summary.metrics.map((item) => item.quality.judged)).toStrictEqual([1, 1]);

    const undefinedKeyJudgement = judgementOf(
      "q1",
      1,
      { jia: "SAG-1" },
      {
        sides: { undefined: sideOf(5, 5, 5, 5), jia: sideOf(5, 5, 5, 5) },
        winner: "jia",
        why: "",
      } as unknown as BlindVerdict,
      "SAG-1",
      { prompt: 1, completion: 0, reasoning: 0 },
    );
    const undefinedKeySummary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: ["bitter-3"],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [],
      turns: [],
      judgements: [undefinedKeyJudgement],
    });
    expect(undefinedKeySummary.metrics[0]?.quality.judged).toBe(0);

    const missingSideJudgement = judgementOf(
      "q1",
      1,
      { jia: "bitter-3" },
      { sides: {}, winner: "jia", why: "" },
      "bitter-3",
      { prompt: 1, completion: 0, reasoning: 0 },
    );
    const missingSideSummary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: ["bitter-3"],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [],
      turns: [],
      judgements: [missingSideJudgement],
    });
    expect(missingSideSummary.metrics[0]?.quality.judged).toBe(0);
  });

  test("结论排序：precision 有差异时高者在前；低者好指标 null 排最后", () => {
    const turns = [
      turnRecordOf({
        question: Q1,
        round: 1,
        arm: "SAG-1",
        sample: sampleOf({ answer: "思考 [u-1][u-2]", evidenceUnitIds: ["u-1", "u-2", "u-3"] }),
      }),
      turnRecordOf({
        question: Q1,
        round: 1,
        arm: "shallow-2",
        sample: sampleOf({ answer: "思考 [u-1][u-2]", evidenceUnitIds: ["u-1", "u-2"] }),
      }),
    ];
    const precisionSummary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: ["SAG-1", "shallow-2"],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [Q1],
      turns,
      judgements: [],
    });
    expect(precisionSummary.conclusion[1]).toBe(
      "- 精准@8（高者好，仅 gold 题）：shallow-2=1.000 > SAG-1=0.667",
    );

    const nullSummary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: ["shallow-2", "SAG-1"],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [Q1],
      turns: [
        turnRecordOf({
          question: Q1,
          round: 1,
          arm: "SAG-1",
          sample: sampleOf(),
        }),
      ],
      judgements: [],
    });
    expect(nullSummary.conclusion[2]).toBe("- 检索耗时均值 ms（低者好）：SAG-1=120 > shallow-2=-");
    expect(nullSummary.conclusion[3]).toBe("- 总耗时均值 ms（低者好）：SAG-1=1000 > shallow-2=-");
  });
});

describe("abReportMarkdownOf 全文", () => {
  test("非空阻断与完整数值报告", () => {
    const report = abReportMarkdownOf(fixtureSummary(2), fixtureManifest());
    expect(report).toBe(`# Benchmark AB 三臂对照报告

- 结论：**blocked**
- 生成时刻：2026-12-23T08:00:00+08:00
- 题集：v1（v1）sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
- 臂：SAG-1 / shallow-2 / bitter-3
- 轮次：7；seed=1；repeat=2
- 模型：deepseek / deepseek-flash
- 评委：judge-x（prompt=benchmark-ab-blind-v1，judgeSelf=false）
- 环境：busy（load=1.50，并发门禁=2，空载可比=false）

## 阻断项

- 存在 error 轮次：1

## 三臂并排表

| 指标 | SAG-1 | shallow-2 | bitter-3 |
| --- | --- | --- | --- |
| 轮数 | 3 | 2 | 2 |
| error 轮数 | 0 | 1 | 0 |
| rubric 通过率 | 0.667 | 0.000 | 0.500 |
| 硬闸失败轮数 | 0 | 1 | 1 |
| expectsHitRate 均值 | 0.667 | 1.000 | 1.000 |
| citationDensity 均值 | 0.667 | 1.000 | 1.000 |
| evidenceUtilization 均值 | 0.667 | 1.000 | 0.500 |
| rubric 分数均值 | 0.778 | 0.817 | 0.750 |
| recall@8（gold 题） | 0.750 | 0.500 | 0.500 |
| precision@8（gold 题） | 1.000 | 1.000 | 1.000 |
| invalidCitations 合计 | 0 | 0 | 1 |
| citedFromEvidence 均值 | 1.000 | 1.000 | 0.500 |
| 检索调用合计 | 4 | 3 | 6 |
| 检索耗时 mean ms | 93 | 55 | 35 |
| 检索耗时 p50 ms | 100 | 80 | 40 |
| 检索耗时 p90 ms | 120 | 80 | 40 |
| totalMs mean ms | 767 | 600 | 650 |
| totalMs p50 ms | 800 | 900 | 700 |
| totalMs p90 ms | 1000 | 900 | 700 |
| 首包 mean ms | 150 | 100 | 95 |
| 模型调用合计 | 4 | 2 | 2 |
| prompt tokens 合计 | 210 | 90 | 90 |
| completion tokens 合计 | 35 | 10 | 10 |
| reasoning tokens 合计 | 6 | 0 | 0 |
| 总 tokens 合计 | 245 | 100 | 100 |
| 估算金额 | 0.4900 | 0.2000 | 0.2000 |
| 盲评 factual | 4.00 | 3.33 | 1.67 |
| 盲评 coverage | 3.67 | 3.33 | 2.00 |
| 盲评 supported | 4.00 | 3.33 | 2.33 |
| 盲评 readability | 3.67 | 3.33 | 2.67 |
| 盲评胜 / 平 / 负 | 1 / 1 / 1 | 0 / 1 / 2 | 1 / 1 / 1 |
| 盲评胜率 | 0.33 | 0.00 | 0.33 |

## 盲评

- 调用：4；有效：3；失败：1（25.0%）
- 评委 token：prompt=72 / completion=38 / reasoning=9（合计 110）
- 估算金额：臂=0.8900 / 评委=0.2200 / 合计=1.1100（price=2 /K）

| 配对（右 − 左） | 有效轮 | 左胜 | 右胜 | 平（tie） | 其它臂胜 | factual 差 [95% CI] | coverage 差 [95% CI] | supported 差 [95% CI] | readability 差 [95% CI] | 总均值差 [95% CI] |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SAG-1 → shallow-2 | 3 | 1 | 0 | 1 | 1 | -0.67 [-2.00, 1.00] | -0.33 [-1.00, 1.00] | -0.67 [-2.00, 1.00] | -0.33 [-1.00, 1.00] | -0.50 [-1.50, 1.00] |
| SAG-1 → bitter-3 | 3 | 1 | 1 | 1 | 0 | -2.33 [-3.00, -2.00] | -1.67 [-2.00, -1.00] | -1.67 [-3.00, 0.00] | -1.00 [-2.00, 1.00] | -1.67 [-2.50, -0.50] |
| shallow-2 → bitter-3 | 3 | 0 | 1 | 1 | 1 | -1.67 [-3.00, -1.00] | -1.33 [-2.00, -1.00] | -1.00 [-1.00, -1.00] | -0.67 [-1.00, 0.00] | -1.17 [-1.50, -1.00] |

## 逐题结果

| 题号 | kind | SAG-1 通过率 / recall@8 / precision@8 / totalMs | shallow-2 通过率 / recall@8 / precision@8 / totalMs | bitter-3 通过率 / recall@8 / precision@8 / totalMs |
| --- | --- | --- | --- | --- |
| q1 | fact | 0.50 / 0.750 / 1.000 / 900 | 0.00 / 0.500 / 1.000 / 900 | 0.00 / 0.500 / 1.000 / 700 |
| q2 | multi-hop | 1.00 / - / - / 500 | 0.00 / - / - / 300 | 1.00 / - / - / 600 |

## 结论

- 召回@8（高者好，仅 gold 题）：SAG-1=0.750 > shallow-2=0.500 > bitter-3=0.500
- 精准@8（高者好，仅 gold 题）：SAG-1=1.000 > shallow-2=1.000 > bitter-3=1.000
- 检索耗时均值 ms（低者好）：bitter-3=35 > shallow-2=55 > SAG-1=93
- 总耗时均值 ms（低者好）：shallow-2=600 > bitter-3=650 > SAG-1=767
- 确定性 rubric 通过率（高者好）：SAG-1=0.667 > bitter-3=0.500 > shallow-2=0.000
- 盲评四轴总均值（高者好）：SAG-1=3.83 > shallow-2=3.33 > bitter-3=2.17
- 盲评胜率（高者好）：SAG-1=0.333 > bitter-3=0.333 > shallow-2=0.000
- 总 token（低者好）：shallow-2=100 > bitter-3=100 > SAG-1=245

## 口径

- 召回 / 精准只在有 gold 的题上统计：取 evidenceUnitIds 前 8 条与 goldUnitIds 比较；无 gold 的题记空、不进均值。
- 检索耗时：SAG-1 / shallow-2 计 sag_search / sag_search_by_llm 调用耗时（trace.durationMs），bitter-3 计 raw_search / raw_read / raw_query 工具耗时；不含模型生成。
- 盲评：同题每轮三臂答案按 seed 随机成甲乙丙，评委只看匿名答案与引用正文；评委模型不得等于被测模型；甲/乙/丙映射由 seed 决定。
- 配对差 CI：bootstrap 2000 次、种子化复现（复用 format-stats.ts 的 pairedSummaryOf）；差值 = 右 − 左。
- 本对照实验不设基线阈值阻断；有 error 轮次或运行中止才记 blocked。
`);
  });

  test("空阻断 / 空配置 / 缺 metric 时回落", () => {
    const summary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: ["SAG-1", "shallow-2"],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [Q2],
      turns: [],
      judgements: [],
    });
    const manifest = fixtureManifest({
      arms: ["SAG-1", "shallow-2"],
      config: {
        provider: null,
        model: null,
        thinkingLevel: "off",
        judgeModel: null,
        judgePromptVersion: "benchmark-ab-blind-v1",
        judgeSelf: false,
      },
      judge: {
        enabled: true,
        model: null,
        promptVersion: "benchmark-ab-blind-v1",
        self: false,
      },
      hardLimit: { maxTokens: 10, pricePerKToken: null },
    });
    const report = abReportMarkdownOf(summary, manifest);
    expect(report).toBe(`# Benchmark AB 三臂对照报告

- 结论：**pass**
- 生成时刻：2026-12-23T08:00:00+08:00
- 题集：v1（v1）sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
- 臂：SAG-1 / shallow-2
- 轮次：0；seed=1；repeat=1
- 模型：- / -
- 评委：-（prompt=benchmark-ab-blind-v1，judgeSelf=false）
- 环境：busy（load=1.50，并发门禁=2，空载可比=false）

## 阻断项

无

## 三臂并排表

| 指标 | SAG-1 | shallow-2 |
| --- | --- | --- |
| 轮数 | 0 | 0 |
| error 轮数 | 0 | 0 |
| rubric 通过率 | 0.000 | 0.000 |
| 硬闸失败轮数 | 0 | 0 |
| expectsHitRate 均值 | - | - |
| citationDensity 均值 | - | - |
| evidenceUtilization 均值 | - | - |
| rubric 分数均值 | - | - |
| recall@8（gold 题） | - | - |
| precision@8（gold 题） | - | - |
| invalidCitations 合计 | 0 | 0 |
| citedFromEvidence 均值 | - | - |
| 检索调用合计 | 0 | 0 |
| 检索耗时 mean ms | - | - |
| 检索耗时 p50 ms | - | - |
| 检索耗时 p90 ms | - | - |
| totalMs mean ms | - | - |
| totalMs p50 ms | - | - |
| totalMs p90 ms | - | - |
| 首包 mean ms | - | - |
| 模型调用合计 | 0 | 0 |
| prompt tokens 合计 | 0 | 0 |
| completion tokens 合计 | 0 | 0 |
| reasoning tokens 合计 | 0 | 0 |
| 总 tokens 合计 | 0 | 0 |
| 估算金额 | - | - |
| 盲评 factual | 0.00 | 0.00 |
| 盲评 coverage | 0.00 | 0.00 |
| 盲评 supported | 0.00 | 0.00 |
| 盲评 readability | 0.00 | 0.00 |
| 盲评胜 / 平 / 负 | 0 / 0 / 0 | 0 / 0 / 0 |
| 盲评胜率 | 0.00 | 0.00 |

## 盲评

- 调用：0；有效：0；失败：0（0.0%）
- 评委 token：prompt=0 / completion=0 / reasoning=0（合计 0）
- 估算金额：臂=- / 评委=- / 合计=-（price=- /K）

| 配对（右 − 左） | 有效轮 | 左胜 | 右胜 | 平（tie） | 其它臂胜 | factual 差 [95% CI] | coverage 差 [95% CI] | supported 差 [95% CI] | readability 差 [95% CI] | 总均值差 [95% CI] |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SAG-1 → shallow-2 | 0 | 0 | 0 | 0 | 0 | - [-, -] | - [-, -] | - [-, -] | - [-, -] | - [-, -] |

## 逐题结果

| 题号 | kind | SAG-1 通过率 / recall@8 / precision@8 / totalMs | shallow-2 通过率 / recall@8 / precision@8 / totalMs |
| --- | --- | --- | --- |
| q2 | multi-hop | 0.00 / - / - / - | 0.00 / - / - / - |

## 结论

- 召回@8（高者好，仅 gold 题）：SAG-1=- > shallow-2=-
- 精准@8（高者好，仅 gold 题）：SAG-1=- > shallow-2=-
- 检索耗时均值 ms（低者好）：SAG-1=- > shallow-2=-
- 总耗时均值 ms（低者好）：SAG-1=- > shallow-2=-
- 确定性 rubric 通过率（高者好）：SAG-1=0.000 > shallow-2=0.000
- 盲评四轴总均值（高者好）：SAG-1=- > shallow-2=-
- 盲评胜率（高者好）：SAG-1=0.000 > shallow-2=0.000
- 总 token（低者好）：SAG-1=0 > shallow-2=0

## 口径

- 召回 / 精准只在有 gold 的题上统计：取 evidenceUnitIds 前 8 条与 goldUnitIds 比较；无 gold 的题记空、不进均值。
- 检索耗时：SAG-1 / shallow-2 计 sag_search / sag_search_by_llm 调用耗时（trace.durationMs），bitter-3 计 raw_search / raw_read / raw_query 工具耗时；不含模型生成。
- 盲评：同题每轮三臂答案按 seed 随机成甲乙丙，评委只看匿名答案与引用正文；评委模型不得等于被测模型；甲/乙/丙映射由 seed 决定。
- 配对差 CI：bootstrap 2000 次、种子化复现（复用 format-stats.ts 的 pairedSummaryOf）；差值 = 右 − 左。
- 本对照实验不设基线阈值阻断；有 error 轮次或运行中止才记 blocked。
`);
  });
});
