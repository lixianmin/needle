/**
 * `scripts/eval/benchmark.ts` 的离线用例：参数、v0 题集与 manifest 校验、题序、汇总、
 * 基线与阈值判定、max-tokens 中止、dry-run 与入口退出码。全部用假数据，不联网、不读库。
 */
import { describe, expect, test } from "bun:test";

import {
  type BaselineFile,
  type BenchmarkQuestion,
  type BenchmarkTurnSample,
  collectBenchmarkOf,
  type CollectRequest,
  DEFAULT_MAX_TOKENS,
  deprecatedNoticeOf,
  evaluateAgainstBaseline,
  loadBaselineFile,
  loadSuite,
  main,
  orderedQuestionsOf,
  parseArgs,
  type PublicMainDeps,
  summarizeBenchmarkOf,
  turnRecordOf,
} from "./benchmark.ts";

const QUESTION: BenchmarkQuestion = {
  id: "q1",
  version: "v0",
  bookId: "b-1",
  scope: { kind: "book" },
  kind: "fact",
  text: "问题一？",
  expects: ["思考", "行动"],
  answerType: "short",
  answerable: true,
  mustCite: true,
  goldUnitIds: [],
  costBudget: 12000,
  source: "existing",
  sourceRef: "test",
};

const QUESTION_2: BenchmarkQuestion = {
  ...QUESTION,
  id: "q2",
  text: "问题二？",
  expects: ["观察"],
};

const GOOD_ANSWER = "思考之后行动，最后观察结果 [u-1]。";
const GOOD_SAMPLE: BenchmarkTurnSample = {
  answer: GOOD_ANSWER,
  evidenceUnitIds: ["u-1"],
  promptTokens: 100,
  completionTokens: 20,
  reasoningTokens: 5,
  totalMs: 1000,
  formatValid: true,
};

function fakeQuestion(id: string): BenchmarkQuestion {
  return { ...QUESTION, id };
}

function summaryFor(
  turns: ReturnType<typeof turnRecordOf>[],
  questions: readonly BenchmarkQuestion[] = [QUESTION],
  repeat = 1,
) {
  return summarizeBenchmarkOf({
    suite: "v0",
    version: "v0",
    sha256: "a".repeat(64),
    seed: 1,
    repeat,
    createdAt: "2026-12-23T08:00:00+08:00",
    questions,
    turns,
  });
}

function baselineFrom(summary: ReturnType<typeof summaryFor>): BaselineFile {
  return {
    suite: summary.suite,
    version: summary.version,
    sha256: summary.sha256,
    repeat: summary.repeat,
    seed: summary.seed,
    config: {
      provider: "deepseek",
      model: "deepseek-flash",
      thinkingLevel: "off",
      searchPlan: "shallow-2",
      judgeModel: "jev-1.14",
    },
    corpus: { books: [{ bookId: "b-1", fileHash: "hash", unitCount: 10, lastUnitId: "u-10" }] },
    createdAt: summary.createdAt,
    gitSha: "deadbeef",
    metrics: { ...summary.metrics },
    questions: summary.questions.map((question) => ({
      id: question.id,
      kind: question.kind,
      pass: question.pass,
      rounds: question.rounds,
      passedRounds: question.passedRounds,
      failedRounds: question.failedRounds,
      expectsHitRate: question.expectsHitRate,
      citationDensity: question.citationDensity,
      evidenceUtilization: question.evidenceUtilization,
      totalTokensMean: question.totalTokensMean,
      totalMsP50: question.totalMsP50,
      totalMsP90: question.totalMsP90,
    })),
  };
}

describe("parseArgs", () => {
  test("缺省值与显式参数", () => {
    expect(parseArgs(["--suite", "v0", "--repeat", "3", "--seed", "1"])).toStrictEqual({
      suite: "v0",
      repeat: 3,
      seed: 1,
      go: false,
      maxTokens: DEFAULT_MAX_TOKENS,
    });

    expect(
      parseArgs([
        "--suite",
        "v0",
        "--repeat=2",
        "--seed=7",
        "--go",
        "--baseline",
        "base.json",
        "--max-tokens=1000",
        "--price",
        "2.5",
      ]),
    ).toStrictEqual({
      suite: "v0",
      repeat: 2,
      seed: 7,
      go: true,
      maxTokens: 1000,
      baseline: "base.json",
      pricePerKToken: 2.5,
    });
  });

  test("非法参数抛错", () => {
    expect(() => parseArgs(["--repeat", "0"])).toThrow(/repeat/);
    expect(() => parseArgs(["--seed", "-1"])).toThrow(/seed/);
    expect(() => parseArgs(["--max-tokens", "0"])).toThrow(/max-tokens/);
    expect(() => parseArgs(["--price", "abc"])).toThrow(/price/);
    expect(() => parseArgs(["--baseline"])).toThrow(/baseline/);
  });
});

describe("v0 题集与 manifest", () => {
  test("加载 12 题（含 2 负例）并校验 sha256", async () => {
    const suite = await loadSuite("v0");
    expect(suite.version).toBe("v0");
    expect(suite.questions).toHaveLength(12);
    expect(suite.questions.filter((question) => question.kind === "negative")).toHaveLength(2);
    expect(suite.questions.filter((question) => !question.answerable)).toHaveLength(2);
    expect(suite.sha256).toMatch(/^[0-9a-f]{64}$/u);
    for (const question of suite.questions) {
      expect(question.version).toBe("v0");
      expect(question.expects.length).toBeGreaterThan(0);
      expect(question.costBudget).toBe(12000);
      expect(question.sourceRef).not.toBe("");
    }
  });

  test("不存在的版本报错", async () => {
    await expect(loadSuite("v9")).rejects.toThrow(/v9/);
  });

  test("deprecated 标记从 manifest 透传到 LoadedSuite", async () => {
    const suite = await loadSuite("v0");
    expect(suite.deprecated).toBe(true);
    expect(suite.deprecatedAt).toBe("2026-12-23");
    expect(suite.deprecatedReason).toBe("自建数据集不再用于 benchmark，改用公开集");
  });

  test("deprecatedNoticeOf 覆盖未弃用、缺省字段与完整提示", () => {
    const base = {
      suite: "v0",
      version: "v0",
      file: "q.jsonl",
      sha256: "a".repeat(64),
      questions: [],
    };
    expect(deprecatedNoticeOf(base)).toBeNull();
    expect(deprecatedNoticeOf({ ...base, deprecated: false })).toBeNull();
    expect(deprecatedNoticeOf({ ...base, deprecated: true })).toBe(
      "警告：题集 v0 已弃用；仍可显式运行供历史复现，评测请改用公开集。\n",
    );
    expect(
      deprecatedNoticeOf({
        ...base,
        deprecated: true,
        deprecatedAt: "2026-12-23",
        deprecatedReason: "改用公开集",
      }),
    ).toBe(
      "警告：题集 v0 已弃用（2026-12-23）：改用公开集；仍可显式运行供历史复现，评测请改用公开集。\n",
    );
  });

  test("基线示例文件可按格式读取", async () => {
    const baseline = await loadBaselineFile("scripts/eval/baselines/benchmark/v0.example.json");
    expect(baseline.suite).toBe("v0");
    expect(baseline.sha256).toBe((await loadSuite("v0")).sha256);
    expect(baseline.questions[0]?.id).toBe("v0-Q01");
  });
});

describe("题序与采集", () => {
  test("同一种子的题序可复现且不丢题", () => {
    const questions = Array.from({ length: 6 }, (_, index) => fakeQuestion(`q${String(index)}`));
    const first = orderedQuestionsOf(questions, 1).map((question) => question.id);
    const second = orderedQuestionsOf(questions, 1).map((question) => question.id);
    expect(first).toStrictEqual(second);
    expect([...first].sort()).toStrictEqual(questions.map((question) => question.id).sort());
  });

  test("超过 --max-tokens 硬上限即中止并保留已跑轮次", async () => {
    let calls = 0;
    const result = await collectBenchmarkOf({
      questions: [QUESTION, QUESTION_2],
      repeat: 2,
      seed: 1,
      maxTokens: 15,
      runTurn: async () => {
        calls += 1;
        return { ...GOOD_SAMPLE, promptTokens: 8, completionTokens: 2 };
      },
    });

    expect(result.aborted).toBe(true);
    expect(result.abortReason).toContain("max-tokens");
    expect(result.totalTokens).toBeGreaterThan(15);
    expect(result.turns).toHaveLength(2);
    expect(calls).toBe(2);
  });

  test("未超上限时跑满题数 × 轮数", async () => {
    const result = await collectBenchmarkOf({
      questions: [QUESTION, QUESTION_2],
      repeat: 2,
      seed: 1,
      maxTokens: 100_000,
      runTurn: async () => GOOD_SAMPLE,
    });
    expect(result.aborted).toBe(false);
    expect(result.turns).toHaveLength(4);
  });
});

describe("汇总与基线阈值", () => {
  const turn = turnRecordOf(QUESTION, 1, GOOD_SAMPLE);
  const summary = summaryFor([turn]);
  const baseline = baselineFrom(summary);

  test("同基线通过，不产生阻断项", () => {
    const result = evaluateAgainstBaseline(summary, baseline, true);
    expect(result.blocking).toStrictEqual([]);
  });

  test("mustCite=false 的负例无引用也通过，引用两项不适用", () => {
    const negative: BenchmarkQuestion = {
      ...QUESTION,
      id: "neg-1",
      kind: "negative",
      answerable: false,
      mustCite: false,
      expects: ["未提及|没有提到", "无法回答"],
    };
    const record = turnRecordOf(negative, 1, {
      answer: "书中未提及该内容，无法回答。",
      evidenceUnitIds: [],
      promptTokens: 10,
      completionTokens: 5,
      totalMs: 100,
      formatValid: true,
    });
    expect(record.rubric.items.find((item) => item.name === "citation-density")?.applicable).toBe(
      false,
    );
    expect(
      record.rubric.items.find((item) => item.name === "evidence-utilization")?.applicable,
    ).toBe(false);
    expect(record.pass).toBe(true);
  });

  test("error / invalidCitations / 硬闸失败都阻断", () => {
    const errorTurn = turnRecordOf(QUESTION, 1, { ...GOOD_SAMPLE, error: "模型超时" });
    const errorSummary = summaryFor([errorTurn]);
    expect(evaluateAgainstBaseline(errorSummary, baseline, true).blocking.length).toBeGreaterThan(
      0,
    );

    const halluTurn = turnRecordOf(QUESTION, 1, {
      ...GOOD_SAMPLE,
      answer: "思考并行动 [u-999]。",
      evidenceUnitIds: ["u-1"],
    });
    const halluSummary = summaryFor([halluTurn]);
    expect(halluSummary.metrics.invalidCitations).toBe(1);
    expect(evaluateAgainstBaseline(halluSummary, baseline, true).blocking.join(" ")).toContain(
      "invalidCitations",
    );
  });

  test("expectsHitRate 或 citationDensity 下降 > 0.05 阻断", () => {
    const expectations = { ...baseline.metrics, expectsHitRate: 1 };
    const lowExpects = {
      ...summary,
      metrics: { ...summary.metrics, expectsHitRate: 0.9 },
    };
    expect(
      evaluateAgainstBaseline(
        lowExpects,
        { ...baseline, metrics: expectations },
        true,
      ).blocking.join(" "),
    ).toContain("expectsHitRate");

    const densityBase = { ...baseline.metrics, citationDensity: 1 };
    const lowDensity = {
      ...summary,
      metrics: { ...summary.metrics, citationDensity: 0.9 },
    };
    expect(
      evaluateAgainstBaseline(
        lowDensity,
        { ...baseline, metrics: densityBase },
        true,
      ).blocking.join(" "),
    ).toContain("citationDensity");
  });

  test("token 均值超基线 1.15 倍阻断；延迟只在空载阻断", () => {
    const heavy = {
      ...summary,
      metrics: { ...summary.metrics, totalTokensMean: baseline.metrics.totalTokensMean * 1.2 },
    };
    expect(evaluateAgainstBaseline(heavy, baseline, true).blocking.join(" ")).toContain(
      "totalTokens",
    );

    const slow = {
      ...summary,
      metrics: {
        ...summary.metrics,
        totalMsP50: (baseline.metrics.totalMsP50 ?? 0) * 1.3,
        totalMsP90: (baseline.metrics.totalMsP90 ?? 0) * 1.3,
      },
    };
    expect(evaluateAgainstBaseline(slow, baseline, true).blocking.join(" ")).toContain("totalMs");
    expect(evaluateAgainstBaseline(slow, baseline, false).blocking).toStrictEqual([]);
  });

  test("某题从通过变为多数轮失败阻断", () => {
    const turns3 = [1, 2, 3].map((round) =>
      turnRecordOf(
        QUESTION,
        round,
        round <= 2 ? { ...GOOD_SAMPLE, answer: "没有命中 [u-1]。" } : GOOD_SAMPLE,
      ),
    );
    const summary3 = summaryFor(turns3, [QUESTION], 3);
    expect(summary3.questions[0]?.pass).toBe(false);
    const baseline3: BaselineFile = {
      ...baseline,
      repeat: 3,
      metrics: { ...baseline.metrics, turns: 3, passRate: 1 },
      questions: [
        {
          ...baseline.questions[0]!,
          rounds: 3,
          passedRounds: 3,
          failedRounds: 0,
          pass: true,
        },
      ],
    };
    expect(evaluateAgainstBaseline(summary3, baseline3, true).blocking.join(" ")).toContain("q1");
  });
});

describe("main 入口", () => {
  const suite = {
    suite: "v0",
    version: "v0",
    file: "questions.jsonl",
    sha256: "a".repeat(64),
    questions: [
      QUESTION,
      QUESTION_2,
      { ...QUESTION, id: "q3", kind: "negative" as const, answerable: false },
      { ...QUESTION, id: "q4" },
      { ...QUESTION, id: "q5" },
      { ...QUESTION, id: "q6" },
      { ...QUESTION, id: "q7" },
      { ...QUESTION, id: "q8" },
      { ...QUESTION, id: "q9" },
      { ...QUESTION, id: "q10" },
      { ...QUESTION, id: "q11" },
      { ...QUESTION, id: "q12" },
    ],
  };

  const config = {
    provider: "deepseek",
    model: "deepseek-flash",
    thinkingLevel: "off",
    searchPlan: "shallow-2" as const,
    judgeModel: "jev-1.14",
  };
  const corpus = {
    books: [{ bookId: "b-1", fileHash: "hash", unitCount: 10, lastUnitId: "u-10" }],
  };
  const env = {
    uptimeSeconds: 100,
    loadavg: 1,
    concurrentGates: 0,
    state: "idle" as const,
    emptyLoad: true,
  };

  function baselineOf(overrides: Partial<BaselineFile> = {}): BaselineFile {
    const baseline: BaselineFile = {
      suite: "v0",
      version: "v0",
      sha256: "a".repeat(64),
      repeat: 1,
      seed: 1,
      config,
      corpus,
      createdAt: "2026-12-23T08:00:00+08:00",
      gitSha: "deadbeef",
      metrics: {
        turns: 12,
        passRate: 1,
        errorTurns: 0,
        hardGateFailures: 0,
        invalidCitations: 0,
        expectsHitRate: 1,
        citationDensity: 1,
        evidenceUtilization: 1,
        totalTokensMean: 120,
        totalTokensSum: 1440,
        totalMsMean: 1000,
        totalMsP50: 1000,
        totalMsP90: 1000,
        recallAt8: null,
      },
      questions: suite.questions.map((question) => ({
        id: question.id,
        kind: question.kind,
        pass: true,
        rounds: 1,
        passedRounds: 1,
        failedRounds: 0,
        expectsHitRate: 1,
        citationDensity: 1,
        evidenceUtilization: 1,
        totalTokensMean: 120,
        totalMsP50: 1000,
        totalMsP90: 1000,
      })),
    };
    return { ...baseline, ...overrides };
  }

  function depsOf(overrides: Partial<PublicMainDeps> = {}) {
    const written = new Map<string, string>();
    const output: string[] = [];
    let collected = 0;
    let prepared = 0;
    const deps: PublicMainDeps = {
      write: (text) => output.push(text),
      writeError: (text) => output.push(text),
      loadSuite: async () => suite,
      loadBaseline: async () => {
        throw new Error("not used");
      },
      prepareCorpus: async () => {
        prepared += 1;
        return corpus;
      },
      collect: async (request: CollectRequest) => {
        collected += 1;
        return {
          turns: request.questions.map((question) => turnRecordOf(question, 1, GOOD_SAMPLE)),
          totalTokens: request.questions.length * 120,
          aborted: false,
          corpus: request.corpus ?? corpus,
        };
      },
      writeFile: async (path, text) => {
        written.set(path, text);
      },
      now: () => new Date("2026-12-23T00:00:00.000Z"),
      configOf: () => config,
      envOf: () => env,
      gitOf: () => ({ sha: "deadbeef", dirty: false }),
      checkReady: () => null,
      ...overrides,
    };
    return {
      deps,
      written,
      output,
      collected: () => collected,
      prepared: () => prepared,
    };
  }

  test("加载 deprecated 题集给出提示且仍可 dry-run", async () => {
    const world = depsOf({
      loadSuite: async () => ({
        ...suite,
        deprecated: true,
        deprecatedAt: "2026-12-23",
        deprecatedReason: "自建数据集不再用于 benchmark，改用公开集",
      }),
    });
    const code = await main(["--suite", "v0", "--repeat", "1", "--seed", "1"], world.deps);
    expect(code).toBe(0);
    expect(world.output.join("")).toContain(
      "警告：题集 v0 已弃用（2026-12-23）：自建数据集不再用于 benchmark，改用公开集",
    );
  });

  test("dry-run 打印估算并退出 0，不采集", async () => {
    const world = depsOf();
    const code = await main(["--suite", "v0", "--repeat", "3", "--seed", "1"], world.deps);
    expect(code).toBe(0);
    expect(world.collected()).toBe(0);
    expect(world.output.join("")).toContain("12 题");
    expect(world.output.join("")).toContain("36 轮");
    expect(world.output.join("")).toContain("估算");
  });

  test("--go 通过：写四个产物，退出 0", async () => {
    const world = depsOf();
    const code = await main(["--suite", "v0", "--repeat", "1", "--seed", "1", "--go"], world.deps);
    expect(code).toBe(0);
    expect(world.collected()).toBe(1);
    const paths = [...world.written.keys()];
    expect(paths.some((path) => path.endsWith("/manifest.json"))).toBe(true);
    expect(paths.some((path) => path.endsWith("/turns.jsonl"))).toBe(true);
    expect(paths.some((path) => path.endsWith("/summary.json"))).toBe(true);
    expect(paths.some((path) => path.endsWith("/report.md"))).toBe(true);
    const turnsPath = paths.find((path) => path.endsWith("/turns.jsonl"))!;
    expect(world.written.get(turnsPath)!.trim().split("\n")).toHaveLength(12);
  });

  test("--go 触发阻断：退出 1", async () => {
    const world = depsOf({
      collect: async (request) => ({
        turns: request.questions.map((question) =>
          turnRecordOf(question, 1, { ...GOOD_SAMPLE, error: "模型超时" }),
        ),
        totalTokens: 120,
        aborted: false,
        corpus,
      }),
    });
    const code = await main(["--suite", "v0", "--repeat", "1", "--seed", "1", "--go"], world.deps);
    expect(code).toBe(1);
  });

  test("缺 key / 基线不兼容 / 参数错误：退出 2", async () => {
    const missingKey = depsOf({ checkReady: () => "没有配置 LLM" });
    expect(
      await main(["--suite", "v0", "--repeat", "1", "--seed", "1", "--go"], missingKey.deps),
    ).toBe(2);
    expect(missingKey.collected()).toBe(0);

    const badArgs = depsOf();
    expect(await main(["--suite", "v0", "--repeat", "0"], badArgs.deps)).toBe(2);

    const incompatible = depsOf({
      loadBaseline: async () => baselineOf({ sha256: "b".repeat(64) }),
    });
    expect(
      await main(
        ["--suite", "v0", "--repeat", "1", "--seed", "1", "--go", "--baseline", "base.json"],
        incompatible.deps,
      ),
    ).toBe(2);
    expect(incompatible.collected()).toBe(0);
    expect(incompatible.prepared()).toBe(0);
  });

  test("--baseline 语料指纹不兼容：跑题前退出 2", async () => {
    const corpusMismatch = baselineOf({
      corpus: { books: [{ bookId: "b-1", fileHash: "other", unitCount: 10, lastUnitId: "u-10" }] },
    });
    const world = depsOf({ loadBaseline: async () => corpusMismatch });
    const code = await main(
      ["--suite", "v0", "--repeat", "1", "--seed", "1", "--go", "--baseline", "base.json"],
      world.deps,
    );
    expect(code).toBe(2);
    expect(world.prepared()).toBe(1);
    expect(world.collected()).toBe(0);
    expect(world.output.join("")).toContain("语料指纹");
  });

  test("--baseline 通过：diffs 落盘并展示在 report.md", async () => {
    const world = depsOf({ loadBaseline: async () => baselineOf() });
    const code = await main(
      ["--suite", "v0", "--repeat", "1", "--seed", "1", "--go", "--baseline", "base.json"],
      world.deps,
    );
    expect(code).toBe(0);
    const paths = [...world.written.keys()];
    const summaryPath = paths.find((path) => path.endsWith("/summary.json"))!;
    const reportPath = paths.find((path) => path.endsWith("/report.md"))!;
    const summary = JSON.parse(world.written.get(summaryPath)!) as {
      diffs: Record<string, number | null>;
      baseline?: { path: string; compatible: boolean };
    };
    expect(summary.diffs).toStrictEqual({
      expectsHitRate: 0,
      citationDensity: 0,
      evidenceUtilization: 0,
      totalTokensMean: 0,
      totalMsP50: 0,
      totalMsP90: 0,
    });
    expect(summary.baseline).toMatchObject({ path: "base.json", compatible: true });
    const report = world.written.get(reportPath)!;
    expect(report).toContain("与基线的差值");
    expect(report).toContain("expectsHitRate");
  });
});
