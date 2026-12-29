import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, spyOn, test } from "bun:test";

import type { AgentLoopEvent } from "../../app/chat/agent-loop.ts";
import type { BenchmarkQuestion, LoadedSuite } from "./benchmark.ts";
import {
  type AbMainDeps,
  armSearchOf,
  collectAbOf,
  type CollectAbRequest,
  defaultMainDeps,
  estimateAbOf,
  main,
  parseArgs,
  sampleOfEvents,
} from "./benchmark-ab.ts";
import type { BlindBundle, BlindJudgement, BlindVerdict } from "./benchmark-ab-blind.ts";
import { AB_ARMS, type AbArm, blindOrderOf, type JudgeSideScore } from "./benchmark-ab-blind.ts";
import {
  type AbJudgementRecord,
  type AbSample,
  type AbTurnRecord,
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
  questions: [QUESTION],
};

const SIDE = (score: number): JudgeSideScore => ({
  factual: score,
  coverage: score,
  supported: score,
  readability: score,
  note: "",
});

const VERDICT: BlindVerdict = {
  sides: {
    jia: SIDE(5),
    yi: SIDE(3),
    bing: SIDE(4),
  },
  winner: "jia",
  why: "甲最完整",
};

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

function makeDeps(overrides: Partial<AbMainDeps> = {}) {
  const written = new Map<string, string>();
  const output: string[] = [];
  const readyRequests: unknown[] = [];
  const collectRequests: CollectAbRequest[] = [];
  const prepareRequests: unknown[] = [];
  const deps: AbMainDeps = {
    write: (text) => output.push(text),
    writeError: (text) => output.push(text),
    loadSuite: async () => SUITE,
    prepareCorpus: async (request) => {
      prepareRequests.push(request);
      return {
        books: [{ bookId: "b-1", fileHash: "hash", unitCount: 10, lastUnitId: "u-10" }],
      };
    },
    collect: async (request) => {
      collectRequests.push(request);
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
    checkReady: (request) => {
      readyRequests.push(request);
      return null;
    },
    ...overrides,
  };
  return { deps, written, output, readyRequests, collectRequests, prepareRequests };
}

describe("参数解析的缺值、等号与边界", () => {
  test("flag 缺值、下一项以 -- 开头、等号空值都报原文", () => {
    expect(() => parseArgs(["--suite"])).toThrow("--suite 需要一个值");
    expect(() => parseArgs(["--suite", "--go"])).toThrow("--suite 需要一个值");
    expect(() => parseArgs(["--arms="])).toThrow("--arms 需要一个值");
    expect(() => parseArgs(["--judge-model="])).toThrow("--judge-model 需要一个值");
  });

  test("最小合法边界：repeat 1 / seed 0 / price 0 / max-tokens 1", () => {
    expect(
      parseArgs(["--repeat", "1", "--seed", "0", "--price", "0", "--max-tokens", "1"]),
    ).toStrictEqual({
      suite: "v1",
      repeat: 1,
      seed: 0,
      arms: [...AB_ARMS],
      go: false,
      maxTokens: 1,
      pricePerKToken: 0,
    });
  });

  test("非法整数与价格给原文", () => {
    expect(() => parseArgs(["--repeat", "0"])).toThrow('--repeat 要是 ≥1 的整数，收到 "0"');
    expect(() => parseArgs(["--seed", "-1"])).toThrow('--seed 要是 ≥0 的整数，收到 "-1"');
    expect(() => parseArgs(["--max-tokens", "0"])).toThrow('--max-tokens 要是 ≥1 的整数，收到 "0"');
    expect(() => parseArgs(["--price", "abc"])).toThrow('--price 要是 ≥0 的数字，收到 "abc"');
    expect(() => parseArgs(["--price", "-1"])).toThrow('--price 要是 ≥0 的数字，收到 "-1"');
  });
});

describe("estimateAbOf 精确算数与成本", () => {
  test("多题多轮多臂与有价格", () => {
    expect(estimateAbOf(3, 2, 3, 1000, 2)).toStrictEqual({
      questions: 3,
      repeat: 2,
      arms: 3,
      rounds: 18,
      judgeCalls: 6,
      estimatedCalls: 60,
      estimatedTokens: 171_000,
      maxTokens: 1000,
      estimatedCost: 342,
    });
  });

  test("无价格 estimatedCost 为 null", () => {
    expect(estimateAbOf(1, 1, 2, 100).estimatedCost).toBeNull();
  });
});

describe("sampleOfEvents 边界", () => {
  test("重复 evidence 去重、未知事件忽略、无 error 键", () => {
    const events = [
      {
        type: "answer",
        text: "答案 [u-1]。",
        usage: {},
        model: "m",
        evidence: [{ unitId: "u-1" }, { unitId: "u-1" }, { unitId: "u-2" }],
      },
      { type: "other" },
    ] as unknown as AgentLoopEvent[];
    const sample = sampleOfEvents(events, 10, 5);
    expect(sample.evidenceUnitIds).toStrictEqual(["u-1", "u-2"]);
    expect("error" in sample).toBe(false);
    expect(
      sampleOfEvents([{ type: "error", message: "坏了", stage: "answer" }], 1, null),
    ).toStrictEqual({
      answer: "",
      evidenceUnitIds: [],
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      modelCalls: 0,
      retrievalCalls: 0,
      retrievalMs: 0,
      totalMs: 1,
      firstByteMs: null,
      formatValid: true,
      error: "坏了",
    });
  });

  test("bitter-3 搜索报错原文", async () => {
    const search = armSearchOf("bitter-3", () => async () => {
      throw new Error("不应构造");
    });
    await expect(search(["q"], 1)).rejects.toThrow(
      "bitter-3 只走原始工具，不应调用 sag_search / JEV",
    );
  });
});

describe("collectAbOf 盲评映射与 max-tokens 边界", () => {
  test("成功轮：bundle 内容、judge 失败/错误字段与 judge 调用入参", async () => {
    const bundles: BlindBundle[] = [];
    const runArgs: unknown[] = [];
    const result = await collectAbOf({
      questions: [QUESTION],
      repeat: 1,
      seed: 1,
      arms: ["SAG-1", "shallow-2"],
      maxTokens: 100_000,
      runTurn: async (arg) => {
        runArgs.push(arg);
        return { ...GOOD_SAMPLE, answer: `${arg.arm} 答案 [u-1]。` };
      },
      judge: async (bundle): Promise<BlindJudgement> => {
        bundles.push(bundle);
        return {
          verdict: { ...VERDICT, winner: "jia" },
          promptTokens: 5,
          completionTokens: 2,
          reasoningTokens: 1,
        };
      },
      excerptsOf: (ids) => ids.map((id) => ({ unitId: id, text: `正文-${id}` })),
    });
    expect(runArgs).toStrictEqual([
      { question: QUESTION, round: 1, arm: "SAG-1" },
      { question: QUESTION, round: 1, arm: "shallow-2" },
    ]);
    expect(bundles).toHaveLength(1);
    const order = blindOrderOf(1, QUESTION.id, 1, ["SAG-1", "shallow-2"]);
    expect(bundles[0]?.sides).toStrictEqual({
      jia: {
        answer: `${order.armBySlot["jia"]} 答案 [u-1]。`,
        citations: [{ unitId: "u-1", text: "正文-u-1" }],
      },
      yi: {
        answer: `${order.armBySlot["yi"]} 答案 [u-1]。`,
        citations: [{ unitId: "u-1", text: "正文-u-1" }],
      },
    });
    const judgement = result.judgements[0] as AbJudgementRecord;
    expect(judgement.judgeFailed).toBe(false);
    expect(judgement.verdict?.winner).toBe("jia");
    expect(judgement.winner).toBe(order.armBySlot["jia"] as AbArm);
    expect("judgeError" in judgement).toBe(false);
    const deepTurn = result.turns.find((turn) => turn.arm === "SAG-1") as AbTurnRecord;
    expect(deepTurn.blind?.judgeFailed).toBe(false);
    expect(deepTurn.blind?.winner).toBe(order.armBySlot["jia"] as AbArm);
    expect(deepTurn.blind?.scores).toStrictEqual(VERDICT.sides["jia"] as JudgeSideScore);
    expect("judgeError" in (deepTurn.blind ?? {})).toBe(false);
  });

  test("judge 返回 verdict null：judgeFailed / judgeError / scores null 全落盘", async () => {
    const base = {
      questions: [QUESTION],
      repeat: 1,
      seed: 1,
      arms: ["SAG-1", "shallow-2"] as AbArm[],
      maxTokens: 100_000,
      runTurn: async () => GOOD_SAMPLE,
      excerptsOf: () => [],
    };
    const failed = await collectAbOf({
      ...base,
      judge: async () => ({
        verdict: null,
        error: "坏 JSON",
        promptTokens: 1,
        completionTokens: 2,
        reasoningTokens: 3,
      }),
    });
    const judgement = failed.judgements[0] as AbJudgementRecord;
    expect(judgement.judgeFailed).toBe(true);
    expect(judgement.verdict).toBeNull();
    expect(judgement.winner).toBeNull();
    expect(judgement.judgeError).toBe("坏 JSON");
    for (const turn of failed.turns) {
      expect(turn.blind?.judgeFailed).toBe(true);
      expect(turn.blind?.winner).toBeNull();
      expect(turn.blind?.scores).toBeNull();
      expect(turn.blind?.judgeError).toBe("坏 JSON");
    }

    const noError = await collectAbOf({
      ...base,
      judge: async () => ({
        verdict: null,
        promptTokens: 1,
        completionTokens: 2,
        reasoningTokens: 3,
      }),
    });
    const noErrorJudgement = noError.judgements[0] as AbJudgementRecord;
    expect("judgeError" in noErrorJudgement).toBe(false);
    for (const turn of noError.turns) {
      expect("judgeError" in (turn.blind ?? {})).toBe(false);
    }

    const tie = await collectAbOf({
      ...base,
      judge: async () => ({
        verdict: { ...VERDICT, winner: "tie" },
        promptTokens: 1,
        completionTokens: 2,
        reasoningTokens: 3,
      }),
    });
    expect(tie.judgements[0]?.winner).toBe("tie");
  });

  test("臂内超过 max-tokens 立即中止，保留部分 turns 内容与原文", async () => {
    const result = await collectAbOf({
      questions: [QUESTION],
      repeat: 1,
      seed: 1,
      arms: [...AB_ARMS],
      maxTokens: 20,
      runTurn: async ({ arm }) =>
        arm === "bitter-3"
          ? GOOD_SAMPLE
          : { ...GOOD_SAMPLE, promptTokens: 10, completionTokens: 5 },
      judge: async () => {
        throw new Error("不应盲评");
      },
      excerptsOf: () => [],
    });
    expect(result.aborted).toBe(true);
    expect(result.abortReason).toBe("超过 --max-tokens 硬上限（30 > 20）");
    expect(result.judgements).toStrictEqual([]);
    expect(result.turns.map((turn) => turn.arm)).toStrictEqual(["SAG-1", "shallow-2"]);
    expect(result.turns.every((turn) => turn.blind === undefined)).toBe(true);
    expect("abortReason" in result).toBe(true);
  });

  test("臂内 token 恰好等于 max-tokens 不中止", async () => {
    const result = await collectAbOf({
      questions: [QUESTION],
      repeat: 1,
      seed: 1,
      arms: ["SAG-1", "shallow-2"],
      maxTokens: 20,
      runTurn: async () => ({ ...GOOD_SAMPLE, promptTokens: 10, completionTokens: 0 }),
      judge: async () => ({
        verdict: VERDICT,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
      }),
      excerptsOf: () => [],
    });
    expect(result.aborted).toBe(false);
    expect(result.turns).toHaveLength(2);
    expect("abortReason" in result).toBe(false);
  });

  test("下一轮前 totalTokens ≥ max-tokens 用 ≥ 文案中止", async () => {
    let runCalls = 0;
    const result = await collectAbOf({
      questions: [QUESTION],
      repeat: 2,
      seed: 1,
      arms: ["SAG-1", "shallow-2"],
      maxTokens: 20,
      runTurn: async () => {
        runCalls += 1;
        return { ...GOOD_SAMPLE, promptTokens: 10, completionTokens: 0 };
      },
      judge: async () => ({
        verdict: VERDICT,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
      }),
      excerptsOf: () => [],
    });
    expect(result.aborted).toBe(true);
    expect(result.abortReason).toBe("超过 --max-tokens 硬上限（20 ≥ 20）");
    expect(runCalls).toBe(2);
    expect(result.turns).toHaveLength(2);
  });

  test("评委 token 把总计数推过上限也中止（> 文案）", async () => {
    const result = await collectAbOf({
      questions: [QUESTION],
      repeat: 1,
      seed: 1,
      arms: ["SAG-1", "shallow-2"],
      maxTokens: 20,
      runTurn: async () => ({ ...GOOD_SAMPLE, promptTokens: 10, completionTokens: 0 }),
      judge: async () => ({
        verdict: VERDICT,
        promptTokens: 5,
        completionTokens: 0,
        reasoningTokens: 0,
      }),
      excerptsOf: () => [],
    });
    expect(result.aborted).toBe(true);
    expect(result.abortReason).toBe("超过 --max-tokens 硬上限（25 > 20）");
    expect(result.judgements).toHaveLength(1);
  });

  test("跨轮累计后当轮超限：exceeded 文案用当轮 tokens 而非累计", async () => {
    const result = await collectAbOf({
      questions: [QUESTION],
      repeat: 2,
      seed: 1,
      arms: ["SAG-1", "shallow-2"],
      maxTokens: 15,
      runTurn: async ({ round }) => ({
        ...GOOD_SAMPLE,
        promptTokens: round === 1 ? 5 : 10,
        completionTokens: 0,
      }),
      judge: async () => ({
        verdict: VERDICT,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
      }),
      excerptsOf: () => [],
    });
    expect(result.aborted).toBe(true);
    expect(result.abortReason).toBe("超过 --max-tokens 硬上限（20 > 15）");
    expect(result.turns).toHaveLength(4);
    expect(result.judgements).toHaveLength(1);
  });
});

describe("main 的 dry-run 原文与产物路径", () => {
  test("dry-run 有价格 / 无价格逐字输出", async () => {
    const withPrice = makeDeps();
    expect(
      await main(
        ["--suite", "v1", "--arms", "SAG-1,shallow-2", "--repeat", "2", "--price", "2"],
        withPrice.deps,
      ),
    ).toBe(0);
    expect(withPrice.output.join("")).toBe(
      [
        "suite v1：1 题 × 2 轮 × 2 臂（SAG-1 / shallow-2）= 4 轮真实问答 + 2 次盲评",
        "估算模型调用：约 14 次（每轮问答约 3 次 + 每轮盲评 1 次）",
        "估算 token：约 39000（每轮问答约 9000 + 每轮盲评约 1500；硬上限 2000000）",
        "估算金额：约 78.0000（price=2 /K token）",
        "  q1 [fact] 问题一？",
        "dry-run：不发请求、不开库、不花钱；确认后加 --go。",
        "",
      ].join("\n"),
    );

    const noPrice = makeDeps();
    expect(await main(["--suite", "v1"], noPrice.deps)).toBe(0);
    expect(noPrice.output.join("")).toBe(
      [
        "suite v1：1 题 × 1 轮 × 3 臂（SAG-1 / shallow-2 / bitter-3）= 3 轮真实问答 + 1 次盲评",
        "估算模型调用：约 10 次（每轮问答约 3 次 + 每轮盲评 1 次）",
        "估算 token：约 28500（每轮问答约 9000 + 每轮盲评约 1500；硬上限 2000000）",
        "  q1 [fact] 问题一？",
        "dry-run：不发请求、不开库、不花钱；确认后加 --go。",
        "",
      ].join("\n"),
    );
  });

  test("--go 路径精确为东八区时刻目录，manifest 与 summary 形状完整", async () => {
    const world = makeDeps();
    expect(
      await main(
        [
          "--suite",
          "v1",
          "--arms",
          "SAG-1,shallow-2",
          "--go",
          "--judge-model",
          "judge-y",
          "--price",
          "2",
        ],
        world.deps,
      ),
    ).toBe(0);
    expect([...world.written.keys()].sort()).toStrictEqual(
      [
        "reports/benchmark/2026-12-23T08-00-00/manifest.json",
        "reports/benchmark/2026-12-23T08-00-00/report.md",
        "reports/benchmark/2026-12-23T08-00-00/summary.json",
        "reports/benchmark/2026-12-23T08-00-00/turns.jsonl",
      ].sort(),
    );
    const manifestText = world.written.get(
      "reports/benchmark/2026-12-23T08-00-00/manifest.json",
    ) as string;
    const manifest = JSON.parse(manifestText);
    expect(manifest.dataset).toStrictEqual({ file: "questions.jsonl", sha256: "a".repeat(64) });
    expect(manifest.config).toStrictEqual({
      provider: "deepseek",
      model: "deepseek-flash",
      thinkingLevel: "off",
      judgeModel: "judge-y",
      judgePromptVersion: "benchmark-ab-blind-v1",
      judgeSelf: false,
    });
    expect(manifest.judge).toStrictEqual({
      enabled: true,
      model: "judge-y",
      promptVersion: "benchmark-ab-blind-v1",
      self: false,
    });
    expect(manifest.hardLimit).toStrictEqual({ maxTokens: 2_000_000, pricePerKToken: 2 });
    const summary = JSON.parse(
      world.written.get("reports/benchmark/2026-12-23T08-00-00/summary.json") as string,
    );
    expect(summary.cost.pricePerKToken).toBe(2);
    expect(world.output.join("")).toBe(
      ["落盘：reports/benchmark/2026-12-23T08-00-00", "结论：pass", ""].join("\n"),
    );
    expect(world.readyRequests).toStrictEqual([
      { arms: ["SAG-1", "shallow-2"], judgeModel: "judge-y" },
    ]);
    expect(world.collectRequests).toStrictEqual([
      {
        questions: [QUESTION],
        repeat: 1,
        seed: 1,
        arms: ["SAG-1", "shallow-2"],
        maxTokens: 2_000_000,
        judgeModel: "judge-y",
      },
    ]);
    expect(world.prepareRequests).toStrictEqual([
      { questions: [QUESTION], arms: ["SAG-1", "shallow-2"] },
    ]);
  });

  test("--go 各失败路径原文与无 judgeModel 时省略键", async () => {
    const badArgs = makeDeps();
    expect(await main(["--repeat", "0"], badArgs.deps)).toBe(2);
    expect(badArgs.output.join("")).toBe('--repeat 要是 ≥1 的整数，收到 "0"\n');

    const badSuite = makeDeps({
      loadSuite: async () => {
        throw new Error("没有题集 v9");
      },
    });
    expect(await main(["--suite", "v9"], badSuite.deps)).toBe(2);
    expect(badSuite.output.join("")).toBe("没有题集 v9\n");

    const readyRequests: unknown[] = [];
    const notReady = makeDeps({
      checkReady: (request) => {
        readyRequests.push(request);
        return "缺 key";
      },
    });
    expect(await main(["--suite", "v1", "--go"], notReady.deps)).toBe(2);
    expect(notReady.output.join("")).toBe("缺 key\n");
    expect(readyRequests).toStrictEqual([{ arms: [...AB_ARMS] }]);
    expect(notReady.collectRequests).toStrictEqual([]);

    let badCorpusCalls = 0;
    const badCorpus = makeDeps({
      prepareCorpus: async () => {
        badCorpusCalls += 1;
        throw new Error("同步失败");
      },
    });
    expect(await main(["--suite", "v1", "--go"], badCorpus.deps)).toBe(2);
    expect(badCorpus.output.join("")).toBe("同步失败\n");
    expect(badCorpusCalls).toBe(1);

    const badCollect = makeDeps({
      collect: async () => {
        throw "采集坏了";
      },
    });
    expect(await main(["--suite", "v1", "--go"], badCollect.deps)).toBe(2);
    expect(badCollect.output.join("")).toBe("采集坏了\n");
  });

  test("--go 空 turns 写空串、非空 turns 逐行加换行，aborted 原因与无价格分支", async () => {
    const empty = makeDeps({
      collect: async () => ({ turns: [], judgements: [], totalTokens: 0, aborted: false }),
    });
    expect(await main(["--suite", "v1", "--go"], empty.deps)).toBe(0);
    expect(empty.written.get("reports/benchmark/2026-12-23T08-00-00/turns.jsonl")).toBe("");
    const summary = JSON.parse(
      empty.written.get("reports/benchmark/2026-12-23T08-00-00/summary.json") as string,
    );
    expect(summary.cost.pricePerKToken).toBeNull();
    expect(empty.output.join("")).toBe("落盘：reports/benchmark/2026-12-23T08-00-00\n结论：pass\n");

    const nonEmpty = makeDeps();
    expect(await main(["--suite", "v1", "--go"], nonEmpty.deps)).toBe(0);
    const turnsText = nonEmpty.written.get(
      "reports/benchmark/2026-12-23T08-00-00/turns.jsonl",
    ) as string;
    expect(turnsText.split("\n")).toHaveLength(4);
    expect(turnsText.endsWith("\n")).toBe(true);

    const aborted = makeDeps({
      collect: async () => ({
        turns: [],
        judgements: [],
        totalTokens: 5,
        aborted: true,
        abortReason: "自定义中止",
      }),
    });
    expect(await main(["--suite", "v1", "--go"], aborted.deps)).toBe(1);
    expect(aborted.output.join("")).toBe(
      "落盘：reports/benchmark/2026-12-23T08-00-00\n结论：blocked（自定义中止）\n",
    );
    const abortedSummary = JSON.parse(
      aborted.written.get("reports/benchmark/2026-12-23T08-00-00/summary.json") as string,
    );
    expect(abortedSummary.blocking).toStrictEqual(["自定义中止"]);
  });

  test("无 abortReason 的 aborted 用默认文案", async () => {
    const world = makeDeps({
      collect: async () => ({ turns: [], judgements: [], totalTokens: 0, aborted: true }),
    });
    expect(await main(["--suite", "v1", "--go"], world.deps)).toBe(1);
    expect(world.output.join("")).toBe(
      "落盘：reports/benchmark/2026-12-23T08-00-00\n结论：blocked（运行中止）\n",
    );
  });

  test("多个阻断项用分号连接；无 judgeModel 时 collect 请求省略键", async () => {
    const world = makeDeps({
      collect: async (request) => {
        world.collectRequests.push(request);
        return {
          turns: [
            turnRecordOf({
              question: QUESTION,
              round: 1,
              arm: "SAG-1",
              sample: { ...GOOD_SAMPLE, error: "模型超时" },
            }),
          ],
          judgements: [],
          totalTokens: 1,
          aborted: true,
          abortReason: "自定义中止",
        };
      },
    });
    expect(await main(["--suite", "v1", "--go"], world.deps)).toBe(1);
    expect(world.readyRequests).toStrictEqual([{ arms: [...AB_ARMS] }]);
    expect(world.collectRequests).toStrictEqual([
      {
        questions: [QUESTION],
        repeat: 1,
        seed: 1,
        arms: [...AB_ARMS],
        maxTokens: 2_000_000,
      },
    ]);
    expect(world.output.join("")).toBe(
      "落盘：reports/benchmark/2026-12-23T08-00-00\n结论：blocked（自定义中止；存在 error 轮次：1）\n",
    );
  });
});

describe("defaultMainDeps 默认装配", () => {
  test("完整 key 集合与可调用回调", async () => {
    const deps = defaultMainDeps();
    expect(Object.keys(deps).sort()).toStrictEqual(
      [
        "write",
        "writeError",
        "loadSuite",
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
      deps.write("out");
      expect(outSpy).toHaveBeenCalledWith("out");
    } finally {
      outSpy.mockRestore();
    }

    const errSpy = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      deps.writeError("err");
      expect(errSpy).toHaveBeenCalledWith("err");
    } finally {
      errSpy.mockRestore();
    }

    expect((await deps.loadSuite("v0")).version).toBe("v0");
    const root = mkdtempSync(join(tmpdir(), "ab-extra-"));
    tempDirs.push(root);
    const file = join(root, "nested", "x.txt");
    await deps.writeFile(file, "body");
    expect(await Bun.file(file).text()).toBe("body");
    expect(deps.now()).toBeInstanceOf(Date);
    expect(typeof deps.configOf().thinkingLevel).toBe("string");
    expect(typeof deps.envOf().state).toBe("string");
    expect(typeof deps.gitOf()).toBe("object");
    const ready = deps.checkReady({ arms: ["bitter-3"] });
    expect(ready === null || typeof ready === "string").toBe(true);
  });
});
