import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { logo, type LogRecord } from "@needle/logo";
import { describe, expect, spyOn, test } from "bun:test";

import { viper } from "../../../app/viper.ts";
import { FtsStore, type Judge } from "@needle/ai/node";
import { datasetFromObjects, type Sag2Dataset } from "./data.ts";
import {
  answerQuestionOf,
  computeSummary,
  DEEPSEEK_INPUT_PRICE_PER_K,
  DEEPSEEK_OUTPUT_PRICE_PER_K,
  downloadDatasetsOf,
  east8StampOf,
  estimateOf,
  indexDatasetsOf,
  loadResumeRowsOf,
  main,
  manifestSignatureOf,
  parseRunArgs,
  printDryRunOf,
  REWRITE_ESTIMATE_OUTPUT_TOKENS,
  REWRITE_MAX_RETRIES,
  REWRITE_PROMPT_OVERHEAD_TOKENS,
  REWRITE_TIMEOUT_MS,
  resolveJudge,
  rewriterOf,
  rewriteCostOf,
  runGroupOf,
} from "./run.ts";
import {
  type QueryRewriter,
  REWRITE_EVIDENCE_LIMIT,
  REWRITE_EVIDENCE_TEXT_CHARS,
  REWRITE_MAX_QUERY_CHARS,
  REWRITE_MAX_TOKENS,
  REWRITE_MODEL,
  REWRITE_PROMPT_VERSION,
  REWRITE_SYSTEM_PROMPT,
  SAG2_PROTOCOL,
  weightedTokenCount,
} from "./runner.ts";

const dataset = datasetFromObjects(
  "hotpotqa",
  [
    {
      _id: "q",
      question: "q",
      supporting_facts: [["T", 0]],
      context: [["T", ["text"]]],
    },
  ],
  Array.from({ length: 4 }, (_, index) => ({
    title: `T${String(index)}`,
    text: `body ${String(index)}`,
  })),
);

const dataset4 = datasetFromObjects(
  "hotpotqa",
  Array.from({ length: 4 }, (_, index) => ({
    _id: `q${String(index)}`,
    question: "q",
    supporting_facts: [["T", 0]],
    context: [["T", ["text"]]],
  })),
  [{ title: "T", text: "body" }],
);

describe("SAG2 run 入口", () => {
  test("parseRunArgs 缺省与参数解析", () => {
    const defaults = parseRunArgs([]);
    expect(defaults.datasets).toStrictEqual(["hotpotqa", "2wikimultihopqa", "musique"]);
    expect(defaults.arms).toStrictEqual(["sag2", "shallow-2"]);
    expect(defaults.go).toBe(false);
    expect(defaults.concurrency).toBe(20);
    expect(defaults.price).toBeCloseTo(0.000042);

    const custom = parseRunArgs([
      "--datasets",
      "musique",
      "--arms",
      "shallow-2",
      "--limit",
      "10",
      "--go",
      "--price",
      "0.001",
    ]);
    expect(custom.datasets).toStrictEqual(["musique"]);
    expect(custom.arms).toStrictEqual(["shallow-2"]);
    expect(custom.limit).toBe(10);
    expect(custom.go).toBe(true);
    expect(custom.price).toBeCloseTo(0.001);
  });

  test("parseRunArgs 抽样参数缺省 --sample 0 / --seed 1，与 --limit/--offset 互斥", () => {
    expect(parseRunArgs([]).sample).toBe(0);
    expect(parseRunArgs([]).seed).toBe(1);
    const sampled = parseRunArgs(["--sample", "50", "--seed", "1"]);
    expect(sampled.sample).toBe(50);
    expect(sampled.seed).toBe(1);
    expect(() => parseRunArgs(["--sample", "-1"])).toThrow(/--sample/u);
    expect(() => parseRunArgs(["--sample"])).toThrow(/缺值/u);
    expect(() => parseRunArgs(["--seed", "-1"])).toThrow(/--seed/u);
    expect(() => parseRunArgs(["--sample", "5", "--limit", "3"])).toThrow(/--sample/u);
    expect(() => parseRunArgs(["--sample", "5", "--offset", "3"])).toThrow(/--sample/u);
  });

  test("parseRunArgs 接受 shallow-2-rewrite 臂并去重，仍拒未知臂", () => {
    expect(parseRunArgs(["--arms", "shallow-2-rewrite"]).arms).toStrictEqual(["shallow-2-rewrite"]);
    expect(
      parseRunArgs(["--arms", "shallow-2,shallow-2-rewrite,shallow-2-rewrite,sag2"]).arms,
    ).toStrictEqual(["shallow-2", "shallow-2-rewrite", "sag2"]);
    expect(() => parseRunArgs(["--arms", "shallow-2-rewrite,bad"])).toThrow(/不认识的 --arms/u);
  });

  test("parseRunArgs 拒绝坏值", () => {
    expect(() => parseRunArgs(["--datasets", "nope"])).toThrow(/不认识的 --datasets/u);
    expect(() => parseRunArgs(["--arms", "nope"])).toThrow(/不认识的 --arms/u);
    expect(() => parseRunArgs(["--limit", "-1"])).toThrow(/--limit/u);
    expect(() => parseRunArgs(["--price", "-0.1"])).toThrow(/--price/u);
    expect(() => parseRunArgs(["--limit"])).toThrow(/缺值/u);
    // 值以 -- 开头视为缺值（含不以 -- 结尾的 --go），不能被当成合法值吃掉。
    expect(() => parseRunArgs(["--limit", "--go"])).toThrow(/缺值/u);
  });

  test("parseRunArgs 边界值：0 是合法下限，--output 原样透传", () => {
    expect(parseRunArgs(["--limit", "0"]).limit).toBe(0);
    expect(parseRunArgs(["--price", "0"]).price).toBe(0);
    expect(parseRunArgs(["--output", "reports/x"]).output).toBe("reports/x");
    expect(parseRunArgs([]).output).toBeUndefined();
  });

  test("parseRunArgs 全旗标逐项解析", () => {
    const args = parseRunArgs([
      "--datasets",
      "musique",
      "--arms",
      "shallow-2",
      "--limit",
      "10",
      "--offset",
      "5",
      "--seed",
      "9",
      "--concurrency",
      "3",
      "--budget-usd",
      "10.5",
      "--deadline-ms",
      "2000",
      "--chunk-chars",
      "500",
      "--candidate-k",
      "7",
      "--seed-k",
      "2",
      "--expansion-term-limit",
      "4",
      "--max-hops",
      "1",
      "--context-tokens",
      "20000",
      "--batch-limit",
      "50",
      "--output",
      "reports/x",
      "--price",
      "0.001",
      "--download",
      "--index-only",
      "--go",
    ]);

    expect(args).toStrictEqual({
      datasets: ["musique"],
      limit: 10,
      offset: 5,
      sample: 0,
      seed: 9,
      concurrency: 3,
      price: 0.001,
      budgetUsd: 10.5,
      deadlineMs: 2000,
      chunkChars: 500,
      candidateK: 7,
      seedK: 2,
      expansionTermLimit: 4,
      maxHops: 1,
      contextTokens: 20000,
      batchLimit: 50,
      arms: ["shallow-2"],
      output: "reports/x",
      download: true,
      indexOnly: true,
      go: true,
    });
  });

  test("dry-run 估算随题数、臂数与价格线性增长", () => {
    const two = estimateOf(dataset, ["sag2", "shallow-2"], 1, 0.002);
    expect(two.questions).toBe(1);
    expect(two.docs).toBe(4);
    expect(two.avgDocTokens).toBe(3);
    expect(two.perArm["sag2"].inputTokens).toBeGreaterThan(two.perArm["shallow-2"].inputTokens);
    expect(two.perArm["sag2"].costUsd).toBeGreaterThan(0);

    const doubled = estimateOf(dataset, ["sag2"], 2, 0.004);
    expect(doubled.perArm["sag2"].costUsd).toBeGreaterThan(two.perArm["sag2"].costUsd * 1.9);
  });

  test("dry-run 估算公式逐项精确：题数、每臂 token 与花费", () => {
    // 语料 4 篇，每篇全文 "T0\nbody 0" 等 9 个 ASCII 字符 → 9×0.25 → 3 token/篇。
    const one = estimateOf(dataset, ["sag2", "shallow-2"], 1, 0.001);
    // shallow-2：calls 2 × candidates 24；sag2：calls 3 × candidates 100。
    expect(one.perArm["shallow-2"]).toStrictEqual({
      inputTokens: 1 * 2 * 24 * (3 + 80) + 1 * 2 * 2000,
      outputTokens: 1 * 2 * 24 * 16,
      costUsd: ((1 * 2 * 24 * (3 + 80) + 1 * 2 * 2000 + 1 * 2 * 24 * 16) / 1000) * 0.001,
    });
    expect(one.perArm["sag2"]).toStrictEqual({
      inputTokens: 1 * 3 * 100 * (3 + 80) + 1 * 3 * 2000,
      outputTokens: 1 * 3 * 100 * 16,
      costUsd: ((1 * 3 * 100 * (3 + 80) + 1 * 3 * 2000 + 1 * 3 * 100 * 16) / 1000) * 0.001,
    });
  });

  test("dry-run 估算：空语料平均 0，limit 截断题数、limit 0 取全量", () => {
    const rawQuestions = [
      {
        _id: "q",
        question: "q",
        supporting_facts: [["T", 0]],
        context: [["T", ["text"]]],
      },
    ];
    const empty = datasetFromObjects("hotpotqa", rawQuestions, []);
    const emptyEstimate = estimateOf(empty, ["sag2"], 1, 0.001);
    expect(emptyEstimate.docs).toBe(0);
    expect(emptyEstimate.avgDocTokens).toBe(0);

    expect(estimateOf(dataset4, ["sag2"], 2, 0.001).questions).toBe(2);
    expect(estimateOf(dataset4, ["sag2"], 0, 0.001).questions).toBe(4);
    expect(estimateOf(dataset4, ["sag2"], 9, 0.001).questions).toBe(4);
  });

  test("dry-run 估算：shallow-2-rewrite 含改写调用/token，裁剪 sag2 按 candidateK/maxHops 缩放", () => {
    const price = 0.001;
    const one = estimateOf(dataset, ["shallow-2-rewrite"], 1, price);
    const judgeInput = 1 * 2 * 24 * (3 + 80) + 1 * 2 * 2000;
    const judgeOutput = 1 * 2 * 24 * 16;
    const evidenceTokens = Math.min(3, weightedTokenCount("x".repeat(REWRITE_EVIDENCE_TEXT_CHARS)));
    const rewriteInput =
      1 * (REWRITE_EVIDENCE_LIMIT * evidenceTokens + REWRITE_PROMPT_OVERHEAD_TOKENS);
    const rewriteOutput = 1 * REWRITE_ESTIMATE_OUTPUT_TOKENS;
    expect(one.perArm["shallow-2-rewrite"]).toStrictEqual({
      inputTokens: judgeInput + rewriteInput,
      outputTokens: judgeOutput + rewriteOutput,
      costUsd:
        ((judgeInput + judgeOutput) / 1000) * price + rewriteCostOf(rewriteInput, rewriteOutput),
      rewriteInputTokens: rewriteInput,
      rewriteOutputTokens: rewriteOutput,
    });

    const trimmed = estimateOf(dataset, ["sag2"], 1, price, { candidateK: 24, maxHops: 1 });
    const trimmedInput = 1 * 2 * 24 * (3 + 80) + 1 * 2 * 2000;
    const trimmedOutput = 1 * 2 * 24 * 16;
    expect(trimmed.perArm["sag2"]).toStrictEqual({
      inputTokens: trimmedInput,
      outputTokens: trimmedOutput,
      costUsd: ((trimmedInput + trimmedOutput) / 1000) * price,
    });
    // 裁剪协议比论文缺省（3×100）小很多：估算值必须真的随参数缩放。
    expect(trimmed.perArm["sag2"].inputTokens).toBeLessThan(
      estimateOf(dataset, ["sag2"], 1, price).perArm["sag2"].inputTokens,
    );

    expect(rewriteCostOf(1000, 1000)).toBeCloseTo(
      DEEPSEEK_INPUT_PRICE_PER_K + DEEPSEEK_OUTPUT_PRICE_PER_K,
      12,
    );
  });

  test("computeSummary 汇总 rewrite 调用/token/回退/估算标记", () => {
    const summary = computeSummary([
      {
        metrics: { "Recall@10": 1 },
        inputTokens: 10,
        outputTokens: 2,
        rewriteCalls: 1,
        rewriteInputTokens: 200,
        rewriteOutputTokens: 30,
        rewriteFallback: false,
        rewriteUsageEstimated: false,
      },
      {
        metrics: { "Recall@10": 0.5 },
        inputTokens: 20,
        outputTokens: 3,
        rewriteCalls: 1,
        rewriteInputTokens: 180,
        rewriteOutputTokens: 0,
        rewriteFallback: true,
        rewriteUsageEstimated: true,
      },
    ]);
    expect(summary.avgRewriteCalls).toBe(1);
    expect(summary.rewriteCalls).toBe(2);
    expect(summary.rewriteInputTokens).toBe(380);
    expect(summary.rewriteOutputTokens).toBe(30);
    expect(summary.rewriteFallbacks).toBe(1);
    expect(summary.rewriteUsageEstimated).toBe(1);
  });

  test("computeSummary 回退与估算计数用严格 true，多行不对称时不能按补集计", () => {
    const summary = computeSummary([
      { metrics: {}, rewriteFallback: true, rewriteUsageEstimated: true },
      { metrics: {}, rewriteFallback: true, rewriteUsageEstimated: true },
      { metrics: {}, rewriteFallback: false, rewriteUsageEstimated: false },
    ]);

    expect(summary.rewriteFallbacks).toBe(2);
    expect(summary.rewriteUsageEstimated).toBe(2);
  });

  test("computeSummary 逐字段精确：均值只算完成行、truncated 只计 true", () => {
    const summary = computeSummary([
      {
        error: "boom",
        metrics: { "Recall@10": 0, "AllEvidence@10": 0 },
        inputTokens: 5,
        outputTokens: 3,
        truncated: false,
        elapsedMs: 100,
        judgeCalls: 9,
        judgeAttempts: 9,
        sagSearchCalls: 9,
      },
      {
        metrics: { "Recall@10": 1, "AllEvidence@10": 0.4 },
        inputTokens: 7,
        outputTokens: 5,
        truncated: true,
        elapsedMs: 100,
        judgeCalls: 1,
        judgeAttempts: 2,
        sagSearchCalls: 1,
      },
      {
        metrics: { "Recall@10": 0.6, "AllEvidence@10": 0.6 },
        inputTokens: 9,
        outputTokens: 7,
        truncated: false,
        elapsedMs: 300,
        judgeCalls: 2,
        judgeAttempts: 4,
        sagSearchCalls: 2,
      },
    ]);

    expect(summary.questions).toBe(3);
    expect(summary.completed).toBe(2);
    expect(summary.errors).toBe(1);
    expect(summary.truncated).toBe(1);
    expect(summary.metrics).toStrictEqual({ "Recall@10": 0.8, "AllEvidence@10": 0.5 });
    expect(summary.avgElapsedMs).toBe(200);
    expect(summary.avgJudgeCalls).toBe(1.5);
    expect(summary.avgJudgeAttempts).toBe(3);
    expect(summary.avgSagSearchCalls).toBe(1.5);
    expect(summary.inputTokens).toBe(21);
    expect(summary.outputTokens).toBe(15);

    const allFailed = computeSummary([
      {
        error: "x",
        metrics: {},
        elapsedMs: 50,
        judgeCalls: 1,
        judgeAttempts: 1,
        sagSearchCalls: 1,
      },
    ]);
    expect(allFailed.avgElapsedMs).toBe(0);
    expect(allFailed.avgJudgeCalls).toBe(0);
    expect(allFailed.avgJudgeAttempts).toBe(0);
    expect(allFailed.avgSagSearchCalls).toBe(0);
    expect(allFailed.truncated).toBe(0);
  });

  test("computeSummary 的 metrics 宏平均只算完成的题，error 行的全 0 不计入", () => {
    const summary = computeSummary([
      { error: "boom", metrics: { "Recall@10": 0, "AllEvidence@10": 0 }, inputTokens: 5 },
      { metrics: { "Recall@10": 1, "AllEvidence@10": 0.4 }, inputTokens: 7 },
      { metrics: { "Recall@10": 0.6, "AllEvidence@10": 0.6 }, inputTokens: 9 },
    ]);

    expect(summary.questions).toBe(3);
    expect(summary.completed).toBe(2);
    expect(summary.errors).toBe(1);
    expect(summary.metrics).toStrictEqual({ "Recall@10": 0.8, "AllEvidence@10": 0.5 });
    expect(summary.inputTokens).toBe(21);
    expect(computeSummary([{ error: "x", metrics: {} }]).metrics).toStrictEqual({});
  });
});

function answerDataset(count = 12, questionCount = 1): Sag2Dataset {
  const docs = Array.from({ length: count }, (_, index) => ({
    docKey: `d${String(index)}`,
    title: `T${String(index)}`,
    text: index === 0 ? "needle gold" : "needle other",
    fullDoc: `D${String(index)}\nbody`,
  }));
  return {
    name: "hotpotqa",
    docs,
    questions: Array.from({ length: questionCount }, (_, index) => ({
      id: `q${String(index)}`,
      question: "needle",
      goldDocs: ["D0\nbody"],
    })),
  };
}

function answerStore(dataset: Sag2Dataset): FtsStore {
  const store = new FtsStore({ path: ":memory:", language: "en" });
  for (const doc of dataset.docs) {
    store.writeBatch(
      store.prepareBatch([{ docKey: doc.docKey, title: doc.title, chunks: [{ body: doc.text }] }]),
      {
        bookKey: "t",
        signature: "s",
        totalUnits: 1,
        doneUnits: 1,
        status: "done",
        updatedAt: "x",
      },
    );
  }

  return store;
}

function docByKeyOf(dataset: Sag2Dataset): Map<string, string> {
  return new Map(dataset.docs.map((doc) => [doc.docKey, doc.fullDoc]));
}

function scoringJudge(error?: unknown): Judge {
  return {
    async judge(_query, candidates) {
      if (error !== undefined) {
        throw error;
      }

      return {
        candidates: candidates.map((item, index) => ({
          ...item,
          score: item.content.includes("gold") ? 0.9 : (index + 1) / 100,
        })),
        skipped: [],
      };
    },
  };
}

async function withViperStrings<T>(map: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const original = viper.getString;
  (viper as unknown as { getString: typeof original }).getString = (key, fallback) =>
    key in map ? (map[key] as string) : (fallback as string);
  try {
    return await fn();
  } finally {
    (viper as unknown as { getString: typeof original }).getString = original;
  }
}

async function logRecordsOf(action: () => Promise<unknown>): Promise<LogRecord[]> {
  const records: LogRecord[] = [];
  const sink = (batch: readonly LogRecord[]): void => {
    records.push(...batch);
  };

  logo.setLevel("debug");
  logo.flush();
  logo.addSink(sink);
  try {
    await action();
    logo.flush();
  } finally {
    logo.removeSink(sink);
    logo.setLevel("info");
  }

  return records;
}

describe("SAG2 run 入口内部编排", () => {
  test("east8StampOf 转 UTC+8 并格式化为 YYYY-MM-DD_HH-mm-ss", () => {
    expect(east8StampOf(new Date("2026-12-25T13:56:31.123Z"))).toBe("2026-12-25_21-56-31");
    expect(east8StampOf(new Date("2026-12-25T20:00:00Z"))).toBe("2026-12-26_04-00-00");
  });

  test("manifestSignatureOf 只序列化固定字段且忽略 sample / createdAt", () => {
    const manifest = {
      model: "m",
      pricePerKToken: 1,
      budgetUsd: 2,
      concurrency: 3,
      deadlineMs: 4,
      contextTokens: 5,
      batchLimit: 6,
      sample: 7,
      seed: 8,
      protocol: { candidateK: 9 },
      arms: ["sag2"],
      datasets: [{ name: "hotpotqa" }],
      rewrite: null,
      createdAt: "x",
    };

    expect(manifestSignatureOf(manifest)).toBe(
      JSON.stringify({
        model: "m",
        pricePerKToken: 1,
        budgetUsd: 2,
        concurrency: 3,
        deadlineMs: 4,
        contextTokens: 5,
        batchLimit: 6,
        seed: 8,
        protocol: { candidateK: 9 },
        arms: ["sag2"],
        datasets: [{ name: "hotpotqa" }],
        rewrite: null,
      }),
    );
    expect(manifestSignatureOf({ ...manifest, sample: 99, createdAt: "y" })).toBe(
      manifestSignatureOf(manifest),
    );
  });

  test("resolveJudge 读配置与 key，覆盖 opencode 本地 key 与缺 key 报错", async () => {
    const implThrows = async (): Promise<string> => {
      throw new Error("不应调用本地 key 读取");
    };

    const siliconflow = {
      "retrieval.systemone.client": "siliconflow",
      "siliconflow.api_key": " k ",
      "siliconflow.url": "https://example.test/systemone",
      "siliconflow.model": "Kev-4b",
    };
    const judge = await withViperStrings(siliconflow, () => resolveJudge(8000, 10, implThrows));
    expect(typeof judge.judge).toBe("function");

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer k");
      return new Response(
        JSON.stringify({ answers: { candidate_c1: { type: "noul", noul: 0.75 } } }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    try {
      const result = await judge.judge(
        "q",
        [
          {
            id: "c1",
            documentId: "d1",
            parentUnitId: "d1",
            title: "T",
            heading: "",
            content: "needle",
            bm25: 0,
            score: 0,
            order: 0,
            hash: "",
          },
        ],
        [],
      );
      expect(result.candidates[0]?.score).toBe(0.75);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const opencode = { "retrieval.systemone.client": "opencode" };
    const viaLocal = await withViperStrings(opencode, () =>
      resolveJudge(8000, 10, async () => "oc-key"),
    );
    expect(typeof viaLocal.judge).toBe("function");
    const viaConfig = await withViperStrings({ ...opencode, "opencode.api_key": "direct" }, () =>
      resolveJudge(8000, 10, implThrows),
    );
    expect(typeof viaConfig.judge).toBe("function");

    await expect(
      withViperStrings({ "retrieval.systemone.client": "siliconflow" }, () =>
        resolveJudge(1, 1, async () => "should-not"),
      ),
    ).rejects.toThrow(/缺 siliconflow\.api_key/u);
    await expect(
      withViperStrings(opencode, () => resolveJudge(1, 1, async () => "")),
    ).rejects.toThrow(/缺 opencode\.api_key/u);
  });

  test("rewriterOf 缺配置报错，配置齐全时注入 temperature=0 与 thinking disabled", async () => {
    await expect(
      withViperStrings({}, () => Promise.resolve().then(() => rewriterOf())),
    ).rejects.toThrow(/没有配置 LLM/u);
    await expect(
      withViperStrings(
        { "llm.provider": "deepseek", "deepseek.base_url": "https://api.example" },
        () => Promise.resolve().then(() => rewriterOf()),
      ),
    ).rejects.toThrow(/没有配置 LLM/u);
    await expect(
      withViperStrings({ "llm.provider": "deepseek", "deepseek.api_key": "k" }, () =>
        Promise.resolve().then(() => rewriterOf()),
      ),
    ).rejects.toThrow(/没有配置 LLM/u);

    const bodies: Record<string, unknown>[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        model: "deepseek-flash",
        choices: [{ message: { content: JSON.stringify({ query: "桥接实体" }) } }],
        usage: { prompt_tokens: 10, completion_tokens: 4, reasoning_tokens: 0 },
      });
    }) as unknown as typeof fetch;
    try {
      const configuredMap = {
        "llm.provider": "deepseek",
        "deepseek.base_url": "https://api.example/",
        "deepseek.api_key": " k ",
        "deepseek.model": "deepseek-flash",
      };
      const configured = await withViperStrings(configuredMap, async () => rewriterOf());
      expect(configured.model).toBe("deepseek-flash");
      const records = await logRecordsOf(async () => {
        const outcome = await configured.rewriter("原问题", []);
        expect(outcome.query).toBe("桥接实体");
      });
      expect(bodies[0]?.["temperature"]).toBe(0);
      expect(bodies[0]?.["thinking"]).toStrictEqual({ type: "disabled" });
      const request = records.find((record) => record.msg === "llm.request");
      expect(request?.provider).toBe("deepseek");

      const defaulted = await withViperStrings(
        {
          "llm.provider": "deepseek",
          "deepseek.base_url": "https://api.example/",
          "deepseek.api_key": " k ",
        },
        async () => rewriterOf(),
      );
      expect(defaulted.model).toBe(REWRITE_MODEL);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("loadResumeRowsOf 新建、校验、去重并重写干净 runs 文件", async () => {
    const root = await mkdtemp(join(tmpdir(), "sag2-resume-"));
    try {
      const manifest = { model: "m", seed: 1, arms: ["sag2"] };
      const fresh = join(root, "fresh");
      await mkdir(fresh, { recursive: true });
      const outSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        expect(loadResumeRowsOf(fresh, manifest, 0.001)).toStrictEqual({
          rows: [],
          spentUsd: 0,
        });
        expect(await Bun.file(join(fresh, "manifest.json")).text()).toBe(
          `${JSON.stringify(manifest, null, 2)}\n`,
        );
        expect(await Bun.file(join(fresh, "runs.jsonl")).text()).toBe("");

        // manifest 存在但 runs 缺失也要重建两个文件。
        const half = join(root, "half");
        await mkdir(half, { recursive: true });
        await Bun.write(join(half, "manifest.json"), JSON.stringify(manifest));
        expect(loadResumeRowsOf(half, manifest, 0.001).rows).toStrictEqual([]);
        expect(await Bun.file(join(half, "runs.jsonl")).text()).toBe("");

        // runs 存在但 manifest 缺失也要重建。
        const half2 = join(root, "half2");
        await mkdir(half2, { recursive: true });
        await Bun.write(join(half2, "runs.jsonl"), "x\n");
        expect(loadResumeRowsOf(half2, manifest, 0.001).rows).toStrictEqual([]);
        expect(await Bun.file(join(half2, "manifest.json")).text()).toBe(
          `${JSON.stringify(manifest, null, 2)}\n`,
        );

        const existing = join(root, "existing");
        await mkdir(existing, { recursive: true });
        const rows = [
          { dataset: "hotpotqa", arm: "sag2", id: "q1", inputTokens: 1000, outputTokens: 2000 },
          { dataset: "hotpotqa", arm: "sag2", id: "q1", inputTokens: 9, outputTokens: 9 },
          { dataset: "musique", arm: "sag2", id: "q1", inputTokens: 0, outputTokens: 0 },
          { dataset: "hotpotqa", arm: "shallow-2", id: "q1" },
          { dataset: "hotpotqa", arm: "sag2", id: "q2" },
          { dataset: "hotpotqa", arm: "sag2", id: "q3", error: "boom" },
        ];
        await Bun.write(join(existing, "manifest.json"), JSON.stringify(manifest));
        await Bun.write(
          join(existing, "runs.jsonl"),
          `\n  \n${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
        );
        const loaded = loadResumeRowsOf(existing, manifest, 0.001);
        expect(
          loaded.rows.map(
            (row) => `${String(row["dataset"])}|${String(row["arm"])}|${String(row["id"])}`,
          ),
        ).toStrictEqual([
          "hotpotqa|sag2|q1",
          "musique|sag2|q1",
          "hotpotqa|shallow-2|q1",
          "hotpotqa|sag2|q2",
        ]);
        expect(loaded.spentUsd).toBeCloseTo(0.003, 12);
        expect(await Bun.file(join(existing, "runs.jsonl")).text()).toBe(
          `${loaded.rows.map((row) => `${JSON.stringify(row)}\n`).join("")}`,
        );
        expect(outSpy).toHaveBeenCalled();
        const output = outSpy.mock.calls.map((call) => String(call[0])).join("");
        expect(output).toContain(`${existing}: 复用已完成 4 条，继续剩余题`);

        const mismatch = join(root, "mismatch");
        await mkdir(mismatch, { recursive: true });
        await Bun.write(
          join(mismatch, "manifest.json"),
          JSON.stringify({ ...manifest, model: "other" }),
        );
        await Bun.write(join(mismatch, "runs.jsonl"), "");
        expect(() => loadResumeRowsOf(mismatch, manifest, 0.001)).toThrow(
          /manifest 与本次参数不一致/u,
        );
      } finally {
        outSpy.mockRestore();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("answerQuestionOf 跑三臂、记预算、写行并处理失败与预算溢出", async () => {
    const root = await mkdtemp(join(tmpdir(), "sag2-answer-"));
    try {
      const dataset = answerDataset();
      const store = answerStore(dataset);
      const runsPath = join(root, "runs.jsonl");
      const docByKey = docByKeyOf(dataset);
      const question = dataset.questions[0]!;
      const protocol = { ...SAG2_PROTOCOL, maxHops: 0, candidateK: 12, seedK: 3, topK: 12 };
      const args = parseRunArgs(["--price", "0.001"]);

      const base = {
        dataset,
        question,
        store,
        judge: scoringJudge(),
        docByKey,
        protocol,
        args,
        model: "jev-1.14",
        runsPath,
        rewrite: undefined as QueryRewriter | undefined,
        onAbort: () => undefined,
      };

      const budgetSag = { spentUsd: 0, exceeded: false };
      const rowSag = await answerQuestionOf({ ...base, arm: "sag2", budget: budgetSag });
      expect(rowSag["arm"]).toBe("sag2");
      expect(rowSag["sagSearchCalls"]).toBe(1);
      expect("error" in rowSag).toBe(false);
      expect("rewriteError" in rowSag).toBe(false);
      expect(Number(rowSag["inputTokens"])).toBeGreaterThan(0);
      expect(budgetSag.exceeded).toBe(false);
      expect(budgetSag.spentUsd).toBeCloseTo(
        ((Number(rowSag["inputTokens"]) + Number(rowSag["outputTokens"])) / 1000) * 0.001,
        12,
      );
      expect(JSON.parse((await Bun.file(runsPath).text()).trim())).toStrictEqual(rowSag);

      const rowShallow = await answerQuestionOf({
        ...base,
        arm: "shallow-2",
        budget: { spentUsd: 0, exceeded: false },
      });
      expect(rowShallow["arm"]).toBe("shallow-2");
      expect(rowShallow["sagSearchCalls"]).toBe(2);

      const budgetRewrite = { spentUsd: 0, exceeded: false };
      const rowRewrite = await answerQuestionOf({
        ...base,
        arm: "shallow-2-rewrite",
        budget: budgetRewrite,
        rewrite: async (text: string) => ({
          query: text,
          fallback: true,
          calls: 1,
          inputTokens: 10,
          outputTokens: 5,
          usageEstimated: false,
          error: "bad rewrite",
        }),
      });
      expect(rowRewrite["rewriteError"]).toBe("bad rewrite");
      expect(rowRewrite["rewriteCalls"]).toBe(1);
      expect(rowRewrite["sagSearchCalls"]).toBe(2);
      expect(budgetRewrite.spentUsd).toBeCloseTo(
        ((Number(rowRewrite["inputTokens"]) + Number(rowRewrite["outputTokens"])) / 1000) * 0.001 +
          rewriteCostOf(10, 5),
        12,
      );

      const rowRewriteOk = await answerQuestionOf({
        ...base,
        arm: "shallow-2-rewrite",
        budget: { spentUsd: 0, exceeded: false },
        rewrite: async (text: string) => ({
          query: text,
          fallback: false,
          calls: 1,
          inputTokens: 1,
          outputTokens: 1,
          usageEstimated: false,
        }),
      });
      expect("rewriteError" in rowRewriteOk).toBe(false);

      const rowTruncated = await answerQuestionOf({
        ...base,
        arm: "sag2",
        budget: { spentUsd: 0, exceeded: false },
        protocol: { ...protocol, maxHops: 1 },
        args: { ...args, deadlineMs: 0 },
      });
      expect(rowTruncated["truncated"]).toBe(true);

      let aborts = 0;
      const zeroBudget = { spentUsd: 0, exceeded: false };
      const failedRow = await answerQuestionOf({
        ...base,
        arm: "sag2",
        judge: scoringJudge(new Error("429 rate limit")),
        budget: zeroBudget,
        args: { ...args, budgetUsd: 0 },
        onAbort: () => {
          aborts += 1;
        },
      });
      expect(aborts).toBe(1);
      expect(failedRow["error"]).toBe("429 rate limit");
      expect(failedRow["retrievedDocs"]).toStrictEqual([]);
      expect(failedRow["truncated"]).toBe(false);
      expect(failedRow["rewriteFallback"]).toBe(false);
      expect(failedRow["rewriteUsageEstimated"]).toBe(false);
      expect(failedRow["rewrittenQuery"]).toBe("");
      expect(zeroBudget.exceeded).toBe(false);

      let aborts2 = 0;
      const failedRaw = await answerQuestionOf({
        ...base,
        arm: "sag2",
        judge: scoringJudge("raw boom"),
        budget: { spentUsd: 0, exceeded: false },
        onAbort: () => {
          aborts2 += 1;
        },
      });
      expect(aborts2).toBe(0);
      expect(failedRaw["error"]).toBe("raw boom");

      const errSpy = spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        const overBudget = { spentUsd: 0, exceeded: false };
        const overRow = await answerQuestionOf({
          ...base,
          arm: "sag2",
          budget: overBudget,
          args: { ...args, budgetUsd: 0 },
        });
        expect(overBudget.exceeded).toBe(true);
        expect(overRow["dataset"]).toBe("hotpotqa");
        const message = errSpy.mock.calls.map((call) => String(call[0])).join("");
        expect(message).toContain("预算上限 $0 已越过");
      } finally {
        errSpy.mockRestore();
      }

      store.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("runGroupOf 跳过已完成题、过滤本组行、51 题触发 50 进度、可被中止", async () => {
    const root = await mkdtemp(join(tmpdir(), "sag2-group-"));
    try {
      const dataset = answerDataset(2, 2);
      const store = answerStore(dataset);
      const runsPath = join(root, "runs.jsonl");
      const docByKey = docByKeyOf(dataset);
      const protocol = { ...SAG2_PROTOCOL, maxHops: 0, candidateK: 12, seedK: 3, topK: 12 };
      const allRows = [
        { dataset: "hotpotqa", arm: "sag2", id: "q0", metrics: {}, inputTokens: 1 },
        { dataset: "other", arm: "sag2", id: "q1", metrics: {}, inputTokens: 1 },
        { dataset: "hotpotqa", arm: "shallow-2", id: "q1", metrics: {}, inputTokens: 1 },
        { dataset: "other", arm: "shallow-2", id: "q1", metrics: {}, inputTokens: 1 },
      ];
      const outSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        await runGroupOf({
          dataset,
          arm: "sag2",
          store,
          judge: scoringJudge(),
          docByKey,
          selected: dataset.questions,
          allRows,
          args: parseRunArgs(["--price", "0.001", "--concurrency", "2"]),
          protocol,
          armsProtocol: protocol,
          runsPath,
          budget: { spentUsd: 0, exceeded: false },
          model: "jev-1.14",
          rewrite: undefined,
          isAborted: () => false,
          onAbort: () => undefined,
        });
        expect(allRows).toHaveLength(5);
        const lines = (await Bun.file(runsPath).text()).trim().split("\n");
        expect(lines).toHaveLength(1);
        expect((JSON.parse(lines[0]!) as Record<string, unknown>)["id"]).toBe("q1");
        const output = outSpy.mock.calls.map((call) => String(call[0])).join("");
        expect(output).toContain("hotpotqa/sag2: 2/2，估算 $0.00");
        expect(output).toContain('"questions":2');

        // 51 题恰好分开覆盖 50 进度与末题进度两个分支。
        const many = answerDataset(1, 51);
        const manyStore = answerStore(many);
        const manyRuns = join(root, "many.jsonl");
        const manyRows: Record<string, unknown>[] = [];
        outSpy.mockClear();
        await runGroupOf({
          dataset: many,
          arm: "sag2",
          store: manyStore,
          judge: scoringJudge(),
          docByKey: docByKeyOf(many),
          selected: many.questions,
          allRows: manyRows,
          args: parseRunArgs(["--price", "0", "--concurrency", "8"]),
          protocol,
          armsProtocol: protocol,
          runsPath: manyRuns,
          budget: { spentUsd: 0, exceeded: false },
          model: "jev-1.14",
          rewrite: undefined,
          isAborted: () => false,
          onAbort: () => undefined,
        });
        expect(manyRows).toHaveLength(51);
        const manyOutput = outSpy.mock.calls.map((call) => String(call[0])).join("");
        expect(manyOutput).toContain("hotpotqa/sag2: 50/51");
        expect(manyOutput).toContain("hotpotqa/sag2: 51/51");
        expect(manyOutput).toContain('"questions":51');
        manyStore.close();

        // 中止谓词两边的真值都要让 mapPool 停下。
        for (const stop of [
          { exceeded: true, isAborted: false },
          { exceeded: false, isAborted: true },
        ]) {
          const stoppedRows: Record<string, unknown>[] = [];
          const stoppedRuns = join(
            root,
            `stopped-${String(stop.exceeded)}-${String(stop.isAborted)}.jsonl`,
          );
          await runGroupOf({
            dataset,
            arm: "sag2",
            store,
            judge: scoringJudge(),
            docByKey,
            selected: [dataset.questions[1]!],
            allRows: stoppedRows,
            args: parseRunArgs(["--price", "0.001", "--concurrency", "1"]),
            protocol,
            armsProtocol: protocol,
            runsPath: stoppedRuns,
            budget: { spentUsd: 0, exceeded: stop.exceeded },
            model: "jev-1.14",
            rewrite: undefined,
            isAborted: () => stop.isAborted,
            onAbort: () => undefined,
          });
          expect(stoppedRows).toHaveLength(0);
        }
      } finally {
        outSpy.mockRestore();
        store.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("downloadDatasetsOf / indexDatasetsOf / printDryRunOf 覆盖下载、建索引与 dry-run 输出", async () => {
    const root = await mkdtemp(join(tmpdir(), "sag2-io-"));
    const originalFetch = globalThis.fetch;
    const outSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      globalThis.fetch = (async () =>
        new Response("[]", { status: 200 })) as unknown as typeof fetch;
      await downloadDatasetsOf(["musique"], root);
      let output = outSpy.mock.calls.map((call) => String(call[0])).join("");
      expect(output).toContain(
        `musique: 下载 ${join(root, "musique.json")}, ${join(root, "musique_corpus.json")}`,
      );
      outSpy.mockClear();
      await downloadDatasetsOf(["musique"], root);
      output = outSpy.mock.calls.map((call) => String(call[0])).join("");
      expect(output).toContain("musique: 数据文件已存在");

      const closeSpy = spyOn(FtsStore.prototype, "close");
      try {
        await indexDatasetsOf([dataset], parseRunArgs(["--chunk-chars", "400"]), root);
        expect(closeSpy).toHaveBeenCalled();
      } finally {
        closeSpy.mockRestore();
      }

      output = outSpy.mock.calls.map((call) => String(call[0])).join("");
      expect(output).toContain("hotpotqa: 索引 4/4 篇\n");
      expect(output).toContain("hotpotqa: 索引完成，4 个片段\n");
      expect(output).toContain("hotpotqa: 索引就绪（4 片段，4 文档）\n");
      expect(await Bun.file(join(root, "hotpotqa.sqlite")).exists()).toBe(true);

      outSpy.mockClear();
      printDryRunOf(
        [dataset],
        parseRunArgs([
          "--arms",
          "sag2",
          "--limit",
          "1",
          "--price",
          "0.001",
          "--candidate-k",
          "24",
          "--max-hops",
          "1",
        ]),
      );
      output = outSpy.mock.calls.map((call) => String(call[0])).join("");
      expect(output).toContain("hotpotqa: 1 题 / 4 篇，平均 3 token/篇");
      expect(output).toContain("sag2: 估算输入 7984 + 输出 768 tokens ≈ $0.01");
      expect(output).toContain("合计（1 臂 × 1 集）：估算输入 7984 + 输出 768 tokens ≈ $0.01");
      expect(output).toContain(
        "dry-run：未连接模型、未写库；加 --go 才真跑，--price 0.001/K token",
      );

      outSpy.mockClear();
      printDryRunOf([dataset], parseRunArgs(["--arms", "sag2", "--sample", "1", "--index-only"]));
      output = outSpy.mock.calls.map((call) => String(call[0])).join("");
      expect(output).toContain("hotpotqa: 1 题 / 4 篇，平均 3 token/篇");
      expect(output).not.toContain("dry-run：未连接模型");
    } finally {
      outSpy.mockRestore();
      globalThis.fetch = originalFetch;
      await rm(root, { recursive: true, force: true });
    }
  });

  test("main 覆盖缺数据、--download、--index-only 与 --go 三臂（含 sample/limit 与改写）", async () => {
    const root = await mkdtemp(join(tmpdir(), "sag2-main-"));
    const originalFetch = globalThis.fetch;
    const outSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
    const errSpy = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const questions = [
        {
          _id: "q1",
          question: "needle",
          supporting_facts: [["d1", 0]],
          context: [["d1", ["needle other"]]],
        },
        {
          _id: "q2",
          question: "needle",
          supporting_facts: [["d1", 0]],
          context: [["d1", ["needle other"]]],
        },
      ];
      const corpus = Array.from({ length: 30 }, (_, index) => ({
        title: `d${String(index)}`,
        text: index === 0 ? "needle gold" : "needle other",
      }));
      await mkdir(root, { recursive: true });

      await expect(main(["--datasets", "musique"], root)).resolves.toBe(2);
      expect(errSpy.mock.calls.map((call) => String(call[0])).join("")).toContain("缺数据文件");

      globalThis.fetch = (async () =>
        new Response("[]", { status: 200 })) as unknown as typeof fetch;
      await expect(
        main(["--download", "--datasets", "musique", "--limit", "1"], root),
      ).resolves.toBe(0);
      expect(await Bun.file(join(root, "musique.json")).exists()).toBe(true);
      expect(await Bun.file(join(root, "musique_corpus.json")).exists()).toBe(true);
      expect(outSpy.mock.calls.map((call) => String(call[0])).join("")).toContain(
        "dry-run：未连接模型",
      );

      await Bun.write(join(root, "hotpotqa.json"), JSON.stringify(questions));
      await Bun.write(join(root, "hotpotqa_corpus.json"), JSON.stringify(corpus));
      outSpy.mockClear();
      await expect(
        main(["--datasets", "hotpotqa", "--index-only", "--limit", "1", "--max-hops", "0"], root),
      ).resolves.toBe(0);
      expect(await Bun.file(join(root, "hotpotqa.sqlite")).exists()).toBe(true);
      expect(outSpy.mock.calls.map((call) => String(call[0])).join("")).toContain(
        "hotpotqa: 索引完成，",
      );

      const chatBodies: Record<string, unknown>[] = [];
      const questionCounts: number[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/chat/completions")) {
          chatBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return Response.json({
            model: "deepseek-flash",
            choices: [{ message: { content: JSON.stringify({ query: "needle" }) } }],
            usage: { prompt_tokens: 10, completion_tokens: 4, reasoning_tokens: 0 },
          });
        }

        const body = JSON.parse(String(init?.body)) as {
          questions?: Record<string, unknown>;
        };
        const keys = Object.keys(body.questions ?? {});
        questionCounts.push(keys.length);
        const answers: Record<string, unknown> = {};
        for (const key of keys) {
          answers[key] = { type: "noul", noul: 0.75 };
        }

        return new Response(JSON.stringify({ answers }), { status: 200 });
      }) as unknown as typeof fetch;

      const config = {
        "retrieval.systemone.client": "siliconflow",
        "siliconflow.api_key": "k",
        "siliconflow.url": "https://example.test/systemone",
        "siliconflow.model": "Kev-4b",
        "llm.provider": "deepseek",
        "deepseek.base_url": "https://api.example/",
        "deepseek.api_key": "k",
        "deepseek.model": "deepseek-flash",
      };
      const outDir = join(root, "nested", "out-rewrite");
      outSpy.mockClear();
      const code = await withViperStrings(config, () =>
        main(
          [
            "--datasets",
            "hotpotqa",
            "--arms",
            "sag2,shallow-2,shallow-2-rewrite",
            "--sample",
            "1",
            "--go",
            "--index-only",
            "--max-hops",
            "0",
            "--candidate-k",
            "100",
            "--output",
            outDir,
            "--price",
            "0.001",
            "--budget-usd",
            "10",
          ],
          root,
        ),
      );
      expect(code).toBe(0);
      expect(chatBodies[0]?.["temperature"]).toBe(0);
      expect(chatBodies[0]?.["thinking"]).toStrictEqual({ type: "disabled" });
      expect(questionCounts).toContain(30);
      expect(questionCounts).toContain(24);
      const goOutput = outSpy.mock.calls.map((call) => String(call[0])).join("");
      expect(goOutput).toContain(`hotpotqa: 复用已有索引 ${join(root, "hotpotqa.sqlite")}\n`);
      expect(goOutput).toContain(`完成：3 条记录，估算花费 $`);
      expect(goOutput).toContain(`，产物 ${outDir}\n`);
      expect(goOutput).not.toContain("dry-run：未连接模型");
      const summary = JSON.parse(await Bun.file(join(outDir, "summary.json")).text()) as {
        manifest: Record<string, unknown>;
        spentUsd: number;
        datasets: Record<string, unknown>;
        groups: Record<string, { questions: number; metrics: Record<string, number> }>;
        budgetExceeded: boolean;
        aborted: boolean;
      };
      expect(Object.keys(summary.groups)).toStrictEqual([
        "hotpotqa/sag2",
        "hotpotqa/shallow-2",
        "hotpotqa/shallow-2-rewrite",
      ]);
      expect(summary.groups["hotpotqa/sag2"]?.questions).toBe(1);
      expect(summary.groups["hotpotqa/sag2"]?.metrics["Recall@10"]).toBe(1);
      expect(summary.manifest["model"]).toBe("jev-1.14");
      expect(summary.manifest["datasets"]).toStrictEqual([
        { name: "hotpotqa", docs: 30, questions: 2 },
      ]);
      expect(summary.manifest["rewrite"]).toStrictEqual({
        model: "deepseek-flash",
        temperature: 0,
        thinking: "disabled",
        maxTokens: REWRITE_MAX_TOKENS,
        evidenceLimit: REWRITE_EVIDENCE_LIMIT,
        evidenceTextChars: REWRITE_EVIDENCE_TEXT_CHARS,
        maxQueryChars: REWRITE_MAX_QUERY_CHARS,
        promptVersion: REWRITE_PROMPT_VERSION,
        systemPrompt: REWRITE_SYSTEM_PROMPT,
        timeoutMs: REWRITE_TIMEOUT_MS,
        maxRetries: REWRITE_MAX_RETRIES,
        inputPricePerKToken: DEEPSEEK_INPUT_PRICE_PER_K,
        outputPricePerKToken: DEEPSEEK_OUTPUT_PRICE_PER_K,
      });
      expect(summary.spentUsd).toBeGreaterThan(0);
      expect(summary.datasets).toStrictEqual({});
      expect(summary.budgetExceeded).toBe(false);
      expect(summary.aborted).toBe(false);
      expect(await Bun.file(join(outDir, "manifest.json")).exists()).toBe(true);
      expect(await Bun.file(join(outDir, "runs.jsonl")).exists()).toBe(true);

      const outDir2 = join(root, "nested2", "out-limit");
      const code2 = await withViperStrings(config, () =>
        main(
          [
            "--datasets",
            "hotpotqa",
            "--arms",
            "sag2",
            "--limit",
            "1",
            "--offset",
            "1",
            "--go",
            "--max-hops",
            "0",
            "--candidate-k",
            "2",
            "--output",
            outDir2,
            "--price",
            "0.001",
            "--budget-usd",
            "10",
          ],
          root,
        ),
      );
      expect(code2).toBe(0);
      const summary2 = JSON.parse(await Bun.file(join(outDir2, "summary.json")).text()) as {
        manifest: Record<string, unknown>;
        groups: Record<string, { questions: number }>;
      };
      expect(summary2.manifest["rewrite"]).toBeNull();
      expect(summary2.groups["hotpotqa/sag2"]?.questions).toBe(1);
      const runs2 = (await Bun.file(join(outDir2, "runs.jsonl")).text()).trim().split("\n");
      expect(JSON.parse(runs2[0]!) as { id: string }).toMatchObject({ id: "q2" });

      const outDir3 = join(root, "nested3", "out-zero-limit");
      await expect(
        withViperStrings(config, () =>
          main(
            [
              "--datasets",
              "hotpotqa",
              "--arms",
              "sag2",
              "--limit",
              "0",
              "--go",
              "--max-hops",
              "0",
              "--candidate-k",
              "2",
              "--output",
              outDir3,
              "--price",
              "0.001",
              "--budget-usd",
              "10",
            ],
            root,
          ),
        ),
      ).resolves.toBe(0);
      const summary3 = JSON.parse(await Bun.file(join(outDir3, "summary.json")).text()) as {
        groups: Record<string, { questions: number }>;
      };
      expect(summary3.groups["hotpotqa/sag2"]?.questions).toBe(2);

      // 评判器报 429 时 onAbort 置位，下一臂在 mapPool 入口即被 isAborted 拦住。
      globalThis.fetch = (async () =>
        new Response("429 rate limit", { status: 400 })) as unknown as typeof fetch;
      const outAbort = join(root, "out-abort");
      const codeAbort = await withViperStrings(config, () =>
        main(
          [
            "--datasets",
            "hotpotqa",
            "--arms",
            "sag2,shallow-2",
            "--limit",
            "1",
            "--go",
            "--max-hops",
            "0",
            "--candidate-k",
            "2",
            "--output",
            outAbort,
            "--price",
            "0.001",
            "--budget-usd",
            "10",
          ],
          root,
        ),
      );
      expect(codeAbort).toBe(1);
      const summaryAbort = JSON.parse(await Bun.file(join(outAbort, "summary.json")).text()) as {
        aborted: boolean;
        groups: Record<string, { questions: number; errors: number }>;
      };
      expect(summaryAbort.aborted).toBe(true);
      expect(summaryAbort.groups["hotpotqa/sag2"]?.questions).toBe(1);
      expect(summaryAbort.groups["hotpotqa/sag2"]?.errors).toBe(1);
      expect(summaryAbort.groups["hotpotqa/shallow-2"]).toBeUndefined();
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
      globalThis.fetch = originalFetch;
      await rm(root, { recursive: true, force: true });
    }
  });
});
