/**
 * `scripts/eval/benchmark.ts` 的补充用例：校验错误、基线解析、报告全文与入口边界。
 * 全部离线，不联网、不读库、不花钱。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { viper } from "../../app/viper.ts";
import {
  type BaselineFile,
  baselineIncompatibilityOf,
  type BenchmarkQuestion,
  type BenchmarkSummary,
  type BenchmarkTurnSample,
  collectBenchmarkOf,
  type CollectRequest,
  configFromViper,
  DATASET_MANIFEST_PATH,
  DEFAULT_MAX_TOKENS,
  defaultMainDeps,
  envInfoOf,
  estimateOf,
  evaluateAgainstBaseline,
  gitInfoOf,
  loadBaselineFile,
  loadSuite,
  main,
  orderedQuestionsOf,
  parseArgs,
  parseBaselineText,
  parseQuestionsJsonl,
  type PublicMainDeps,
  readyErrorOf,
  sha256Of,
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

const QUESTION_2: BenchmarkQuestion = { ...QUESTION, id: "q2", text: "问题二？" };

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

const CONFIG = {
  provider: "deepseek",
  model: "deepseek-flash",
  thinkingLevel: "off",
  searchPlan: "shallow-2" as const,
  judgeModel: "jev-1.14",
};

const CORPUS = {
  books: [{ bookId: "b-1", fileHash: "hash", unitCount: 10, lastUnitId: "u-10" }],
};

const RAW_QUESTION = {
  id: "q1",
  version: "v0",
  bookId: "b-1",
  scope: { kind: "book" },
  kind: "fact",
  text: "问题一？",
  expects: ["思考"],
  answerType: "short",
  answerable: true,
  mustCite: true,
  goldUnitIds: ["u-1"],
  costBudget: 12000,
  source: "existing",
  sourceRef: "test",
};

const tempDirs: string[] = [];

function tempRoot(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "benchmark-extra-"));
  tempDirs.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }

  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function summaryOf(
  turns = [turnRecordOf(QUESTION, 1, GOOD_SAMPLE)],
  questions: readonly BenchmarkQuestion[] = [QUESTION],
  repeat = 1,
): BenchmarkSummary {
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

function baselineFrom(summary: BenchmarkSummary): BaselineFile {
  return {
    suite: summary.suite,
    version: summary.version,
    sha256: summary.sha256,
    repeat: summary.repeat,
    seed: summary.seed,
    config: { ...CONFIG },
    corpus: { books: [{ ...CORPUS.books[0]! }] },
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

function validBaselineData(): BaselineFile {
  return {
    suite: "v0",
    version: "v0",
    sha256: "a".repeat(64),
    repeat: 1,
    seed: 0,
    config: {
      provider: "deepseek",
      model: "deepseek-flash",
      thinkingLevel: "off",
      searchPlan: "shallow-2",
      judgeModel: "jev-1.14",
    },
    corpus: {
      books: [{ bookId: "b-1", fileHash: "hash", unitCount: 10, lastUnitId: "u-10" }],
    },
    createdAt: "2026-12-23T08:00:00+08:00",
    gitSha: "deadbeef",
    metrics: {
      turns: 1,
      passRate: 1,
      errorTurns: 0,
      hardGateFailures: 0,
      invalidCitations: 0,
      expectsHitRate: 1,
      citationDensity: 1,
      evidenceUtilization: 1,
      totalTokensMean: 120,
      totalTokensSum: 120,
      totalMsMean: 1000,
      totalMsP50: 1000,
      totalMsP90: 1000,
      recallAt8: 0.5,
    },
    questions: (["fact", "multi-hop", "concept", "negative"] as const).map((kind, index) => ({
      id: `q${String(index)}`,
      kind,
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
}

describe("parseArgs 的缺省、边界与报错原文", () => {
  test("空 argv 用全部缺省值", () => {
    const args = parseArgs([]);
    expect(args).toStrictEqual({
      suite: "v0",
      repeat: 3,
      seed: 1,
      go: false,
      maxTokens: DEFAULT_MAX_TOKENS,
    });
  });

  test("flag 缺值 / 空值 / 以 -- 开头的值都按需值报错", () => {
    expect(() => parseArgs(["--suite", "--go"])).toThrow("--suite 需要一个值");
    expect(() => parseArgs(["--suite="])).toThrow("--suite 需要一个值");
    expect(() => parseArgs(["--repeat="])).toThrow("--repeat 需要一个值");
    expect(parseArgs(["--suite", "foo--"]).suite).toBe("foo--");
  });

  test("--price 接受 0，拒绝负数并给出原文", () => {
    expect(parseArgs(["--price", "0"]).pricePerKToken).toBe(0);
    expect(() => parseArgs(["--price", "-1"])).toThrow('--price 要是 ≥0 的数字，收到 "-1"');
  });

  test("int 参数上界与非法值报错原文", () => {
    expect(() => parseArgs(["--repeat", "1.5"])).toThrow("--repeat 要是 ≥1 的整数");
    expect(() => parseArgs(["--seed", "1.5"])).toThrow("--seed 要是 ≥0 的整数");
  });
});

describe("题集解析与校验覆盖每个字段", () => {
  test("合法 JSONL 保留所有字段，忽略空白行与 CRLF", () => {
    const text = `\r\n  \n${JSON.stringify(RAW_QUESTION)}\n`;
    expect(parseQuestionsJsonl(text)).toStrictEqual([RAW_QUESTION as unknown as BenchmarkQuestion]);
  });

  test("空输入与非对象行给出准确错误", () => {
    expect(() => parseQuestionsJsonl(" \n\t\n")).toThrow("题集为空");
    for (const line of ["null", "[]", "123", '"x"']) {
      expect(() => parseQuestionsJsonl(line)).toThrow("题集第 1 行不是对象");
    }
  });

  test("非法 JSON 带行号与 cause", () => {
    let caught: unknown;
    try {
      parseQuestionsJsonl(`${JSON.stringify(RAW_QUESTION)}\n{`);
    } catch (cause) {
      caught = cause;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/^题集第 2 行不是合法 JSON：/);
    expect((caught as Error).cause).toBeInstanceOf(SyntaxError);
  });

  test("重复 id 报错原文", () => {
    const line = JSON.stringify(RAW_QUESTION);
    expect(() => parseQuestionsJsonl(`${line}\n${line}`)).toThrow("题集 id 重复：q1");
  });

  test("每个字段非法都抛字段缺失或类型不对", () => {
    const cases: readonly Record<string, unknown>[] = [
      { ...RAW_QUESTION, id: 1 },
      { ...RAW_QUESTION, version: 1 },
      { ...RAW_QUESTION, bookId: 1 },
      { ...RAW_QUESTION, scope: null },
      { ...RAW_QUESTION, scope: [] },
      { ...RAW_QUESTION, scope: { kind: "chapter" } },
      { ...RAW_QUESTION, kind: 1 },
      { ...RAW_QUESTION, kind: "bogus" },
      { ...RAW_QUESTION, text: 1 },
      { ...RAW_QUESTION, expects: "思考" },
      { ...RAW_QUESTION, expects: ["思考", 1] },
      { ...RAW_QUESTION, expects: ["思考", ""] },
      { ...RAW_QUESTION, expects: ["思考", "   "] },
      { ...RAW_QUESTION, answerType: 1 },
      { ...RAW_QUESTION, answerable: "yes" },
      { ...RAW_QUESTION, mustCite: "yes" },
      { ...RAW_QUESTION, goldUnitIds: "u-1" },
      { ...RAW_QUESTION, goldUnitIds: ["u-1", 1] },
      { ...RAW_QUESTION, costBudget: "12000" },
      { ...RAW_QUESTION, costBudget: 0 },
      { ...RAW_QUESTION, costBudget: -1 },
      { ...RAW_QUESTION, source: 1 },
      { ...RAW_QUESTION, sourceRef: 1 },
    ];
    for (const raw of cases) {
      expect(() => parseQuestionsJsonl(JSON.stringify(raw))).toThrow(
        "题集第 1 行字段缺失或类型不对",
      );
    }

    const infinite = JSON.stringify(RAW_QUESTION).replace(
      '"costBudget":12000',
      '"costBudget":1e999',
    );
    expect(() => parseQuestionsJsonl(infinite)).toThrow("题集第 1 行字段缺失或类型不对");
  });
});

describe("loadSuite 与 manifest 校验", () => {
  const qText = `${JSON.stringify(RAW_QUESTION)}\n`;

  function manifestOf(entry: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
    return JSON.stringify({
      current: "v0",
      versions: { v0: { ...validManifestEntry(qText), ...entry } },
      ...extra,
    });
  }

  function validManifestEntry(text: string): Record<string, unknown> {
    return {
      file: "q.jsonl",
      sha256: sha256Of(text),
      createdAt: "2026-12-23T08:00:00+08:00",
      source: "test",
      questions: 1,
      baselineUsable: true,
    };
  }

  test("sha256Of 是标准十六进制摘要", () => {
    expect(sha256Of("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("合法 manifest 成功返回题集", async () => {
    const root = tempRoot({
      [DATASET_MANIFEST_PATH]: manifestOf({}),
      "q.jsonl": qText,
    });
    const suite = await loadSuite("v0", root);
    expect(suite).toStrictEqual({
      suite: "v0",
      version: "v0",
      file: "q.jsonl",
      sha256: sha256Of(qText),
      questions: [RAW_QUESTION as unknown as BenchmarkQuestion],
    });
  });

  test("manifest 的 deprecated 字段透传到 LoadedSuite", async () => {
    const root = tempRoot({
      [DATASET_MANIFEST_PATH]: manifestOf({
        deprecated: true,
        deprecatedAt: "2026-12-23",
        deprecatedReason: "改用公开集",
      }),
      "q.jsonl": qText,
    });
    const suite = await loadSuite("v0", root);
    expect(suite).toStrictEqual({
      suite: "v0",
      version: "v0",
      file: "q.jsonl",
      sha256: sha256Of(qText),
      questions: [RAW_QUESTION as unknown as BenchmarkQuestion],
      deprecated: true,
      deprecatedAt: "2026-12-23",
      deprecatedReason: "改用公开集",
    });
  });

  test("manifest 非 JSON / 缺 versions / 条目字段非法都给原文", async () => {
    const badJsonRoot = tempRoot({ [DATASET_MANIFEST_PATH]: "{bad" });
    await expect(loadSuite("v0", badJsonRoot)).rejects.toThrow(/^题集 manifest 不是合法 JSON：/);

    for (const content of ["null", "[]", '{"versions":null}', '{"versions":[]}']) {
      const root = tempRoot({ [DATASET_MANIFEST_PATH]: content });
      await expect(loadSuite("v0", root)).rejects.toThrow(/^题集 manifest 缺 versions$/);
    }

    for (const entry of [
      { file: 1 },
      { sha256: 1 },
      { createdAt: 1 },
      { source: 1 },
      { questions: "1" },
      { baselineUsable: "yes" },
    ]) {
      const root = tempRoot({ [DATASET_MANIFEST_PATH]: manifestOf(entry) });
      await expect(loadSuite("v0", root)).rejects.toThrow(/^题集 manifest 版本 v0 格式不对$/);
    }
  });

  test("读写失败 / sha 不一致 / 题数不一致都有准确报错与 cause", async () => {
    const missingRoot = "/nonexistent-benchmark-root-xyz";
    let caught: unknown;
    try {
      await loadSuite("v0", missingRoot);
    } catch (cause) {
      caught = cause;
    }

    expect((caught as Error).message).toMatch(/^读不到题集 manifest：/);
    expect((caught as Error).cause).toBeInstanceOf(Error);

    const missingSuiteRoot = tempRoot({
      [DATASET_MANIFEST_PATH]: manifestOf({ sha256: sha256Of("x") }),
    });
    await expect(loadSuite("v0", missingSuiteRoot)).rejects.toThrow(/^读不到题集 v0：/);

    const shaRoot = tempRoot({
      [DATASET_MANIFEST_PATH]: manifestOf({ sha256: "0".repeat(64) }),
      "q.jsonl": qText,
    });
    await expect(loadSuite("v0", shaRoot)).rejects.toThrow(
      `题集 sha256 不一致：manifest=${"0".repeat(64)} 实际=${sha256Of(qText)}（q.jsonl）`,
    );

    const countRoot = tempRoot({
      [DATASET_MANIFEST_PATH]: manifestOf({ questions: 2 }),
      "q.jsonl": qText,
    });
    await expect(loadSuite("v0", countRoot)).rejects.toThrow("题集题数不一致：manifest=2 实际=1");
  });
});

describe("估算、题序与采集", () => {
  test("estimateOf 乘算调用量与 token", () => {
    expect(estimateOf(12, 3, 1000)).toStrictEqual({
      questions: 12,
      repeat: 3,
      rounds: 36,
      estimatedCalls: 108,
      estimatedTokens: 324_000,
      maxTokens: 1000,
    });
  });

  test("Fisher–Yates 同种子给出固定题序", () => {
    const questions = Array.from({ length: 6 }, (_, index) => ({
      ...QUESTION,
      id: `q${String(index)}`,
    }));
    expect(orderedQuestionsOf(questions, 1).map((question) => question.id)).toStrictEqual([
      "q4",
      "q1",
      "q5",
      "q2",
      "q0",
      "q3",
    ]);
    expect(orderedQuestionsOf(questions, 2).map((question) => question.id)).toStrictEqual([
      "q0",
      "q2",
      "q3",
      "q5",
      "q1",
      "q4",
    ]);
  });

  test("max-tokens 前检与后检的边界、理由文字与提前停止", async () => {
    const boundary = await collectBenchmarkOf({
      questions: [QUESTION],
      repeat: 2,
      seed: 1,
      maxTokens: 10,
      runTurn: async () => ({ ...GOOD_SAMPLE, promptTokens: 8, completionTokens: 2 }),
    });
    expect(boundary.aborted).toBe(true);
    expect(boundary.turns).toHaveLength(1);
    expect(boundary.abortReason).toBe("超过 --max-tokens 硬上限（10 ≥ 10）");

    const after = await collectBenchmarkOf({
      questions: [QUESTION],
      repeat: 1,
      seed: 1,
      maxTokens: 9,
      runTurn: async () => ({ ...GOOD_SAMPLE, promptTokens: 8, completionTokens: 2 }),
    });
    expect(after.aborted).toBe(true);
    expect(after.turns).toHaveLength(1);
    expect(after.abortReason).toBe("超过 --max-tokens 硬上限（10 > 9）");

    const exact = await collectBenchmarkOf({
      questions: [QUESTION],
      repeat: 1,
      seed: 1,
      maxTokens: 10,
      runTurn: async () => ({ ...GOOD_SAMPLE, promptTokens: 8, completionTokens: 2 }),
    });
    expect(exact.aborted).toBe(false);
    expect(exact.turns).toHaveLength(1);
    expect("abortReason" in exact).toBe(false);

    const outer = await collectBenchmarkOf({
      questions: [QUESTION, QUESTION_2],
      repeat: 1,
      seed: 1,
      maxTokens: 5,
      runTurn: async () => ({ ...GOOD_SAMPLE, promptTokens: 8, completionTokens: 2 }),
    });
    expect(outer.aborted).toBe(true);
    expect(outer.turns).toHaveLength(1);
    expect(outer.abortReason).toBe("超过 --max-tokens 硬上限（10 > 5）");
  });

  test("collectBenchmarkOf 逐轮把题与轮次原样传给 runTurn", async () => {
    const calls: { readonly question: BenchmarkQuestion; readonly round: number }[] = [];
    await collectBenchmarkOf({
      questions: [QUESTION],
      repeat: 2,
      seed: 1,
      maxTokens: 100_000,
      runTurn: async (input) => {
        calls.push(input);
        return GOOD_SAMPLE;
      },
    });
    expect(calls).toStrictEqual([
      { question: QUESTION, round: 1 },
      { question: QUESTION, round: 2 },
    ]);
  });

  test("turnRecordOf 缺 formatValid 默认 true，缺省字段不产生 error 键", () => {
    const record = turnRecordOf(QUESTION, 1, {
      answer: GOOD_ANSWER,
      evidenceUnitIds: ["u-1", "u-1"],
      promptTokens: 10,
      completionTokens: 5,
      totalMs: 100,
    });
    expect(record.formatValid).toBe(true);
    expect(record.evidenceUnitIds).toStrictEqual(["u-1"]);
    expect(record.usage).toStrictEqual({
      promptTokens: 10,
      completionTokens: 5,
      reasoningTokens: 0,
      totalTokens: 15,
    });
    expect("error" in record).toBe(false);
    expect(record.pass).toBe(true);

    const withError = turnRecordOf(QUESTION, 1, { ...GOOD_SAMPLE, error: "boom" });
    expect("error" in withError).toBe(true);
  });

  test("summarizeBenchmarkOf 的中止阻断与 pass/blocked 判定", () => {
    const aborted = summarizeBenchmarkOf({
      suite: "v0",
      version: "v0",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [QUESTION],
      turns: [],
      aborted: true,
    });
    expect(aborted.blocking).toStrictEqual(["运行中止"]);
    expect(aborted.verdict).toBe("blocked");
    expect(aborted.metrics.passRate).toBe(0);
    expect(aborted.metrics.totalTokensMean).toBe(0);

    const passed = summaryOf();
    expect(passed.blocking).toStrictEqual([]);
    expect(passed.verdict).toBe("pass");
  });
});

describe("baselineIncompatibilityOf 的全部分支", () => {
  const summary = summaryOf();
  const base = baselineFrom(summary);
  const current = {
    suite: summary.suite,
    version: summary.version,
    sha256: summary.sha256,
    repeat: summary.repeat,
    seed: summary.seed,
    config: { ...CONFIG } as const,
    corpus: { books: [{ ...CORPUS.books[0]! }] },
  };

  test("全部一致返回 null；suite / version / sha / repeat / seed 各自报错", () => {
    expect(baselineIncompatibilityOf(base, current)).toBeNull();
    expect(baselineIncompatibilityOf({ ...base, suite: "old" }, current)).toBe(
      "题集版本不一致：基线 old/v0，本次 v0/v0",
    );
    expect(baselineIncompatibilityOf({ ...base, version: "v1" }, current)).toBe(
      "题集版本不一致：基线 v0/v1，本次 v0/v0",
    );
    expect(baselineIncompatibilityOf({ ...base, sha256: "b".repeat(64) }, current)).toBe(
      `题集 sha256 不一致：基线 ${"b".repeat(64)}，本次 ${summary.sha256}`,
    );
    expect(baselineIncompatibilityOf({ ...base, repeat: 2 }, current)).toBe(
      "repeat 不一致：基线 2，本次 1",
    );
    expect(baselineIncompatibilityOf({ ...base, seed: 9 }, current)).toBe(
      "seed 不一致：基线 9，本次 1",
    );
  });

  test("五个配置字段逐一比较并报字段名", () => {
    const changes: readonly [keyof typeof CONFIG, unknown, unknown][] = [
      ["provider", "deepseek", "other"],
      ["model", "deepseek-flash", "m2"],
      ["thinkingLevel", "off", "high"],
      ["searchPlan", "shallow-2", "SAG-1"],
      ["judgeModel", "jev-1.14", null],
    ];
    for (const [field, from, to] of changes) {
      const baseline = { ...base, config: { ...base.config, [field]: from } };
      const target = { ...current, config: { ...current.config, [field]: to } };
      expect(baselineIncompatibilityOf(baseline, target)).toBe(
        `模型/检索配置不一致（${field}）：基线 ${String(from)}，本次 ${String(to)}`,
      );
    }
  });

  test("语料签名排序、空值回退、分隔符与 undefined 输入", () => {
    const twoBooks = (books: BaselineFile["corpus"]["books"]) => ({
      ...current,
      corpus: { books },
    });
    const sortedA = twoBooks([
      { bookId: "b-2", fileHash: null, unitCount: 2, lastUnitId: null },
      { bookId: "b-1", fileHash: "h", unitCount: 1, lastUnitId: "u-1" },
    ]);
    const sortedB = twoBooks([
      { bookId: "b-1", fileHash: "h", unitCount: 1, lastUnitId: "u-1" },
      { bookId: "b-2", fileHash: null, unitCount: 2, lastUnitId: null },
    ]);
    expect(baselineIncompatibilityOf({ ...base, corpus: sortedA.corpus }, sortedB)).toBeNull();

    const nullHash = {
      ...base,
      corpus: twoBooks([{ bookId: "b-1", fileHash: null, unitCount: 1, lastUnitId: "u-1" }]).corpus,
    };
    const literalHash = twoBooks([
      { bookId: "b-1", fileHash: "Stryker was here!", unitCount: 1, lastUnitId: "u-1" },
    ]);
    expect(baselineIncompatibilityOf(nullHash, literalHash)).toContain("语料指纹不一致");

    const nullTail = {
      ...base,
      corpus: twoBooks([{ bookId: "b-1", fileHash: "h", unitCount: 1, lastUnitId: null }]).corpus,
    };
    const emptyTail = twoBooks([{ bookId: "b-1", fileHash: "h", unitCount: 1, lastUnitId: "" }]);
    expect(baselineIncompatibilityOf(nullTail, emptyTail)).toBeNull();

    const literalTail = twoBooks([
      { bookId: "b-1", fileHash: "h", unitCount: 1, lastUnitId: "Stryker was here!" },
    ]);
    expect(baselineIncompatibilityOf(nullTail, literalTail)).toContain("语料指纹不一致");

    const collisionBase = {
      ...base,
      corpus: twoBooks([
        { bookId: "a", fileHash: "", unitCount: 1, lastUnitId: "x" },
        { bookId: "b", fileHash: "", unitCount: 2, lastUnitId: "" },
      ]).corpus,
    };
    const collisionCurrent = twoBooks([
      { bookId: "a", fileHash: "", unitCount: 1, lastUnitId: "" },
      { bookId: "xb", fileHash: "", unitCount: 2, lastUnitId: "" },
    ]);
    expect(baselineIncompatibilityOf(collisionBase, collisionCurrent)).toBe(
      "语料指纹不一致（book.file_hash / unitSignature）",
    );

    expect(baselineIncompatibilityOf(collisionBase, { ...current, corpus: undefined })).toBeNull();
  });
});

describe("evaluateAgainstBaseline 阈值边界", () => {
  const summary = summaryOf();
  const base = baselineFrom(summary);

  test("error / invalidCitations / 硬闸在无基线时各自阻断并报原文", () => {
    expect(
      evaluateAgainstBaseline(
        { ...summary, metrics: { ...summary.metrics, errorTurns: 2, hardGateFailures: 0 } },
        null,
        true,
      ).blocking,
    ).toStrictEqual(["存在 error 轮次：2"]);

    expect(
      evaluateAgainstBaseline(
        { ...summary, metrics: { ...summary.metrics, invalidCitations: 1, hardGateFailures: 0 } },
        null,
        true,
      ).blocking,
    ).toStrictEqual(["新增 invalidCitations：1 > 0"]);

    expect(
      evaluateAgainstBaseline(
        { ...summary, metrics: { ...summary.metrics, hardGateFailures: 2 } },
        null,
        true,
      ).blocking,
    ).toStrictEqual(["硬闸失败 2 轮"]);
  });

  test("硬闸失败高于基线时报原文", () => {
    const result = evaluateAgainstBaseline(
      { ...summary, metrics: { ...summary.metrics, hardGateFailures: 2 } },
      { ...base, metrics: { ...base.metrics, hardGateFailures: 0 } },
      true,
    );
    expect(result.blocking).toStrictEqual(["硬闸失败轮数高于基线：2 > 0"]);
  });

  test("pushIfDrop 只在两值非空且差 > 0.05 时阻断，0.05 边界不阻断", () => {
    const drop = evaluateAgainstBaseline(
      { ...summary, metrics: { ...summary.metrics, expectsHitRate: 0.9 } },
      { ...base, metrics: { ...base.metrics, expectsHitRate: 1 } },
      true,
    );
    expect(drop.blocking).toStrictEqual(["expectsHitRate 均值下降 0.100 > 0.05"]);

    expect(
      evaluateAgainstBaseline(
        { ...summary, metrics: { ...summary.metrics, expectsHitRate: null } },
        { ...base, metrics: { ...base.metrics, expectsHitRate: 1 } },
        true,
      ).blocking,
    ).toStrictEqual([]);

    expect(
      evaluateAgainstBaseline(
        { ...summary, metrics: { ...summary.metrics, expectsHitRate: -0.06 } },
        { ...base, metrics: { ...base.metrics, expectsHitRate: null } },
        true,
      ).blocking,
    ).toStrictEqual([]);

    expect(
      evaluateAgainstBaseline(
        { ...summary, metrics: { ...summary.metrics, expectsHitRate: 0 } },
        { ...base, metrics: { ...base.metrics, expectsHitRate: 0.05 } },
        true,
      ).blocking,
    ).toStrictEqual([]);
  });

  test("题目回归：按 id 匹配，基线未通过 / 零轮 / 缺题都不阻断", () => {
    const failed = {
      ...summary,
      questions: [{ ...summary.questions[0]!, pass: false, passedRounds: 0, failedRounds: 1 }],
    };
    const baseline = {
      ...base,
      questions: base.questions.map((question) => ({ ...question, pass: true })),
    };
    expect(evaluateAgainstBaseline(failed, baseline, true).blocking).toStrictEqual([
      "题目 q1 从通过变为多数轮失败（1/1）",
    ]);

    const missingQuestion = {
      ...base,
      questions: [{ ...base.questions[0]!, id: "other", pass: true }],
    };
    expect(evaluateAgainstBaseline(failed, missingQuestion, true).blocking).toStrictEqual([]);

    const wasFailing = {
      ...base,
      questions: [{ ...base.questions[0]!, pass: false }],
    };
    expect(evaluateAgainstBaseline(failed, wasFailing, true).blocking).toStrictEqual([]);

    const zeroRounds = {
      ...summary,
      questions: [
        { ...summary.questions[0]!, pass: false, rounds: 0, passedRounds: 0, failedRounds: 1 },
      ],
    };
    expect(evaluateAgainstBaseline(zeroRounds, baseline, true).blocking).toStrictEqual([]);

    const secondMatches = {
      ...base,
      questions: [
        { ...base.questions[0]!, id: "other", pass: true },
        { ...base.questions[0]!, pass: false },
      ],
    };
    expect(evaluateAgainstBaseline(failed, secondMatches, true).blocking).toStrictEqual([]);
  });

  test("totalTokens 增长区间：0 基线不阻断、×1.15 边界不阻断", () => {
    const grow = evaluateAgainstBaseline(
      { ...summary, metrics: { ...summary.metrics, totalTokensMean: 200 } },
      { ...base, metrics: { ...base.metrics, totalTokensMean: 100 } },
      true,
    );
    expect(grow.blocking).toStrictEqual(["totalTokens 均值高于基线 ×1.15：200.0 > 115.0"]);

    expect(
      evaluateAgainstBaseline(
        { ...summary, metrics: { ...summary.metrics, totalTokensMean: 1.15 } },
        { ...base, metrics: { ...base.metrics, totalTokensMean: 1 } },
        true,
      ).blocking,
    ).toStrictEqual([]);

    expect(
      evaluateAgainstBaseline(
        { ...summary, metrics: { ...summary.metrics, totalTokensMean: 100 } },
        { ...base, metrics: { ...base.metrics, totalTokensMean: 0 } },
        true,
      ).blocking,
    ).toStrictEqual([]);
  });

  test("空载延迟阈值：p50 / p90 各自的边界与非正基线", () => {
    const metricsOf = (p50: number | null, p90: number | null) => ({
      ...summary.metrics,
      totalMsP50: p50,
      totalMsP90: p90,
    });
    const withLatency = (currentP50: number | null, currentP90: number | null) => ({
      ...summary,
      metrics: metricsOf(currentP50, currentP90),
    });
    const baseLatency = (baseP50: number | null, baseP90: number | null) => ({
      ...base,
      metrics: { ...base.metrics, totalMsP50: baseP50, totalMsP90: baseP90 },
    });

    expect(
      evaluateAgainstBaseline(withLatency(1201, null), baseLatency(1000, null), true).blocking,
    ).toStrictEqual(["空载 totalMs p50 高于基线 ×1.2：1201 > 1200"]);
    expect(
      evaluateAgainstBaseline(withLatency(1200, null), baseLatency(1000, null), true).blocking,
    ).toStrictEqual([]);
    expect(
      evaluateAgainstBaseline(withLatency(2000, null), baseLatency(null, null), true).blocking,
    ).toStrictEqual([]);
    expect(
      evaluateAgainstBaseline(withLatency(1000, null), baseLatency(0, null), true).blocking,
    ).toStrictEqual([]);
    expect(
      evaluateAgainstBaseline(withLatency(500, null), baseLatency(-100, null), true).blocking,
    ).toStrictEqual([]);
    expect(
      evaluateAgainstBaseline(withLatency(null, null), baseLatency(-100, null), true).blocking,
    ).toStrictEqual([]);

    expect(
      evaluateAgainstBaseline(withLatency(null, 1201), baseLatency(null, 1000), true).blocking,
    ).toStrictEqual(["空载 totalMs p90 高于基线 ×1.2：1201 > 1200"]);
    expect(
      evaluateAgainstBaseline(withLatency(null, 1200), baseLatency(null, 1000), true).blocking,
    ).toStrictEqual([]);
    expect(
      evaluateAgainstBaseline(withLatency(null, 2000), baseLatency(null, null), true).blocking,
    ).toStrictEqual([]);
    expect(
      evaluateAgainstBaseline(withLatency(null, 1000), baseLatency(null, 0), true).blocking,
    ).toStrictEqual([]);
    expect(
      evaluateAgainstBaseline(withLatency(null, 500), baseLatency(null, -100), true).blocking,
    ).toStrictEqual([]);
    expect(
      evaluateAgainstBaseline(withLatency(null, null), baseLatency(null, -100), true).blocking,
    ).toStrictEqual([]);
    expect(
      evaluateAgainstBaseline(withLatency(1201, 1201), baseLatency(1000, 1000), false).blocking,
    ).toStrictEqual([]);
  });

  test("diffs 对任一侧为 null 的指标返回 null", () => {
    const result = evaluateAgainstBaseline(
      {
        ...summary,
        metrics: {
          ...summary.metrics,
          expectsHitRate: 1,
          citationDensity: null,
        },
      },
      {
        ...base,
        metrics: {
          ...base.metrics,
          expectsHitRate: null,
          citationDensity: 1,
        },
      },
      true,
    );
    expect(result.diffs.expectsHitRate).toBeNull();
    expect(result.diffs.citationDensity).toBeNull();
    expect(result.diffs.evidenceUtilization).toBe(0);
  });
});

describe("parseBaselineText 全字段解析与报错", () => {
  test("合法基线往返保持所有字段", () => {
    const data = validBaselineData();
    expect(parseBaselineText(JSON.stringify(data))).toStrictEqual(data);
  });

  test("可选字符串 / 数字允许 null、非字符串与非有限值", () => {
    const data = validBaselineData();
    const raw = {
      ...data,
      config: { ...data.config, provider: 123, model: null, judgeModel: null },
      corpus: {
        books: [{ ...data.corpus.books[0]!, fileHash: 123, lastUnitId: null }],
      },
      metrics: { ...data.metrics, expectsHitRate: null, citationDensity: "x" },
    };
    const parsed = parseBaselineText(JSON.stringify(raw));
    expect(parsed.config).toStrictEqual({
      ...data.config,
      provider: null,
      model: null,
      judgeModel: null,
    });
    expect(parsed.corpus.books[0]).toStrictEqual({
      ...data.corpus.books[0]!,
      fileHash: null,
      lastUnitId: null,
    });
    expect(parsed.metrics.expectsHitRate).toBeNull();
    expect(parsed.metrics.citationDensity).toBeNull();

    const infinite = JSON.stringify(data).replace(
      '"citationDensity":1,',
      '"citationDensity":1e999,',
    );
    expect(parseBaselineText(infinite).metrics.citationDensity).toBeNull();
  });

  test("非法 JSON / 非对象根 / 根字段错误给原文", () => {
    let caught: unknown;
    try {
      parseBaselineText("{");
    } catch (cause) {
      caught = cause;
    }

    expect((caught as Error).message).toMatch(/^基线文件不是合法 JSON：/);
    expect((caught as Error).cause).toBeInstanceOf(Error);

    for (const text of ["null", "[]", "123", '"x"']) {
      expect(() => parseBaselineText(text)).toThrow("基线文件格式不对：根 不是对象");
    }

    const data = validBaselineData();
    for (const field of ["suite", "version", "sha256", "createdAt", "gitSha"] as const) {
      expect(() => parseBaselineText(JSON.stringify({ ...data, [field]: 123 }))).toThrow(
        `基线文件格式不对：根.${field} 不是字符串`,
      );
    }

    for (const field of ["repeat", "seed"] as const) {
      expect(() => parseBaselineText(JSON.stringify({ ...data, [field]: "1" }))).toThrow(
        `基线文件格式不对：根.${field} 不是数字`,
      );
    }

    const infiniteRepeat = JSON.stringify(data).replace('"repeat":1', '"repeat":1e999');
    expect(() => parseBaselineText(infiniteRepeat)).toThrow("基线文件格式不对：根.repeat 不是数字");
  });

  test("repeat / seed 合法性边界", () => {
    const data = validBaselineData();
    for (const bad of [{ repeat: 0 }, { repeat: 1.5 }, { seed: -1 }, { seed: 1.5 }]) {
      expect(() => parseBaselineText(JSON.stringify({ ...data, ...bad }))).toThrow(
        "基线文件格式不对：repeat / seed 不合法",
      );
    }
  });

  test("config / corpus / metrics 非对象与缺字段报原文", () => {
    const data = validBaselineData();
    expect(() => parseBaselineText(JSON.stringify({ ...data, questions: {} }))).toThrow(
      "基线文件格式不对：questions 不是数组",
    );
    expect(() => parseBaselineText(JSON.stringify({ ...data, config: null }))).toThrow(
      "基线文件格式不对：config 不是对象",
    );
    for (const field of ["thinkingLevel", "searchPlan"] as const) {
      expect(() =>
        parseBaselineText(JSON.stringify({ ...data, config: { ...data.config, [field]: 1 } })),
      ).toThrow(`基线文件格式不对：config.${field} 不是字符串`);
    }

    expect(() => parseBaselineText(JSON.stringify({ ...data, corpus: null }))).toThrow(
      "基线文件格式不对：corpus 不是对象",
    );
    expect(() => parseBaselineText(JSON.stringify({ ...data, corpus: { books: {} } }))).toThrow(
      "基线文件格式不对：corpus.books 不是数组",
    );
    expect(() => parseBaselineText(JSON.stringify({ ...data, corpus: { books: [null] } }))).toThrow(
      "基线文件格式不对：corpus.books[0] 不是对象",
    );
    for (const unitCount of ["10", 1.5]) {
      expect(() =>
        parseBaselineText(
          JSON.stringify({
            ...data,
            corpus: { books: [{ ...data.corpus.books[0]!, unitCount }] },
          }),
        ),
      ).toThrow("基线文件格式不对：corpus.books[0].unitCount 不是整数");
    }

    expect(() =>
      parseBaselineText(
        JSON.stringify({
          ...data,
          corpus: { books: [{ ...data.corpus.books[0]!, bookId: 123 }] },
        }),
      ),
    ).toThrow("基线文件格式不对：corpus.books[0].bookId 不是字符串");

    expect(() => parseBaselineText(JSON.stringify({ ...data, metrics: null }))).toThrow(
      "基线文件格式不对：metrics 不是对象",
    );
    for (const field of [
      "turns",
      "passRate",
      "errorTurns",
      "hardGateFailures",
      "invalidCitations",
      "totalTokensMean",
      "totalTokensSum",
    ] as const) {
      expect(() =>
        parseBaselineText(JSON.stringify({ ...data, metrics: { ...data.metrics, [field]: "x" } })),
      ).toThrow(`基线文件格式不对：metrics.${field} 不是数字`);
    }
  });

  test("questions 条目字段错误给原文", () => {
    const data = validBaselineData();
    const replaceFirst = (patch: Record<string, unknown>) => ({
      ...data,
      questions: [{ ...data.questions[0]!, ...patch }],
    });
    expect(() => parseBaselineText(JSON.stringify({ ...data, questions: [null] }))).toThrow(
      "基线文件格式不对：questions[0] 不是对象",
    );
    expect(() => parseBaselineText(JSON.stringify(replaceFirst({ kind: 123 })))).toThrow(
      "基线文件格式不对：questions[0].kind 不是字符串",
    );
    expect(() => parseBaselineText(JSON.stringify(replaceFirst({ kind: "bogus" })))).toThrow(
      "基线文件格式不对：questions[0].kind 不认识",
    );
    expect(() => parseBaselineText(JSON.stringify(replaceFirst({ pass: "yes" })))).toThrow(
      "基线文件格式不对：questions[0].pass 不是布尔",
    );
    expect(() => parseBaselineText(JSON.stringify(replaceFirst({ id: 123 })))).toThrow(
      "基线文件格式不对：questions[0].id 不是字符串",
    );
    for (const field of ["rounds", "passedRounds", "failedRounds", "totalTokensMean"] as const) {
      expect(() => parseBaselineText(JSON.stringify(replaceFirst({ [field]: "x" })))).toThrow(
        `基线文件格式不对：questions[0].${field} 不是数字`,
      );
    }
  });

  test("loadBaselineFile 读不到文件时带标签与 cause", async () => {
    let caught: unknown;
    try {
      await loadBaselineFile("/nonexistent-baseline-xyz.json");
    } catch (cause) {
      caught = cause;
    }

    expect((caught as Error).message).toMatch(/^读不到基线文件：/);
    expect((caught as Error).cause).toBeInstanceOf(Error);
  });
});

describe("defaultMainDeps 装配", () => {
  test("返回完整 key 集合并绑定可调用实现", async () => {
    const deps = defaultMainDeps();
    expect(Object.keys(deps).sort()).toStrictEqual(
      [
        "write",
        "writeError",
        "loadSuite",
        "loadBaseline",
        "prepareCorpus",
        "collect",
        "writeFile",
        "now",
        "configOf",
        "envOf",
        "gitOf",
        "checkReady",
      ].sort(),
    );

    const outSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      deps.write("probe-out");
      expect(outSpy).toHaveBeenCalledWith("probe-out");
    } finally {
      outSpy.mockRestore();
    }

    const errSpy = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      deps.writeError("probe-err");
      expect(errSpy).toHaveBeenCalledWith("probe-err");
    } finally {
      errSpy.mockRestore();
    }

    expect((await deps.loadSuite("v0")).version).toBe("v0");
    expect(
      (await deps.loadBaseline("scripts/eval/baselines/benchmark/v0.example.json")).suite,
    ).toBe("v0");

    const root = tempRoot({});
    const file = join(root, "nested", "artifact.txt");
    await deps.writeFile(file, "artifact");
    expect(await Bun.file(file).text()).toBe("artifact");

    expect(deps.now()).toBeInstanceOf(Date);
    expect(typeof deps.configOf().thinkingLevel).toBe("string");
    const env = deps.envOf();
    expect(typeof env.state).toBe("string");
    expect(typeof env.emptyLoad).toBe("boolean");
    const git = deps.gitOf();
    expect(git === null ? "bad" : typeof git).toBe("object");
    expect(git.sha === null || typeof git.sha === "string").toBe(true);
    const ready = deps.checkReady();
    expect(ready === null || typeof ready === "string").toBe(true);
  });
});

describe("main 入口的报告、产物与错误路径", () => {
  const suite = {
    suite: "v0",
    version: "v0",
    file: "q.jsonl",
    sha256: "a".repeat(64),
    questions: [QUESTION, QUESTION_2],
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
      config: { ...CONFIG },
      corpus: { books: [{ ...CORPUS.books[0]! }] },
      createdAt: "2026-12-23T08:00:00+08:00",
      gitSha: "deadbeef",
      metrics: {
        turns: 2,
        passRate: 1,
        errorTurns: 0,
        hardGateFailures: 0,
        invalidCitations: 0,
        expectsHitRate: null,
        citationDensity: 1,
        evidenceUtilization: 1,
        totalTokensMean: 120,
        totalTokensSum: 240,
        totalMsMean: 1000,
        totalMsP50: 1000,
        totalMsP90: null,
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
        return CORPUS;
      },
      collect: async (request: CollectRequest) => {
        collected += 1;
        return {
          turns: request.questions.map((question) => turnRecordOf(question, 1, GOOD_SAMPLE)),
          totalTokens: request.questions.length * 120,
          aborted: false,
          corpus: request.corpus ?? CORPUS,
        };
      },
      writeFile: async (path, text) => {
        written.set(path, text);
      },
      now: () => new Date("2026-12-23T00:00:00.000Z"),
      configOf: () => ({ ...CONFIG }),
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

  const CLI = ["--suite", "v0", "--repeat", "1", "--seed", "1", "--go"];
  const STAMP_DIR = "reports/benchmark/2026-12-23T08-00-00";
  const EXPECTED_PASS_REPORT = [
    "# Benchmark v0 报告",
    "",
    "- 结论：**pass**",
    "- 生成时刻：2026-12-23T08:00:00.000+08:00",
    `- 题集：v0（v0）sha256=${"a".repeat(64)}`,
    "- 轮次：2；seed=1；repeat=1",
    "- 环境：idle（load=1.00，并发门禁=0）",
    "",
    "## 阻断项",
    "",
    "无",
    "",
    "## 汇总指标",
    "",
    "| 指标 | 值 |",
    "| --- | --- |",
    "| 硬闸失败轮数 | 0 |",
    "| invalidCitations | 0 |",
    "| error 轮数 | 0 |",
    "| 轮通过率 | 1.000 |",
    "| expectsHitRate 均值 | 1.000 |",
    "| citationDensity 均值 | 1.000 |",
    "| evidenceUtilization 均值 | 1.000 |",
    "| totalTokens 均值 | 120.0 |",
    "| totalMs p50 / p90 | 1000 / 1000 |",
    "| recall@8 | -（v0 保留不计算） |",
    "",
    "## 与基线的差值",
    "",
    "无基线或未比较",
    "",
    "## 逐题结果",
    "",
    "| 题号 | kind | 轮数 | 通过轮 | 失败轮 | 题通过 | expectsHitRate | citationDensity | totalTokens 均值 | totalMs p50 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    "| q1 | fact | 1 | 1 | 0 | 是 | 1.000 | 1.000 | 120.0 | 1000 |",
    "| q2 | fact | 1 | 1 | 0 | 是 | 1.000 | 1.000 | 120.0 | 1000 |",
    "",
    "## 口径",
    "",
    "- 阻断阈值固定：error / 新 invalidCitations / 硬闸失败高于基线 / expectsHitRate 或 citationDensity 降 > 0.05 / 题从通过变多数轮失败 / totalTokens 均值 > 基线×1.15 / 空载 totalMs p50 或 p90 > 基线×1.20。",
    "- 非空载时延迟只报告不阻断；`env busy` 判定：1 分钟负载 ≥ 4 或同仓有其它门禁进程。",
    "",
  ].join("\n");

  const EXPECTED_BASELINE_DIFF_BLOCK = [
    "## 与基线的差值",
    "",
    "| 指标 | 本次 − 基线 |",
    "| --- | --- |",
    "| expectsHitRate | - |",
    "| citationDensity | 0.000 |",
    "| evidenceUtilization | 0.000 |",
    "| totalTokensMean | 0.000 |",
    "| totalMsP50 | 0.000 |",
    "| totalMsP90 | - |",
  ].join("\n");

  test("dry-run 输出逐行固定且不采集", async () => {
    const world = depsOf();
    const code = await main(["--suite", "v0", "--repeat", "2", "--seed", "1"], world.deps);
    expect(code).toBe(0);
    expect(world.collected()).toBe(0);
    expect(world.output.join("")).toBe(
      [
        "suite v0：2 题 × 2 轮 = 4 轮真实问答",
        "估算模型调用：约 12 次（每轮约 3 次）",
        "估算 token：约 36000（每轮约 9000；硬上限 2000000）",
        "  q1 [fact] 问题一？",
        "  q2 [fact] 问题二？",
        "dry-run：不发请求、不开库、不花钱；确认后加 --go。",
        "",
      ].join("\n"),
    );
  });

  test("--go 通过：产物内容、manifest 与报告全文固定", async () => {
    const world = depsOf();
    const code = await main(CLI, world.deps);
    expect(code).toBe(0);
    expect(world.output.join("")).toBe(`落盘：${STAMP_DIR}\n结论：pass\n`);
    const reportPath = join(STAMP_DIR, "report.md");
    expect(world.written.get(reportPath)).toBe(EXPECTED_PASS_REPORT);

    const manifestText = world.written.get(join(STAMP_DIR, "manifest.json"))!;
    expect(manifestText.endsWith("\n")).toBe(true);
    const manifest = JSON.parse(manifestText) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      suite: "v0",
      version: "v0",
      dataset: { file: "q.jsonl", sha256: "a".repeat(64) },
      git: { sha: "deadbeef", dirty: false },
      corpus: CORPUS,
      config: CONFIG,
      judge: { enabled: false, model: "jev-1.14" },
      seed: 1,
      repeat: 1,
      env,
      createdAt: "2026-12-23T08:00:00.000+08:00",
      hardLimit: { maxTokens: DEFAULT_MAX_TOKENS, pricePerKToken: null },
      baseline: null,
    });

    const turnsText = world.written.get(join(STAMP_DIR, "turns.jsonl"))!;
    expect(turnsText.endsWith("\n")).toBe(true);
    expect(turnsText.trim().split("\n")).toHaveLength(2);

    const summary = JSON.parse(world.written.get(join(STAMP_DIR, "summary.json"))!) as {
      verdict: string;
      blocking: string[];
      diffs: Record<string, number | null>;
    };
    expect(summary.verdict).toBe("pass");
    expect(summary.blocking).toStrictEqual([]);
    expect(summary.diffs).toStrictEqual({});
    expect("baseline" in summary).toBe(false);
  });

  test("--baseline 与 --price 通过：diffs 全文、manifest 与报告固定", async () => {
    const world = depsOf({ loadBaseline: async () => baselineOf() });
    const code = await main([...CLI, "--baseline", "base.json", "--price", "2.5"], world.deps);
    expect(code).toBe(0);
    expect(world.output.join("")).toBe(`落盘：${STAMP_DIR}\n结论：pass\n`);
    const report = world.written.get(join(STAMP_DIR, "report.md"))!;
    expect(report).toContain(EXPECTED_BASELINE_DIFF_BLOCK);
    expect(report).toContain("| q1 | fact | 1 | 1 | 0 | 是 |");

    const manifest = JSON.parse(world.written.get(join(STAMP_DIR, "manifest.json"))!) as {
      hardLimit: { maxTokens: number; pricePerKToken: number | null };
      baseline: string | null;
    };
    expect(manifest.hardLimit).toStrictEqual({
      maxTokens: DEFAULT_MAX_TOKENS,
      pricePerKToken: 2.5,
    });
    expect(manifest.baseline).toBe("base.json");
    const summary = JSON.parse(world.written.get(join(STAMP_DIR, "summary.json"))!) as {
      baseline: { path: string; compatible: boolean };
      diffs: Record<string, number | null>;
    };
    expect(summary.baseline).toStrictEqual({ path: "base.json", compatible: true });
    expect(summary.diffs).toStrictEqual({
      expectsHitRate: null,
      citationDensity: 0,
      evidenceUtilization: 0,
      totalTokensMean: 0,
      totalMsP50: 0,
      totalMsP90: null,
    });
  });

  test("触发阻断：退出 1，报告与结论都列阻断项", async () => {
    const world = depsOf({
      collect: async (request) => ({
        turns: request.questions.map((question) =>
          turnRecordOf(question, 1, { ...GOOD_SAMPLE, error: "模型超时" }),
        ),
        totalTokens: 240,
        aborted: false,
        corpus: CORPUS,
      }),
    });
    const code = await main(CLI, world.deps);
    expect(code).toBe(1);
    expect(world.output.join("")).toBe(
      `落盘：${STAMP_DIR}\n结论：blocked（存在 error 轮次：2；硬闸失败 2 轮）\n`,
    );
    const report = world.written.get(join(STAMP_DIR, "report.md"))!;
    expect(report).toContain("- 结论：**blocked**");
    expect(report).toContain("- 存在 error 轮次：2\n- 硬闸失败 2 轮\n");
    expect(report).toContain("| 轮通过率 | 0.000 |");
    expect(report).toContain("| q1 | fact | 1 | 0 | 1 | 否 | 1.000 | 1.000 | 120.0 | 1000 |");
    expect(report).toContain("| q2 | fact | 1 | 0 | 1 | 否 | 1.000 | 1.000 | 120.0 | 1000 |");
  });

  test("aborted 且零轮：turns.jsonl 为空串，保留自定义中止理由并退出 1", async () => {
    const world = depsOf({
      collect: async () => ({
        turns: [],
        totalTokens: 0,
        aborted: true,
        abortReason: "超上限",
        corpus: CORPUS,
      }),
    });
    const code = await main(CLI, world.deps);
    expect(code).toBe(1);
    expect(world.output.join("")).toBe(`落盘：${STAMP_DIR}\n结论：blocked（超上限）\n`);
    expect(world.written.get(join(STAMP_DIR, "turns.jsonl"))).toBe("");
    const summary = JSON.parse(world.written.get(join(STAMP_DIR, "summary.json"))!) as {
      verdict: string;
      blocking: string[];
    };
    expect(summary.verdict).toBe("blocked");
    expect(summary.blocking).toStrictEqual(["超上限"]);
    expect(world.written.get(join(STAMP_DIR, "report.md"))).toContain("- 超上限");
  });

  test("各类失败路径都打印原文并退出 2", async () => {
    const badArgs = depsOf();
    expect(await main(["--repeat", "0"], badArgs.deps)).toBe(2);
    expect(badArgs.output.join("")).toBe('--repeat 要是 ≥1 的整数，收到 "0"\n');

    const badSuite = depsOf({
      loadSuite: async () => {
        throw new Error("坏题集");
      },
    });
    expect(await main(CLI, badSuite.deps)).toBe(2);
    expect(badSuite.output.join("")).toBe("坏题集\n");

    const missingKey = depsOf({ checkReady: () => "没有配置 LLM" });
    expect(await main(CLI, missingKey.deps)).toBe(2);
    expect(missingKey.output.join("")).toBe("没有配置 LLM\n");
    expect(missingKey.collected()).toBe(0);

    const badBaseline = depsOf({
      loadBaseline: async () => {
        throw new Error("坏基线");
      },
    });
    expect(await main([...CLI, "--baseline", "base.json"], badBaseline.deps)).toBe(2);
    expect(badBaseline.output.join("")).toBe("坏基线\n");

    const incompatible = depsOf({
      loadBaseline: async () => baselineOf({ sha256: "b".repeat(64) }),
    });
    expect(await main([...CLI, "--baseline", "base.json"], incompatible.deps)).toBe(2);
    expect(incompatible.output.join("")).toBe(
      `题集 sha256 不一致：基线 ${"b".repeat(64)}，本次 ${"a".repeat(64)}\n`,
    );
    expect(incompatible.prepared()).toBe(0);

    const badCorpus = depsOf({
      prepareCorpus: async () => {
        throw new Error("同步失败");
      },
    });
    expect(await main(CLI, badCorpus.deps)).toBe(2);
    expect(badCorpus.output.join("")).toBe("同步失败\n");

    const badCollect = depsOf({
      collect: async () => {
        throw new Error("采集失败");
      },
    });
    expect(await main(CLI, badCollect.deps)).toBe(2);
    expect(badCollect.output.join("")).toBe("采集失败\n");
  });
});

function withViperStrings<T>(map: Record<string, string>, fn: () => T): T {
  const original = viper.getString;
  (viper as unknown as { getString: typeof original }).getString = (key, fallback) =>
    key in map ? (map[key] as string) : (fallback as string);
  try {
    return fn();
  } finally {
    (viper as unknown as { getString: typeof original }).getString = original;
  }
}

function spawnResultOf(stdout: string, exitCode = 0): never {
  return {
    exitCode,
    stdout: Buffer.from(stdout),
    stderr: Buffer.from(""),
    success: exitCode === 0,
  } as never;
}

describe("mutation 补充：parseArgs 与 manifest cause", () => {
  test("parseArgs 带 --arms 时原样保留三臂参数", () => {
    expect(
      parseArgs([
        "--suite",
        "v0",
        "--arms",
        "SAG-1,shallow-2",
        "--baseline",
        "base.json",
        "--price",
        "1.5",
        "--go",
      ]),
    ).toStrictEqual({
      suite: "v0",
      repeat: 3,
      seed: 1,
      go: true,
      maxTokens: DEFAULT_MAX_TOKENS,
      baseline: "base.json",
      pricePerKToken: 1.5,
      arms: ["SAG-1", "shallow-2"],
    });
  });

  test("loadSuite 坏 manifest 保留 cause", async () => {
    const root = tempRoot({ [DATASET_MANIFEST_PATH]: "{bad" });
    let caught: unknown;
    try {
      await loadSuite("v0", root);
    } catch (cause) {
      caught = cause;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/^题集 manifest 不是合法 JSON：/);
    expect((caught as Error).cause).toBeInstanceOf(Error);
  });
});

describe("mutation 补充：configFromViper / readyErrorOf", () => {
  test("缺省配置回落 provider null / model deepseek-flash / judgeModel null", () => {
    withViperStrings({}, () => {
      expect(configFromViper()).toStrictEqual({
        provider: null,
        model: "deepseek-flash",
        thinkingLevel: "off",
        searchPlan: "shallow-2",
        judgeModel: null,
      });
    });
  });

  test("有 provider 与 judge 配置时逐字段透传", () => {
    withViperStrings(
      {
        "llm.provider": "deepseek",
        "deepseek.base_url": "https://api.example",
        "deepseek.api_key": "k",
        "deepseek.model": "custom-model",
        "chat.search_plan": "bitter-3",
        "retrieval.systemone.client": "siliconflow",
        "siliconflow.model": "judge-x",
      },
      () => {
        expect(configFromViper()).toStrictEqual({
          provider: "deepseek",
          model: "custom-model",
          thinkingLevel: "off",
          searchPlan: "bitter-3",
          judgeModel: "judge-x",
        });
      },
    );
  });

  test("judgeModel 缺省读 siliconflow.model，缺键时为 null", () => {
    withViperStrings({ "siliconflow.model": "judge-x" }, () => {
      expect(configFromViper().judgeModel).toBe("judge-x");
    });
    withViperStrings(
      {
        "retrieval.systemone.client": "opencode",
        "opencode.model": "judge-y",
      },
      () => {
        expect(configFromViper().judgeModel).toBe("judge-y");
      },
    );
    withViperStrings({}, () => {
      expect(configFromViper().judgeModel).toBeNull();
    });
  });

  test("readyErrorOf 的 key 判定逐分支", () => {
    withViperStrings({}, () => {
      expect(readyErrorOf()).toBe(
        "没有配置 LLM：在 res/config/secrets.local.yml 里填 <provider>.api_key，再重启",
      );
    });
    withViperStrings(
      { "llm.provider": "deepseek", "deepseek.base_url": "https://api.example" },
      () => {
        expect(readyErrorOf()).toContain("没有配置 LLM");
      },
    );
    withViperStrings({ "llm.provider": "deepseek", "deepseek.api_key": "k" }, () => {
      expect(readyErrorOf()).toContain("没有配置 LLM");
    });
    withViperStrings(
      {
        "llm.provider": "deepseek",
        "deepseek.base_url": "https://api.example",
        "deepseek.api_key": "k",
        "retrieval.systemone.client": "siliconflow",
        "siliconflow.api_key": "",
      },
      () => {
        expect(readyErrorOf()).toBe(
          "缺证据评判器的 key（retrieval.systemone 那一段的 api_key）：无法检索",
        );
      },
    );
    withViperStrings(
      {
        "llm.provider": "deepseek",
        "deepseek.base_url": "https://api.example",
        "deepseek.api_key": "k",
        "retrieval.systemone.client": "siliconflow",
        "siliconflow.api_key": "judge-key",
      },
      () => {
        expect(readyErrorOf()).toBeNull();
      },
    );
  });
});

describe("mutation 补充：envInfoOf / gitInfoOf", () => {
  test("envInfoOf 调 ps 命令并统计并发门禁，负载 4 边界判 busy", () => {
    const commands: string[][] = [];
    const loadSpy = spyOn(os, "loadavg").mockReturnValue([4]);
    const uptimeSpy = spyOn(os, "uptime").mockReturnValue(100.4);
    const spawnSpy = spyOn(Bun, "spawnSync").mockImplementation(((command: readonly string[]) => {
      commands.push([...command]);
      return spawnResultOf("node\nscripts/gates.ts\nscripts/gates.ts\n");
    }) as never);
    try {
      expect(envInfoOf()).toStrictEqual({
        uptimeSeconds: 100,
        loadavg: 4,
        concurrentGates: 2,
        state: "busy",
        emptyLoad: false,
      });
      expect(commands).toStrictEqual([["ps", "-eo", "command"]]);
    } finally {
      loadSpy.mockRestore();
      uptimeSpy.mockRestore();
      spawnSpy.mockRestore();
    }
  });

  test("envInfoOf 负载 3.99 且无并发门禁判 idle，命令失败与抛错回 0", () => {
    const loadSpy = spyOn(os, "loadavg").mockReturnValue([3.99]);
    const uptimeSpy = spyOn(os, "uptime").mockReturnValue(100.4);
    const spawnSpy = spyOn(Bun, "spawnSync").mockImplementation((() =>
      spawnResultOf("scripts/gates.ts\n")) as never);
    try {
      expect(envInfoOf()).toStrictEqual({
        uptimeSeconds: 100,
        loadavg: 3.99,
        concurrentGates: 1,
        state: "busy",
        emptyLoad: false,
      });
      spawnSpy.mockImplementation((() => spawnResultOf("a\nb\n")) as never);
      expect(envInfoOf()).toStrictEqual({
        uptimeSeconds: 100,
        loadavg: 3.99,
        concurrentGates: 0,
        state: "idle",
        emptyLoad: true,
      });
      spawnSpy.mockImplementation((() => spawnResultOf("scripts/gates.ts\n", 1)) as never);
      expect(envInfoOf().concurrentGates).toBe(0);
      spawnSpy.mockImplementation((() => {
        throw new Error("ps 不可用");
      }) as never);
      expect(envInfoOf().concurrentGates).toBe(0);
    } finally {
      loadSpy.mockRestore();
      uptimeSpy.mockRestore();
      spawnSpy.mockRestore();
    }
  });

  test("envInfoOf 负载 1 无并发门禁判 idle", () => {
    const loadSpy = spyOn(os, "loadavg").mockReturnValue([1]);
    const uptimeSpy = spyOn(os, "uptime").mockReturnValue(10);
    const spawnSpy = spyOn(Bun, "spawnSync").mockImplementation((() => spawnResultOf("")) as never);
    try {
      expect(envInfoOf()).toStrictEqual({
        uptimeSeconds: 10,
        loadavg: 1,
        concurrentGates: 0,
        state: "idle",
        emptyLoad: true,
      });
    } finally {
      loadSpy.mockRestore();
      uptimeSpy.mockRestore();
      spawnSpy.mockRestore();
    }
  });

  test("envInfoOf 仅负载达到 4 也判 busy", () => {
    const loadSpy = spyOn(os, "loadavg").mockReturnValue([4]);
    const uptimeSpy = spyOn(os, "uptime").mockReturnValue(10);
    const spawnSpy = spyOn(Bun, "spawnSync").mockImplementation((() => spawnResultOf("")) as never);
    try {
      expect(envInfoOf()).toStrictEqual({
        uptimeSeconds: 10,
        loadavg: 4,
        concurrentGates: 0,
        state: "busy",
        emptyLoad: false,
      });
    } finally {
      loadSpy.mockRestore();
      uptimeSpy.mockRestore();
      spawnSpy.mockRestore();
    }
  });

  test("gitInfoOf 精确命令、trim 与 dirty 三态", () => {
    const calls: string[][] = [];
    const head = "abc123\n";
    let status = " M file\n";
    let headCode = 0;
    let statusCode = 0;
    const spawnSpy = spyOn(Bun, "spawnSync").mockImplementation(((command: readonly string[]) => {
      calls.push([...command]);
      if (command[1] === "rev-parse") {
        return spawnResultOf(head, headCode);
      }

      return spawnResultOf(status, statusCode);
    }) as never);
    try {
      expect(gitInfoOf()).toStrictEqual({ sha: "abc123", dirty: true });
      expect(calls).toStrictEqual([
        ["git", "rev-parse", "HEAD"],
        ["git", "status", "--porcelain"],
      ]);
      calls.length = 0;
      status = " \n";
      expect(gitInfoOf()).toStrictEqual({ sha: "abc123", dirty: false });
      status = "";
      expect(gitInfoOf().dirty).toBe(false);
      headCode = 1;
      expect(gitInfoOf()).toStrictEqual({ sha: null, dirty: null });
      headCode = 0;
      statusCode = 1;
      expect(gitInfoOf()).toStrictEqual({ sha: "abc123", dirty: null });
    } finally {
      spawnSpy.mockRestore();
    }

    const throwSpy = spyOn(Bun, "spawnSync").mockImplementation((() => {
      throw new Error("git 不可用");
    }) as never);
    try {
      expect(gitInfoOf()).toStrictEqual({ sha: null, dirty: null });
    } finally {
      throwSpy.mockRestore();
    }
  });
});

describe("mutation 补充：main 的 arms 分派与默认产物写入", () => {
  test("带 --arms 时转交 benchmark-ab main", async () => {
    const suite = {
      suite: "v0",
      version: "v0",
      file: "q.jsonl",
      sha256: "a".repeat(64),
      questions: [QUESTION],
    };
    let loadCalls = 0;
    const outSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const code = await main(["--arms", "SAG-1,shallow-2", "--suite", "v0"], {
        loadSuite: async () => {
          loadCalls += 1;
          return suite;
        },
      });
      expect(code).toBe(0);
      expect(loadCalls).toBe(0);
      const written = outSpy.mock.calls.map((call) => String(call[0])).join("");
      expect(written).toContain("次盲评");
    } finally {
      outSpy.mockRestore();
    }
  });

  test("defaultMainDeps.writeFile 递归建目录并写内容", async () => {
    const root = tempRoot({});
    const file = join(root, "a", "b", "artifact.txt");
    await defaultMainDeps().writeFile(file, "artifact");
    expect(await Bun.file(file).text()).toBe("artifact");
  });
});
