/**
 * `scripts/eval/quality-blind.ts` 的用例：甲乙顺序、评委 prompt、judge 输出校验、硬闸、
 * 解盲汇总与「无显著差异」阈值。全是纯函数与假客户端，不联网。
 */
import { describe, expect, test } from "bun:test";

import { textOfContent, type LlmClient, type LlmResult } from "../../core/llm/client.ts";
import type { EvalPlan } from "./retrieval-plan-report.ts";
import {
  AXIS_GAP_THRESHOLD,
  blindOrderOf,
  bundleOf,
  citationExcerptsOf,
  type BlindBundle,
  type JudgeVerdict,
  hardCheckOf,
  judgePairOf,
  parseVerdict,
  PLANS,
  promptMessagesOf,
  reportOf,
  type PairRun,
  type RunsFile,
  summarizeOf,
  truncate,
  type TurnRun,
  type VerdictSide,
  WIN_RATE_GAP_THRESHOLD,
} from "./quality-blind.ts";

const BUNDLE: BlindBundle = {
  questionId: "Q01",
  round: 1,
  question: "护栏是什么？",
  jia: { answer: "答案是甲 [u-1]。", citations: [{ unitId: "u-1", text: "甲段正文" }] },
  yi: { answer: "答案是乙 [u-2]。", citations: [{ unitId: "u-2", text: "乙段正文" }] },
};

function promptTextOf(bundle: BlindBundle): string {
  return promptMessagesOf(bundle)
    .map((message) => textOfContent(message.content))
    .join("\n");
}

function scoreOf(score: number): VerdictSide {
  return { factual: score, coverage: score, supported: score, note: "" };
}

function verdictOf(jia: number, yi: number, winner: JudgeVerdict["winner"]): JudgeVerdict {
  return { jia: scoreOf(jia), yi: scoreOf(yi), winner, why: "" };
}

/** 一侧赢家 → 盲代号：`SAG-1` 赢不是恒为「甲」。 */
function winnerSideOf(jiaIsDeep: boolean, plan: EvalPlan | "tie"): JudgeVerdict["winner"] {
  if (plan === "tie") {
    return "tie";
  }

  const jiaPlan: EvalPlan = jiaIsDeep ? "SAG-1" : "shallow-2";
  return plan === jiaPlan ? "jia" : "yi";
}

/** 一轮盲评：`index` 的奇偶决定甲是不是 SAG-1，甲/乙顺序因此两向都覆盖。 */
function pairOf(
  index: number,
  winner: EvalPlan | "tie",
  deepScore: number,
  shallowScore: number,
): PairRun {
  const jiaIsDeep = index % 2 === 0;
  return {
    questionId: `Q${String(index + 1)}`,
    round: 1,
    jiaPlan: jiaIsDeep ? "SAG-1" : "shallow-2",
    yiPlan: jiaIsDeep ? "shallow-2" : "SAG-1",
    judgeFailed: false,
    verdict: verdictOf(
      jiaIsDeep ? deepScore : shallowScore,
      jiaIsDeep ? shallowScore : deepScore,
      winnerSideOf(jiaIsDeep, winner),
    ),
    promptTokens: 0,
    completionTokens: 0,
  };
}

function runsFileOf(pairs: readonly PairRun[], runs: readonly TurnRun[] = []): RunsFile {
  return { createdAt: "2026-12-10T17:13:00.000+08:00", seed: 7, repeats: 1, runs, pairs };
}

function runOf(overrides: Partial<TurnRun> = {}): TurnRun {
  return {
    questionId: "Q01",
    plan: "SAG-1",
    round: 1,
    answer: "一句 [u-1]。",
    citedUnitIds: ["u-1"],
    evidenceUnitIds: ["u-1"],
    sentences: 1,
    uncitedSentences: 0,
    hallucinated: [],
    hardCheckFailed: false,
    promptTokens: 10,
    completionTokens: 4,
    totalMs: 100,
    hops: [],
    ...overrides,
  };
}

function fakeClient(complete: LlmClient["complete"]): LlmClient {
  return { complete };
}

function okResult(json: unknown): LlmResult {
  return {
    json,
    usage: { prompt_tokens: 11, completion_tokens: 5, reasoning_tokens: 0 },
    model: "fake",
  };
}

describe("blindOrderOf", () => {
  test("同一 (seed, 题号, 轮次) 永远同一顺序", () => {
    expect(blindOrderOf(42, "Q01", 1)).toStrictEqual(blindOrderOf(42, "Q01", 1));
  });

  test("换种子会掷出两种顺序", () => {
    const orders = new Set(
      Array.from({ length: 40 }, (_, seed) => blindOrderOf(seed, "Q01", 1).jia),
    );

    expect(orders.size).toBe(2);
  });

  test("两边各是 PLANS 里的一个、不重复", () => {
    const order = blindOrderOf(9, "Q07", 3);

    expect(PLANS).toContain(order.jia);
    expect(PLANS).toContain(order.yi);
    expect(order.jia).not.toBe(order.yi);
  });
});

describe("promptMessagesOf", () => {
  test("含问题、两份答案与引用正文，不含计划名", () => {
    const text = promptTextOf(BUNDLE);

    expect(text).toContain("护栏是什么？");
    expect(text).toContain("答案是甲");
    expect(text).toContain("答案是乙");
    expect(text).toContain("甲段正文");
    expect(text).toContain("乙段正文");
    expect(text).not.toContain("SAG-1");
    expect(text).not.toContain("shallow-2");
  });

  test("引用正文截到 400 字，超出部分不进 prompt", () => {
    const long = `${"头".repeat(400)}尾巴`;
    const text = promptTextOf({
      ...BUNDLE,
      jia: { answer: "甲", citations: [{ unitId: "u-1", text: truncate(long) }] },
    });

    expect(text).toContain("头".repeat(400));
    expect(text).not.toContain("尾巴");
  });

  test("没有引用时写明「无引用」", () => {
    const text = promptTextOf({ ...BUNDLE, jia: { answer: "甲", citations: [] } });

    expect(text).toContain("（无引用）");
  });

  test("bundleOf 按解盲顺序放甲/乙", () => {
    const sag1: { answer: string; citations: [] } = { answer: "SAG-1 的答案", citations: [] };
    const shallow: { answer: string; citations: [] } = {
      answer: "shallow-2 的答案",
      citations: [],
    };
    const jiaDeep = bundleOf({
      questionId: "Q01",
      round: 1,
      question: "问题",
      order: { jia: "SAG-1", yi: "shallow-2" },
      sides: { "SAG-1": sag1, "shallow-2": shallow },
    });
    const jiaShallow = bundleOf({
      questionId: "Q01",
      round: 1,
      question: "问题",
      order: { jia: "shallow-2", yi: "SAG-1" },
      sides: { "SAG-1": sag1, "shallow-2": shallow },
    });

    expect(jiaDeep.jia).toBe(sag1);
    expect(jiaDeep.yi).toBe(shallow);
    expect(jiaShallow.jia).toBe(shallow);
    expect(jiaShallow.yi).toBe(sag1);
  });
});

describe("citationExcerptsOf", () => {
  test("按 id 读正文并截 400 字，查不到给空串", () => {
    const excerpts = citationExcerptsOf(["u-1", "u-2"], (unitId) =>
      unitId === "u-1" ? "长".repeat(500) : null,
    );

    expect(excerpts).toStrictEqual([
      { unitId: "u-1", text: "长".repeat(400) },
      { unitId: "u-2", text: "" },
    ]);
  });
});

describe("parseVerdict", () => {
  const valid = {
    jia: { factual: 5, coverage: 4, supported: 3, note: "甲还行" },
    yi: { factual: 2, coverage: 1, supported: 1, note: "乙不行" },
    winner: "jia",
    why: "甲更全",
  };

  test("合法输出原样收下", () => {
    expect(parseVerdict(valid)).toStrictEqual({
      jia: { factual: 5, coverage: 4, supported: 3, note: "甲还行" },
      yi: { factual: 2, coverage: 1, supported: 1, note: "乙不行" },
      winner: "jia",
      why: "甲更全",
    });
  });

  test("缺轴抛错", () => {
    expect(() => parseVerdict({ ...valid, jia: { factual: 5, coverage: 4 } })).toThrow(
      /jia\.supported/,
    );
  });

  test("越界分数抛错", () => {
    expect(() => parseVerdict({ ...valid, yi: { factual: 6, coverage: 1, supported: 1 } })).toThrow(
      /yi\.factual/,
    );
  });

  test("非整数与 winner 认不出都抛错", () => {
    expect(() =>
      parseVerdict({ ...valid, jia: { factual: 3.5, coverage: 3, supported: 3 } }),
    ).toThrow(/jia\.factual/);
    expect(() => parseVerdict({ ...valid, winner: "丙" })).toThrow(/winner/);
  });

  test("不是对象抛错", () => {
    expect(() => parseVerdict("not-json")).toThrow(/JSON 对象/);
    expect(() => parseVerdict({ ...valid, yi: "x" })).toThrow(/yi 不是对象/);
  });
});

describe("judgePairOf", () => {
  test("合法 JSON：解出三轴并带回用量", async () => {
    const judged = await judgePairOf(
      fakeClient(() =>
        Promise.resolve(
          okResult({
            jia: { factual: 4, coverage: 4, supported: 4 },
            yi: { factual: 2, coverage: 2, supported: 2 },
            winner: "jia",
            why: "甲更稳",
          }),
        ),
      ),
      BUNDLE,
    );

    expect(judged.verdict?.winner).toBe("jia");
    expect(judged.promptTokens).toBe(11);
    expect(judged.completionTokens).toBe(5);
    expect(judged.error).toBeUndefined();
  });

  test("客户端抛错（非法 JSON）→ verdict 为 null，不中断", async () => {
    const judged = await judgePairOf(
      fakeClient(() => Promise.reject(new Error("LLM 返回不是合法 JSON"))),
      BUNDLE,
    );

    expect(judged.verdict).toBeNull();
    expect(judged.error).toContain("不是合法 JSON");
  });

  test("缺轴 → verdict 为 null", async () => {
    const judged = await judgePairOf(
      fakeClient(() =>
        Promise.resolve(
          okResult({ jia: { factual: 3, coverage: 3 }, yi: { factual: 3 }, winner: "tie" }),
        ),
      ),
      BUNDLE,
    );

    expect(judged.verdict).toBeNull();
    expect(judged.error).toContain("缺失");
  });

  test("越界 → verdict 为 null", async () => {
    const judged = await judgePairOf(
      fakeClient(() =>
        Promise.resolve(
          okResult({
            jia: { factual: 9, coverage: 3, supported: 3 },
            yi: { factual: 3, coverage: 3, supported: 3 },
            winner: "jia",
          }),
        ),
      ),
      BUNDLE,
    );

    expect(judged.verdict).toBeNull();
  });
});

describe("hardCheckOf", () => {
  test("引用到证据外 → hallucinated 非空并判不合格", () => {
    const check = hardCheckOf("第一句 [u-1]。第二句没有引用。第三句编的 [u-9]。", ["u-1"]);

    expect(check.citedUnitIds).toStrictEqual(["u-1", "u-9"]);
    expect(check.hallucinated).toStrictEqual(["u-9"]);
    expect(check.ok).toBe(false);
    expect(check.sentences).toBe(3);
    expect(check.uncitedSentences).toBe(1);
  });

  test("引用全在证据里 → 合格", () => {
    const check = hardCheckOf("第一句 [u-1]。第二句 [u-2]。", ["u-1", "u-2"]);

    expect(check.hallucinated).toStrictEqual([]);
    expect(check.ok).toBe(true);
    expect(check.uncitedSentences).toBe(0);
  });

  test("markdown 链接与页码不是 unit id：不算编造", () => {
    const check = hardCheckOf("见[文档](https://example.com)第[1]页。", []);

    expect(check.citedUnitIds).toStrictEqual([]);
    expect(check.hallucinated).toStrictEqual([]);
    expect(check.ok).toBe(true);
  });

  test("u- 后面不是数字的方括号词不算 unit id", () => {
    const check = hardCheckOf("如[u-boot]所述，[u-shaped thing]另说。", []);

    expect(check.citedUnitIds).toStrictEqual([]);
    expect(check.hallucinated).toStrictEqual([]);
    expect(check.ok).toBe(true);
  });

  test("u-<数字> 仍按 unit id 处理", () => {
    const check = hardCheckOf("第一句 [u-12]。第二句编的 [u-99]。", ["u-12"]);

    expect(check.citedUnitIds).toStrictEqual(["u-12", "u-99"]);
    expect(check.hallucinated).toStrictEqual(["u-99"]);
  });

  test("类 ULID 形状的 id 仍算 unit id", () => {
    const id = "01M8G9M4E5N7PQRSTVWXYZ0123";
    const check = hardCheckOf(`见 [${id}]。`, [id]);

    expect(check.citedUnitIds).toStrictEqual([id]);
    expect(check.ok).toBe(true);
  });

  test("真编造的 unit id 仍判编造", () => {
    const check = hardCheckOf("编的 [01ABCDEFGHJKMNPQRSTVWXYZ01]。", []);

    expect(check.hallucinated).toStrictEqual(["01ABCDEFGHJKMNPQRSTVWXYZ01"]);
    expect(check.ok).toBe(false);
  });

  test("uncitedSentences：只带 markdown 链接的句子仍算未引用", () => {
    const check = hardCheckOf("第一句有内容 [u-1]。第二句只有[链接](https://example.com)。", [
      "u-1",
    ]);

    expect(check.sentences).toBe(2);
    expect(check.uncitedSentences).toBe(1);
  });

  test("只有引用标记的句子不算一句", () => {
    const check = hardCheckOf("[u-1]", ["u-1"]);

    expect(check.sentences).toBe(0);
    expect(check.uncitedSentences).toBe(0);
  });
});

describe("summarizeOf", () => {
  test("解盲：甲/乙映射回计划，胜负平各归其主", () => {
    const file = runsFileOf([
      pairOf(0, "SAG-1", 5, 3),
      pairOf(1, "SAG-1", 5, 3),
      pairOf(2, "tie", 4, 4),
      pairOf(3, "shallow-2", 2, 5),
    ]);
    const report = summarizeOf(file);
    const [deep, shallow] = [report.plans[0], report.plans[1]];

    expect(deep?.plan).toBe("SAG-1");
    expect(deep?.win).toBe(2);
    expect(deep?.tie).toBe(1);
    expect(deep?.loss).toBe(1);
    expect(shallow?.win).toBe(1);
    expect(shallow?.tie).toBe(1);
    expect(shallow?.loss).toBe(2);
    expect(deep?.judged).toBe(4);
  });

  test("三轴均值按计划各自算", () => {
    const file = runsFileOf([pairOf(0, "SAG-1", 5, 3), pairOf(1, "SAG-1", 4, 2)]);
    const report = summarizeOf(file);

    expect(report.plans[0]?.factual).toBe(4.5);
    expect(report.plans[1]?.factual).toBe(2.5);
    expect(report.plans[0]?.coverage).toBe(4.5);
    expect(report.plans[0]?.supported).toBe(4.5);
  });

  test("judge 判废只记数、不算进均值与胜负，整轮继续", () => {
    const file = runsFileOf([
      pairOf(0, "SAG-1", 5, 1),
      { ...pairOf(1, "SAG-1", 5, 1), verdict: null, judgeFailed: true, judgeError: "缺轴" },
    ]);
    const report = summarizeOf(file);

    expect(report.judgeFailures).toBe(1);
    expect(report.plans[0]?.judged).toBe(1);
    expect(report.plans[0]?.judgeFailures).toBe(1);
    expect(report.plans[0]?.factual).toBe(5);
  });

  test("没有可用结论时写「无显著差异」并报真实判废轮数", () => {
    const file = runsFileOf([
      { ...pairOf(0, "SAG-1", 5, 1), verdict: null, judgeFailed: true },
      { ...pairOf(1, "SAG-1", 5, 1), verdict: null, judgeFailed: true },
      { ...pairOf(2, "SAG-1", 5, 1), verdict: null, judgeFailed: true },
    ]);
    const report = summarizeOf(file);

    expect(report.significant).toBe(false);
    expect(report.conclusion).toContain("无显著差异");
    expect(report.conclusion).toContain("3 轮判废");
    expect(report.conclusion).not.toContain("6 轮判废");
  });

  test("硬闸失败轮数按计划统计（与 judge 无关）", () => {
    const runs: TurnRun[] = [
      runOf({ plan: "SAG-1", hardCheckFailed: true, hallucinated: ["u-9"] }),
      runOf({ plan: "SAG-1", round: 2 }),
      runOf({ plan: "shallow-2", hardCheckFailed: true }),
    ];
    const report = summarizeOf(runsFileOf([pairOf(0, "SAG-1", 5, 4)], runs));

    expect(report.plans[0]?.hardCheckFailures).toBe(1);
    expect(report.plans[1]?.hardCheckFailures).toBe(1);
    expect(report.plans[0]?.turns).toBe(2);
    expect(report.plans[1]?.turns).toBe(1);
  });

  test("胜率差正好 60 个百分点且三轴差够大 → 显著", () => {
    const pairs: PairRun[] = [
      ...Array.from({ length: 8 }, (_, index) => pairOf(index, "SAG-1", 5, 4)),
      ...Array.from({ length: 2 }, (_, index) => pairOf(index + 8, "shallow-2", 5, 4)),
    ];
    const report = summarizeOf(runsFileOf(pairs));

    expect(report.winRateGap).toBe(WIN_RATE_GAP_THRESHOLD);
    expect(report.axisGap).toBe(1);
    expect(report.significant).toBe(true);
    expect(report.conclusion).toContain("差异显著");
  });

  test("胜率差不到 60 个百分点 → 无显著差异（即使三轴差很大）", () => {
    const pairs: PairRun[] = [
      ...Array.from({ length: 7 }, (_, index) => pairOf(index, "SAG-1", 5, 1)),
      ...Array.from({ length: 3 }, (_, index) => pairOf(index + 7, "shallow-2", 5, 1)),
    ];
    const report = summarizeOf(runsFileOf(pairs));

    expect(report.axisGap).toBe(4);
    expect(report.winRateGap).toBeLessThan(WIN_RATE_GAP_THRESHOLD);
    expect(report.significant).toBe(false);
    expect(report.conclusion).toContain("无显著差异");
    expect(report.conclusion).toContain("胜率差");
  });

  test("三轴差正好 0.5 → 不算「小于 0.5」，显著与否只看胜率", () => {
    // 4.5 vs 4.0：差正好 0.5
    const file = runsFileOf([pairOf(0, "SAG-1", 5, 4), pairOf(1, "SAG-1", 4, 4)]);
    const report = summarizeOf(file);

    expect(report.axisGap).toBe(AXIS_GAP_THRESHOLD);
    expect(report.plans[0]?.factual).toBe(4.5);
    expect(report.plans[1]?.factual).toBe(4);
    expect(report.significant).toBe(true);
  });

  test("三轴差小于 0.5 → 无显著差异（即使胜率差很大）", () => {
    // 4.333 vs 4.0：差 0.333
    const file = runsFileOf([
      pairOf(0, "SAG-1", 5, 4),
      pairOf(1, "SAG-1", 4, 4),
      pairOf(2, "SAG-1", 4, 4),
    ]);
    const report = summarizeOf(file);

    expect(report.axisGap).toBeLessThan(AXIS_GAP_THRESHOLD);
    expect(report.winRateGap).toBe(100);
    expect(report.significant).toBe(false);
    expect(report.conclusion).toContain("三轴均值最大差");
  });

  test("reportOf 出 markdown 表与结论", () => {
    const text = reportOf(runsFileOf([pairOf(0, "SAG-1", 5, 4)]));

    expect(text).toContain("| 计划 | 轮数 | judgeFailed |");
    expect(text).toContain("| SAG-1 |");
    expect(text).toContain("| shallow-2 |");
    expect(text).toContain("差异显著");
  });
});
