/**
 * 三臂对照（benchmark-ab）的离线用例：参数、盲评顺序与解析、事件采样、bitter-3 不走 JEV、
 * 采集与 max-tokens、三臂汇总与配对 CI、报告形状、dry-run 与入口退出码。全部假数据。
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import type { AgentLoopEvent } from "../../app/chat/agent-loop.ts";
import { viper } from "../../app/viper.ts";
import type { BenchmarkQuestion, LoadedSuite } from "./benchmark.ts";
import {
  type AbMainDeps,
  armSearchOf,
  collectAbOf,
  type CollectAbRequest,
  configOf,
  DEFAULT_AB_MAX_TOKENS,
  defaultMainDeps,
  main,
  parseArgs,
  readyErrorOf,
  sampleOfEvents,
} from "./benchmark-ab.ts";
import type { BlindBundle, BlindJudgement, BlindVerdict } from "./benchmark-ab-blind.ts";
import {
  AB_ARMS,
  type AbArm,
  blindBundleOf,
  blindOrderOf,
  blindPromptMessagesOf,
  judgeBlindOf,
  parseArms,
  parseBlindVerdict,
} from "./benchmark-ab-blind.ts";
import {
  type AbJudgementRecord,
  type AbManifest,
  abReportMarkdownOf,
  type AbSample,
  type AbTurnRecord,
  summarizeAbOf,
  turnRecordOf,
} from "./benchmark-ab-report.ts";

const QUESTION: BenchmarkQuestion = {
  id: "q1",
  version: "v1",
  bookId: "b-1",
  scope: { kind: "book" },
  kind: "fact",
  text: "问题一？",
  expects: ["思考", "行动"],
  answerType: "short",
  answerable: true,
  mustCite: true,
  goldUnitIds: ["u-1", "u-2", "u-3"],
  costBudget: 12000,
  source: "test",
  sourceRef: "test",
};

const QUESTION_NO_GOLD: BenchmarkQuestion = {
  ...QUESTION,
  id: "q2",
  text: "问题二？",
  goldUnitIds: [],
  expects: ["观察"],
};

const GOOD_SAMPLE: AbSample = {
  answer: "思考之后行动，观察结果 [u-1][u-2]。",
  evidenceUnitIds: ["u-1", "u-2"],
  promptTokens: 100,
  completionTokens: 20,
  reasoningTokens: 5,
  modelCalls: 2,
  retrievalCalls: 1,
  retrievalMs: 120,
  totalMs: 1000,
  firstByteMs: 200,
  formatValid: true,
};

const SUITE: LoadedSuite = {
  suite: "v1",
  version: "v1",
  file: "questions.jsonl",
  sha256: "a".repeat(64),
  questions: [QUESTION, QUESTION_NO_GOLD],
};

const VERDICT: BlindVerdict = {
  sides: {
    jia: { factual: 5, coverage: 4, supported: 5, readability: 4, note: "甲" },
    yi: { factual: 3, coverage: 3, supported: 3, readability: 3, note: "乙" },
    bing: { factual: 4, coverage: 4, supported: 4, readability: 4, note: "丙" },
  },
  winner: "jia",
  why: "甲最完整",
};

function judgementOf(
  questionId: string,
  winner: AbArm | "tie" = "SAG-1",
  failed = false,
): AbJudgementRecord {
  const order = blindOrderOf(1, questionId, 1, [...AB_ARMS]);
  return {
    questionId,
    round: 1,
    slots: order.slots,
    armBySlot: order.armBySlot,
    judgeFailed: failed,
    verdict: failed ? null : VERDICT,
    winner: failed ? null : winner,
    ...(failed ? { judgeError: "非法 JSON" } : {}),
    promptTokens: failed ? 0 : 20,
    completionTokens: failed ? 0 : 10,
    reasoningTokens: 0,
  };
}

describe("参数解析", () => {
  test("缺省值：v1 / repeat 1 / seed 1 / 三臂 / dry-run", () => {
    expect(parseArgs([])).toStrictEqual({
      suite: "v1",
      repeat: 1,
      seed: 1,
      arms: ["SAG-1", "shallow-2", "bitter-3"],
      go: false,
      maxTokens: DEFAULT_AB_MAX_TOKENS,
    });
  });

  test("显式参数与子集臂", () => {
    expect(
      parseArgs([
        "--suite",
        "v0",
        "--repeat=2",
        "--seed=3",
        "--arms",
        "SAG-1,bitter-3",
        "--go",
        "--max-tokens=1000",
        "--price",
        "2.5",
        "--judge-model",
        "judge-x",
      ]),
    ).toStrictEqual({
      suite: "v0",
      repeat: 2,
      seed: 3,
      arms: ["SAG-1", "bitter-3"],
      go: true,
      maxTokens: 1000,
      pricePerKToken: 2.5,
      judgeModel: "judge-x",
    });
  });

  test("--arms 接受单臂（供 shallow-2 单臂验证）", () => {
    expect(parseArgs(["--arms", "shallow-2"])).toMatchObject({ arms: ["shallow-2"] });
  });

  test("非法参数抛错", () => {
    expect(() => parseArgs(["--repeat", "0"])).toThrow(/repeat/);
    expect(() => parseArgs(["--seed", "-1"])).toThrow(/seed/);
    expect(() => parseArgs(["--max-tokens", "0"])).toThrow(/max-tokens/);
    expect(() => parseArgs(["--price", "abc"])).toThrow(/price/);
    expect(() => parseArgs(["--judge-model", "  "])).toThrow(/judge-model/);
    expect(() => parseArms("SAG-1")).toThrow(/至少/);
    expect(() => parseArms("SAG-1,SAG-1")).toThrow(/重复/);
    expect(() => parseArms("SAG-1,ghost")).toThrow(/只认/);
    expect(() => parseArms("SAG-1,shallow-2,bitter-3,bitter-3")).toThrow(/最多|重复/);
  });

  test("--arms 兼容旧别名与大小写 / 连字符，归一到规范臂名", () => {
    expect(parseArms("deep1,shallow2,raw1")).toStrictEqual(["SAG-1", "shallow-2", "bitter-3"]);
    expect(parseArms("sag1,SHALLOW-2,RAW-1")).toStrictEqual(["SAG-1", "shallow-2", "bitter-3"]);
    expect(() => parseArms("deep1,SAG-1")).toThrow(/重复/);
  });

  test("--arms 的纯空白段剔除后不算一臂", () => {
    expect(parseArms("sag1, ,bitter3")).toStrictEqual(["SAG-1", "bitter-3"]);
  });
});

describe("盲评纯逻辑", () => {
  test("同一 (seed,题号,轮次) 顺序可复现，且是臂的排列", () => {
    const first = blindOrderOf(7, "q1", 1, [...AB_ARMS]);
    const again = blindOrderOf(7, "q1", 1, [...AB_ARMS]);
    expect(again).toStrictEqual(first);
    expect(first.slots).toStrictEqual(["jia", "yi", "bing"]);
    expect(Object.values(first.armBySlot).sort()).toStrictEqual([...AB_ARMS].sort());

    const two = blindOrderOf(7, "q1", 1, ["bitter-3", "SAG-1"]);
    expect(two.slots).toStrictEqual(["jia", "yi"]);
    expect(Object.values(two.armBySlot).sort()).toStrictEqual(["SAG-1", "bitter-3"]);
  });

  test("盲评材料只有甲乙丙、不含臂名；prompt 可解析", () => {
    const order = blindOrderOf(1, "q1", 1, [...AB_ARMS]);
    const sidesByArm: Record<string, BlindBundle["sides"][string]> = {};
    for (const arm of AB_ARMS) {
      sidesByArm[arm] = {
        answer: `答案 ${arm.length}`,
        citations: [{ unitId: `u-${arm.length}`, text: "引用正文" }],
      };
    }

    const bundle = blindBundleOf({
      questionId: "q1",
      round: 1,
      question: "问题一？",
      order,
      sidesByArm,
    });
    const dumped = JSON.stringify(bundle);
    for (const arm of AB_ARMS) {
      expect(dumped).not.toContain(arm);
    }

    const messages = blindPromptMessagesOf(bundle);
    const user = String(messages[1]?.content);
    expect(user).toContain("【答案甲】");
    expect(user).toContain("【答案乙】");
    expect(user).toContain("【答案丙】");
    expect(user).toContain("引用正文");
    const system = String(messages[0]?.content);
    expect(system).toContain("factual");
    expect(system).toContain("readability");
    expect(system).toContain('"bing"');
  });

  test("解析评委 JSON：合法通过，缺轴 / 越界 / 坏 winner 都抛", () => {
    const raw = {
      jia: { factual: 5, coverage: 4, supported: 5, readability: 4, note: "好" },
      yi: { factual: 3, coverage: 3, supported: 3, readability: 3 },
      bing: { factual: 4, coverage: 4, supported: 4, readability: 4, note: "中" },
      winner: "jia",
      why: "甲最好",
    };
    const parsed = parseBlindVerdict(raw, ["jia", "yi", "bing"]);
    expect(parsed.winner).toBe("jia");
    expect(parsed.sides["jia"]?.factual).toBe(5);
    expect(parsed.sides["yi"]?.note).toBe("");

    expect(() => parseBlindVerdict(null, ["jia"])).toThrow(/JSON 对象/);
    expect(() =>
      parseBlindVerdict({ ...raw, jia: { ...raw.jia, coverage: 6 } }, ["jia", "yi", "bing"]),
    ).toThrow(/coverage/);
    expect(() => parseBlindVerdict({ ...raw, yi: { factual: 3 } }, ["jia", "yi", "bing"])).toThrow(
      /缺失/,
    );
    expect(() => parseBlindVerdict({ ...raw, winner: "me" }, ["jia", "yi", "bing"])).toThrow(
      /winner/,
    );
  });

  test("judgeBlindOf 注入假客户端：成功记 token，失败折成 verdict null", async () => {
    const order = blindOrderOf(1, "q1", 1, [...AB_ARMS]);
    const bundle = blindBundleOf({
      questionId: "q1",
      round: 1,
      question: "问题一？",
      order,
      sidesByArm: {
        "SAG-1": { answer: "甲", citations: [] },
        "shallow-2": { answer: "乙", citations: [] },
        "bitter-3": { answer: "丙", citations: [] },
      },
    });
    const rawVerdict = {
      jia: VERDICT.sides["jia"],
      yi: VERDICT.sides["yi"],
      bing: VERDICT.sides["bing"],
      winner: VERDICT.winner,
      why: VERDICT.why,
    };
    const ok = await judgeBlindOf(
      {
        complete: async () => ({
          json: rawVerdict,
          usage: { prompt_tokens: 11, completion_tokens: 7, reasoning_tokens: 2 },
          model: "judge-x",
        }),
      },
      bundle,
    );
    expect(ok.verdict?.winner).toBe("jia");
    expect(ok.promptTokens).toBe(11);
    expect(ok.completionTokens).toBe(7);
    expect(ok.reasoningTokens).toBe(2);

    const failed = await judgeBlindOf(
      {
        complete: async () => {
          throw new Error("上游 500");
        },
      },
      bundle,
    );
    expect(failed.verdict).toBeNull();
    expect(failed.error).toContain("500");
    expect(failed.promptTokens).toBe(0);

    const badJson = await judgeBlindOf(
      {
        complete: async () => ({
          json: { winner: "jia" },
          usage: { prompt_tokens: 13, completion_tokens: 9, reasoning_tokens: 4 },
          model: "judge-x",
        }),
      },
      bundle,
    );
    expect(badJson.verdict).toBeNull();
    expect(badJson.error).toContain("jia");
    expect(badJson.promptTokens).toBe(13);
    expect(badJson.completionTokens).toBe(9);
    expect(badJson.reasoningTokens).toBe(4);
  });
});

describe("事件采样与 bitter-3 隔离", () => {
  test("只计 sag_search / raw_* 的检索耗时，web 不计", () => {
    const events: AgentLoopEvent[] = [
      {
        type: "step",
        step: {
          kind: "llm",
          round: 1,
          model: "m",
          durationMs: 500,
          usage: { prompt_tokens: 10, completion_tokens: 5, reasoning_tokens: 2 },
          stopReason: "tool",
          toolNames: [],
        },
      },
      {
        type: "step",
        step: {
          kind: "retrieval",
          round: 1,
          trace: {
            rounds: [],
            queries: [],
            durationMs: 120,
            degraded: false,
            scorer: "systemone",
          } as never,
        },
      },
      {
        type: "step",
        step: {
          kind: "tool",
          round: 1,
          name: "raw_search",
          query: "x",
          ok: true,
          durationMs: 30,
          evidenceIds: ["u-1"],
        },
      },
      {
        type: "step",
        step: {
          kind: "tool",
          round: 1,
          name: "web_search",
          query: "x",
          ok: true,
          durationMs: 999,
          evidenceIds: [],
        },
      },
      {
        type: "answer",
        text: "答案 [u-1]。",
        usage: { prompt_tokens: 10, completion_tokens: 5, reasoning_tokens: 2 },
        model: "m",
        evidence: [{ unitId: "u-1", page: 1 }],
      },
    ];
    const sample = sampleOfEvents(events, 1200, 200);
    expect(sample.modelCalls).toBe(1);
    expect(sample.retrievalCalls).toBe(2);
    expect(sample.retrievalMs).toBe(150);
    expect(sample.promptTokens).toBe(10);
    expect(sample.completionTokens).toBe(5);
    expect(sample.reasoningTokens).toBe(2);
    expect(sample.evidenceUnitIds).toStrictEqual(["u-1"]);
    expect(sample.totalMs).toBe(1200);
    expect(sample.firstByteMs).toBe(200);
    expect(sample.formatValid).toBe(true);

    const failed = sampleOfEvents(
      [{ type: "error", message: "模型超时", stage: "answer" }],
      100,
      null,
    );
    expect(failed.error).toBe("模型超时");
    expect(failed.answer).toBe("");
  });

  test("sag_search_by_llm 的成功与失败工具步都计 retrievalCalls / retrievalMs", () => {
    const events: AgentLoopEvent[] = [
      {
        type: "step",
        step: {
          kind: "tool",
          round: 1,
          name: "sag_search",
          query: "x",
          ok: false,
          durationMs: 40,
          evidenceIds: [],
        },
      },
      {
        type: "step",
        step: {
          kind: "tool",
          round: 1,
          name: "sag_search_by_llm",
          query: "x",
          ok: false,
          durationMs: 70,
          evidenceIds: [],
        },
      },
      {
        type: "step",
        step: {
          kind: "tool",
          round: 1,
          name: "sag_search_by_llm",
          query: "x",
          ok: true,
          durationMs: 30,
          evidenceIds: ["u-1"],
        },
      },
    ];
    const sample = sampleOfEvents(events, 500, null);
    expect(sample.retrievalCalls).toBe(3);
    expect(sample.retrievalMs).toBe(140);
  });

  test("bitter-3 的 search 恒抛错且不构造 sag / JEV 入口", async () => {
    let built = 0;
    const rawSearch = armSearchOf("bitter-3", () => {
      built += 1;
      return async () => ({ hits: [], trace: {} as never, truncated: false });
    });
    expect(built).toBe(0);
    await expect(rawSearch(["q"], 1)).rejects.toThrow(/bitter-3/);

    const sagSearch = armSearchOf("SAG-1", () => {
      built += 1;
      return async () => ({ hits: [], trace: {} as never, truncated: false });
    });
    expect(built).toBe(1);
    expect((await sagSearch(["q"], 1)).hits).toStrictEqual([]);
  });
});

describe("采集与 max-tokens", () => {
  test("单臂只采集样本、不盲评", async () => {
    let judgeCalls = 0;
    const result = await collectAbOf({
      questions: [QUESTION],
      repeat: 1,
      seed: 1,
      arms: ["shallow-2"],
      maxTokens: 100_000,
      runTurn: async () => GOOD_SAMPLE,
      judge: async () => {
        judgeCalls += 1;
        return { verdict: VERDICT, promptTokens: 20, completionTokens: 10, reasoningTokens: 0 };
      },
      excerptsOf: () => [],
    });
    expect(judgeCalls).toBe(0);
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0]?.arm).toBe("shallow-2");
    expect(result.turns[0]?.blind).toBeUndefined();
    expect(result.judgements).toStrictEqual([]);
  });

  test("三臂逐题跑完并盲评；盲材料不含臂名", async () => {
    const bundles: BlindBundle[] = [];
    const result = await collectAbOf({
      questions: [QUESTION],
      repeat: 1,
      seed: 1,
      arms: [...AB_ARMS],
      maxTokens: 100_000,
      runTurn: async ({ arm }) => ({
        ...GOOD_SAMPLE,
        answer: `${arm === "bitter-3" ? "丙" : arm === "SAG-1" ? "甲" : "乙"} 思考之后行动 [u-1]。`,
      }),
      judge: async (bundle): Promise<BlindJudgement> => {
        bundles.push(bundle);
        return {
          verdict: VERDICT,
          promptTokens: 20,
          completionTokens: 10,
          reasoningTokens: 0,
        };
      },
      excerptsOf: () => [],
    });

    expect(result.aborted).toBe(false);
    expect(result.turns).toHaveLength(3);
    expect(result.judgements).toHaveLength(1);
    expect(result.totalTokens).toBe(3 * 120 + 30);
    expect(Object.keys(bundles[0] as BlindBundle)).toStrictEqual([
      "questionId",
      "round",
      "question",
      "slots",
      "sides",
    ]);
    expect(Object.keys((bundles[0] as BlindBundle).sides)).toStrictEqual(["jia", "yi", "bing"]);
    expect(result.turns.every((turn) => turn.blind?.winner === "SAG-1")).toBe(true);
  });

  test("超 --max-tokens 即中止，保留已跑臂且不再盲评", async () => {
    let judgeCalls = 0;
    const result = await collectAbOf({
      questions: [QUESTION],
      repeat: 1,
      seed: 1,
      arms: [...AB_ARMS],
      maxTokens: 20,
      runTurn: async () => ({ ...GOOD_SAMPLE, promptTokens: 10, completionTokens: 5 }),
      judge: async () => {
        judgeCalls += 1;
        return { verdict: VERDICT, promptTokens: 1, completionTokens: 1, reasoningTokens: 0 };
      },
      excerptsOf: () => [],
    });
    expect(result.aborted).toBe(true);
    expect(result.abortReason).toContain("max-tokens");
    expect(result.turns).toHaveLength(2);
    expect(result.judgements).toHaveLength(0);
    expect(judgeCalls).toBe(0);
  });
});

describe("三臂汇总、配对 CI 与报告", () => {
  function turnsFor(): AbTurnRecord[] {
    const turns: AbTurnRecord[] = [];
    const order = blindOrderOf(1, "q1", 1, [...AB_ARMS]);
    for (const arm of AB_ARMS) {
      const sample = {
        ...GOOD_SAMPLE,
        promptTokens: arm === "bitter-3" ? 50 : 100,
        retrievalMs: arm === "bitter-3" ? 40 : 120,
      };
      const slot = Object.entries(order.armBySlot).find(([, value]) => value === arm)?.[0] as
        "jia" | "yi" | "bing";
      turns.push(
        turnRecordOf({
          question: QUESTION,
          round: 1,
          arm,
          sample,
          blind: {
            slot,
            scores: VERDICT.sides[slot] ?? null,
            winner: "SAG-1",
            judgeFailed: false,
          },
        }),
      );
      turns.push(turnRecordOf({ question: QUESTION_NO_GOLD, round: 1, arm, sample }));
    }

    return turns;
  }

  test("召回 / 精准按 gold 统计、成本与盲评均值、配对差 CI 都有值", () => {
    const summary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: [...AB_ARMS],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [QUESTION, QUESTION_NO_GOLD],
      turns: turnsFor(),
      judgements: [judgementOf("q1"), judgementOf("q2", "tie")],
      pricePerKToken: 2,
    });
    expect(summary.verdict).toBe("pass");
    expect(summary.turns).toBe(6);
    expect(summary.metrics).toHaveLength(3);
    for (const item of summary.metrics) {
      expect(item.goldTurns).toBe(1);
      expect(item.recallAt8).toBeCloseTo(2 / 3);
      expect(item.precisionAt8).toBe(1);
      expect(item.invalidCitations).toBe(0);
      expect(item.citedFromEvidenceMean).toBe(2);
      expect(item.passRate).toBe(1);
      expect(item.quality.judged).toBe(2);
      expect(item.estimatedCost).not.toBeNull();
    }

    const sag1 = summary.metrics.find((item) => item.arm === "SAG-1");
    expect(sag1?.quality.win).toBe(1);
    expect(sag1?.quality.tie).toBe(1);
    expect(sag1?.quality.winRate).toBe(0.5);

    const raw = summary.metrics.find((item) => item.arm === "bitter-3");
    expect(raw?.totalTokensTotal).toBe(2 * 70);
    expect(raw?.retrievalMsMean).toBe(40);
    expect(summary.judge.calls).toBe(2);
    expect(summary.judge.failureRate).toBe(0);
    expect(summary.cost.pricePerKToken).toBe(2);
    expect(summary.pairwise).toHaveLength(3);
    for (const pair of summary.pairwise) {
      expect(typeof pair.overall.diffMean).toBe("number");
      expect(pair.overall.ci).not.toBeNull();
      expect((pair.overall.ci?.low ?? 1) <= (pair.overall.ci?.high ?? -1)).toBe(true);
    }

    const shallowVsRaw = summary.pairwise.find(
      (pair) => pair.left === "shallow-2" && pair.right === "bitter-3",
    );
    expect(shallowVsRaw?.ties).toBe(1);
    expect(shallowVsRaw?.otherWins).toBe(1);

    expect(summary.conclusion.join("\n")).toContain("SAG-1");
    expect(summary.conclusion.join("\n")).toContain("召回@8");
  });

  test("judge 失败不计入质量均值且失败率落盘；error 轮次记 blocked", () => {
    const turns = turnsFor();
    const errorTurn = turnRecordOf({
      question: QUESTION,
      round: 1,
      arm: "bitter-3",
      sample: { ...GOOD_SAMPLE, error: "模型超时" },
    });
    const summary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: [...AB_ARMS],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [QUESTION, QUESTION_NO_GOLD],
      turns: [...turns, errorTurn],
      judgements: [judgementOf("q1"), judgementOf("q2", "SAG-1", true)],
    });
    expect(summary.judge.calls).toBe(2);
    expect(summary.judge.failures).toBe(1);
    expect(summary.judge.failureRate).toBe(0.5);
    expect(summary.verdict).toBe("blocked");
    expect(summary.blocking.join(" ")).toContain("error");
    expect(summary.cost.totalEstimatedCost).toBeNull();
  });

  test("report.md 含三臂并排表、盲评 CI 与逐题结果", () => {
    const summary = summarizeAbOf({
      suite: "v1",
      version: "v1",
      sha256: "a".repeat(64),
      seed: 1,
      repeat: 1,
      arms: [...AB_ARMS],
      createdAt: "2026-12-23T08:00:00+08:00",
      questions: [QUESTION, QUESTION_NO_GOLD],
      turns: turnsFor(),
      judgements: [judgementOf("q1")],
    });
    const manifest: AbManifest = {
      suite: "v1",
      version: "v1",
      dataset: { file: "questions.jsonl", sha256: "a".repeat(64) },
      arms: [...AB_ARMS],
      git: { sha: "deadbeef", dirty: false },
      corpus: {
        books: [{ bookId: "b-1", fileHash: "hash", unitCount: 10, lastUnitId: "u-10" }],
      },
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
      repeat: 1,
      env: {
        uptimeSeconds: 100,
        loadavg: 1,
        concurrentGates: 0,
        state: "idle",
        emptyLoad: true,
      },
      createdAt: "2026-12-23T08:00:00+08:00",
      hardLimit: { maxTokens: 2_000_000, pricePerKToken: null },
    };
    const report = abReportMarkdownOf(summary, manifest);
    expect(report).toContain("三臂并排表");
    expect(report).toContain("| 指标 | SAG-1 | shallow-2 | bitter-3 |");
    expect(report).toContain("recall@8");
    expect(report).toContain("precision@8");
    expect(report).toContain("检索耗时 p50 ms");
    expect(report).toContain("检索耗时 p90 ms");
    expect(report).toContain("其它臂胜");
    expect(report).toContain("95% CI");
    expect(report).toContain("judge-x");
    expect(report).toContain("逐题结果");
    expect(report).toContain("q1");
    expect(report).toContain("## 结论");
  });
});

describe("main 入口", () => {
  function depsOf(overrides: Partial<AbMainDeps> = {}) {
    const written = new Map<string, string>();
    const output: string[] = [];
    let prepared = 0;
    let collected = 0;
    let readyChecked = 0;
    const deps: AbMainDeps = {
      write: (text) => output.push(text),
      writeError: (text) => output.push(text),
      loadSuite: async () => SUITE,
      prepareCorpus: async () => {
        prepared += 1;
        return {
          books: [{ bookId: "b-1", fileHash: "hash", unitCount: 10, lastUnitId: "u-10" }],
        };
      },
      collect: async (request: CollectAbRequest) => {
        collected += 1;
        const turns = request.questions.flatMap((question) =>
          request.arms.map((arm) => turnRecordOf({ question, round: 1, arm, sample: GOOD_SAMPLE })),
        );
        return { turns, judgements: [], totalTokens: turns.length * 120, aborted: false };
      },
      writeFile: async (path, text) => {
        written.set(path, text);
      },
      now: () => new Date("2026-12-23T00:00:00.000Z"),
      configOf: (judgeModel) => ({
        provider: "deepseek",
        model: "deepseek-flash",
        thinkingLevel: "off",
        judgeModel: judgeModel ?? "judge-x",
        judgePromptVersion: "benchmark-ab-blind-v1",
        judgeSelf: false,
      }),
      envOf: () => ({
        uptimeSeconds: 100,
        loadavg: 1,
        concurrentGates: 0,
        state: "idle",
        emptyLoad: true,
      }),
      gitOf: () => ({ sha: "deadbeef", dirty: false }),
      checkReady: () => {
        readyChecked += 1;
        return null;
      },
      ...overrides,
    };
    return {
      deps,
      written,
      output,
      prepared: () => prepared,
      collected: () => collected,
      readyChecked: () => readyChecked,
    };
  }

  test("加载 deprecated 题集给出提示且仍可 dry-run", async () => {
    const world = depsOf({
      loadSuite: async () => ({
        ...SUITE,
        deprecated: true,
        deprecatedAt: "2026-12-23",
        deprecatedReason: "自建数据集不再用于 benchmark，改用公开集",
      }),
    });
    const code = await main(["--suite", "v1", "--arms", "SAG-1,shallow-2,bitter-3"], world.deps);
    expect(code).toBe(0);
    expect(world.output.join("")).toContain(
      "警告：题集 v1 已弃用（2026-12-23）：自建数据集不再用于 benchmark，改用公开集",
    );
  });

  test("dry-run 打印三臂估算，不检查 key、不读库、不采集、不写 stderr", async () => {
    let errorWrites = 0;
    const world = depsOf({
      writeError: () => {
        errorWrites += 1;
      },
    });
    const code = await main(["--suite", "v1", "--arms", "SAG-1,shallow-2,bitter-3"], world.deps);
    expect(code).toBe(0);
    expect(errorWrites).toBe(0);
    expect(world.collected()).toBe(0);
    expect(world.prepared()).toBe(0);
    expect(world.readyChecked()).toBe(0);
    const text = world.output.join("");
    expect(text).toContain("3 臂");
    expect(text).toContain("2 次盲评");
    expect(text).toContain("dry-run");
  });

  test("--go 写四个产物，manifest / summary / report 形状正确", async () => {
    const world = depsOf();
    const code = await main(
      [
        "--suite",
        "v1",
        "--arms",
        "SAG-1,shallow-2,bitter-3",
        "--go",
        "--judge-model",
        "judge-x",
        "--price",
        "2",
        "--seed",
        "5",
      ],
      world.deps,
    );
    expect(code).toBe(0);
    const paths = [...world.written.keys()];
    expect(paths.some((path) => path.endsWith("/manifest.json"))).toBe(true);
    expect(paths.some((path) => path.endsWith("/turns.jsonl"))).toBe(true);
    expect(paths.some((path) => path.endsWith("/summary.json"))).toBe(true);
    expect(paths.some((path) => path.endsWith("/report.md"))).toBe(true);

    const manifestPath = paths.find((path) => path.endsWith("/manifest.json")) as string;
    const manifest = JSON.parse(world.written.get(manifestPath) as string) as AbManifest;
    expect(manifest.arms).toStrictEqual(["SAG-1", "shallow-2", "bitter-3"]);
    expect(manifest.judge.enabled).toBe(true);
    expect(manifest.judge.model).toBe("judge-x");
    expect(manifest.judge.promptVersion).toBe("benchmark-ab-blind-v1");
    expect(manifest.seed).toBe(5);
    expect(manifest.hardLimit.pricePerKToken).toBe(2);

    const turnsPath = paths.find((path) => path.endsWith("/turns.jsonl")) as string;
    expect(world.written.get(turnsPath)?.trim().split("\n")).toHaveLength(6);

    const summaryPath = paths.find((path) => path.endsWith("/summary.json")) as string;
    const summary = JSON.parse(world.written.get(summaryPath) as string) as {
      arms: string[];
      verdict: string;
      metrics: { arm: string }[];
    };
    expect(summary.arms).toStrictEqual(["SAG-1", "shallow-2", "bitter-3"]);
    expect(summary.verdict).toBe("pass");
    expect(summary.metrics).toHaveLength(3);

    const reportPath = paths.find((path) => path.endsWith("/report.md")) as string;
    expect(world.written.get(reportPath)).toContain("三臂并排表");
  });

  test("--go 有 error 轮次退出 1；缺 key / 参数错 / 读题集错退出 2", async () => {
    const errorWorld = depsOf({
      collect: async (request) => {
        const turns = request.questions.map((question) =>
          turnRecordOf({
            question,
            round: 1,
            arm: "SAG-1",
            sample: { ...GOOD_SAMPLE, error: "模型超时" },
          }),
        );
        return { turns, judgements: [], totalTokens: 1, aborted: false };
      },
    });
    expect(await main(["--suite", "v1", "--go"], errorWorld.deps)).toBe(1);

    const notReady = depsOf({ checkReady: () => "缺 key" });
    expect(await main(["--suite", "v1", "--go"], notReady.deps)).toBe(2);
    expect(notReady.collected()).toBe(0);

    expect(await main(["--repeat", "0"], depsOf().deps)).toBe(2);
    expect(await main(["--arms", "ghost"], depsOf().deps)).toBe(2);

    const badSuite = depsOf({
      loadSuite: async () => {
        throw new Error("没有题集 v9");
      },
    });
    expect(await main(["--suite", "v9"], badSuite.deps)).toBe(2);
  });
});

describe("configOf 与 readyErrorOf（读 viper，配置逐分支）", () => {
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

  const LLM_OK = {
    "llm.provider": "deepseek",
    "deepseek.base_url": "https://api.example",
    "deepseek.api_key": "k",
    "deepseek.model": "custom-model",
  };
  const JUDGE_KEY_EMPTY = {
    "retrieval.systemone.client": "siliconflow",
    "siliconflow.api_key": "",
  };
  const JUDGE_KEY_OK = {
    "retrieval.systemone.client": "siliconflow",
    "siliconflow.api_key": "judge-key",
  };
  const MISSING_LLM = "没有配置 LLM：在 res/config/secrets.local.yml 里填 deepseek.api_key，再重启";
  const MISSING_JUDGE = "缺证据评判器的 key（retrieval.systemone 那一段的 api_key）：无法检索";

  test("configOf：provider / model 透传，judgeModel 覆盖与回落，judgeSelf 随同模型翻转", () => {
    withViperStrings(LLM_OK, () => {
      const fallback = configOf();
      expect(fallback.provider).toBe("deepseek");
      expect(fallback.model).toBe("custom-model");
      expect(fallback.judgeModel).toBe("custom-model");
      expect(fallback.thinkingLevel).toBe("off");
      expect(fallback.judgeSelf).toBe(true);

      const overridden = configOf("judge-x");
      expect(overridden.judgeModel).toBe("judge-x");
      expect(overridden.judgeSelf).toBe(false);
    });
  });

  test("configOf：provider 与模型都没配时回落 null / deepseek-flash", () => {
    withViperStrings({}, () => {
      const config = configOf();
      expect(config.provider).toBe(null);
      expect(config.model).toBe("deepseek-flash");
    });
  });

  test("readyErrorOf：base_url 与 api_key 缺一即报缺 key 文案", () => {
    withViperStrings({ "llm.provider": "deepseek", "deepseek.api_key": "k" }, () => {
      expect(readyErrorOf([...AB_ARMS], "judge-x")).toBe(MISSING_LLM);
    });

    withViperStrings(
      { "llm.provider": "deepseek", "deepseek.base_url": "https://api.example" },
      () => {
        expect(readyErrorOf([...AB_ARMS], "judge-x")).toBe(MISSING_LLM);
      },
    );
  });

  test("readyErrorOf：非 bitter 臂缺评判器 key 报评判器文案，bitter 单臂不要求评判器", () => {
    withViperStrings({ ...LLM_OK, ...JUDGE_KEY_EMPTY }, () => {
      expect(readyErrorOf(["SAG-1"])).toBe(MISSING_JUDGE);
      expect(readyErrorOf(["SAG-1", "bitter-3"])).toBe(MISSING_JUDGE);
      expect(readyErrorOf(["bitter-3"], "judge-x")).toBe(null);
    });
  });

  test("readyErrorOf：评委异于被测模型 → null，同模型 → 拒绝自评", () => {
    withViperStrings({ ...LLM_OK, ...JUDGE_KEY_OK }, () => {
      expect(readyErrorOf(["SAG-1", "shallow-2"], "judge-x")).toBe(null);
      expect(readyErrorOf(["SAG-1", "shallow-2"], "custom-model")).toBe(
        "评委模型不能等于被测模型（custom-model）：用 --judge-model 指定不同模型",
      );
    });
  });

  test("writeArtifact 建缺失的父目录后落盘", async () => {
    const dir = await mkdtemp(join(tmpdir(), "benchmark-ab-artifact-"));
    try {
      const path = join(dir, "nested", "deeper", "manifest.json");
      await defaultMainDeps().writeFile(path, "{}");
      expect(await readFile(path, "utf8")).toBe("{}");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
