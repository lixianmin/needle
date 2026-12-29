/**
 * `thinking-levels.ts` 的用例：档位参数解析、跨臂盲评顺序、跨档位采集、解盲汇总与报告。
 * 全部是纯数据与假实现：不碰库、不联网。
 *
 * 报告就是这条轴的产出，所以表格与结论按整段文本断言：措辞变了要跟着改测试，
 * 但改错一个字也拦得住。
 */
import { describe, expect, test } from "bun:test";

import type { JudgeVerdict, PairJudgement } from "./quality-blind.ts";
import type { EvalQuestion } from "./retrieval-plan-report.ts";
import {
  collectThinkingsOf,
  type ThinkingCollectDeps,
  type ThinkingPair,
  type ThinkingRunsFile,
  type ThinkingStats,
  thinkingStatsOf,
  type ThinkingTurn,
  type ThinkingTurnSample,
  parseThinkingLevels,
  reportOfThinkings,
  summarizeThinkings,
  thinkingOrderOf,
} from "./thinking-levels.ts";

const QUESTIONS: readonly EvalQuestion[] = [
  { id: "Q01", bookId: "b-1", kind: "fact", text: "问题一？", expects: [] },
  { id: "Q02", bookId: "b-1", kind: "concept", text: "问题二？", expects: [] },
];

const VERDICT: JudgeVerdict = {
  jia: { factual: 4, coverage: 4, supported: 4, note: "" },
  yi: { factual: 3, coverage: 3, supported: 3, note: "" },
  winner: "jia",
  why: "甲更稳",
};

/** 三轴给同一组分数：解盲用例只关心「哪一侧拿了哪一组」。 */
function verdictOf(jia: readonly number[], yi: readonly number[]): JudgeVerdict {
  return {
    jia: {
      factual: jia[0] as number,
      coverage: jia[1] as number,
      supported: jia[2] as number,
      note: "",
    },
    yi: {
      factual: yi[0] as number,
      coverage: yi[1] as number,
      supported: yi[2] as number,
      note: "",
    },
    winner: "tie",
    why: "",
  };
}

/** 一条落盘轮次：只写断言关心的字段，其余给固定值。 */
function turnOf(
  overrides: Partial<ThinkingTurn> & { thinking: ThinkingTurn["thinking"] },
): ThinkingTurn {
  return {
    questionId: "Q01",
    round: 1,
    answer: "答 [u-1]。",
    citedUnitIds: ["u-1"],
    evidenceUnitIds: ["u-1"],
    hardCheckFailed: false,
    promptTokens: 10,
    completionTokens: 4,
    reasoningTokens: 1,
    totalMs: 100,
    firstByteMs: 30,
    ...overrides,
  };
}

/** 一份 runs：`pairs` 默认空，汇总时三轴按 0 算。 */
function fileOf(
  thinking: ThinkingTurn["thinking"],
  runs: readonly ThinkingTurn[] = [],
  pairs: readonly ThinkingPair[] = [],
): ThinkingRunsFile {
  return {
    createdAt: "2026-12-13T18:18:00.000+08:00",
    seed: 1,
    repeats: 1,
    plan: "SAG-1",
    thinking,
    runs,
    pairs,
  };
}

const OFF_TURN = turnOf({ thinking: "off", promptTokens: 10 });
const LOW_TURN = turnOf({ thinking: "low", promptTokens: 20, reasoningTokens: 9 });

/** 甲侧给 off 的结论：off 拿 (4,4,4)，low 拿 (3,3,3)。 */
const PAIR_OFF_JIA: ThinkingPair = {
  questionId: "Q01",
  round: 1,
  jiaThinking: "off",
  yiThinking: "low",
  judgeFailed: false,
  verdict: VERDICT,
  promptTokens: 1,
  completionTokens: 1,
};

/** 同一轮反过来：甲侧是 low，于是 off 拿 (1,1,1)、low 拿 (5,5,5)。 */
const PAIR_LOW_JIA: ThinkingPair = {
  ...PAIR_OFF_JIA,
  jiaThinking: "low",
  yiThinking: "off",
  verdict: {
    jia: { factual: 5, coverage: 5, supported: 5, note: "" },
    yi: { factual: 1, coverage: 1, supported: 1, note: "" },
    winner: "jia",
    why: "乙更稳",
  },
};

/** 解盲汇总的标准样本：off 三轴 2.5、low 三轴 4。 */
const RUNS = {
  left: fileOf("off", [OFF_TURN, OFF_TURN], [PAIR_OFF_JIA, PAIR_LOW_JIA]),
  right: fileOf("low", [LOW_TURN], [PAIR_OFF_JIA, PAIR_LOW_JIA]),
};

describe("parseThinkingLevels", () => {
  test("不写就是不换这条轴", () => {
    expect(parseThinkingLevels([])).toStrictEqual([]);
    expect(parseThinkingLevels(["--go", "--repeat", "1"])).toStrictEqual([]);
  });

  test("逗号分隔、等号写法与重复写都认，去重保序", () => {
    expect(parseThinkingLevels(["--thinking", "off,low"])).toStrictEqual(["off", "low"]);
    expect(parseThinkingLevels(["--thinking=low,off"])).toStrictEqual(["low", "off"]);
    expect(parseThinkingLevels(["--thinking", "off", "--thinking", "low"])).toStrictEqual([
      "off",
      "low",
    ]);
    expect(parseThinkingLevels(["--thinking", "off,off,low"])).toStrictEqual(["off", "low"]);
  });

  test("写坏就抛：未知档位、空档位、缺值", () => {
    expect(() => parseThinkingLevels(["--thinking", "medium"])).toThrow(/只认 off \/ low \/ high/);
    expect(() => parseThinkingLevels(["--thinking", "off,,low"])).toThrow(/空的档位/);
    expect(() => parseThinkingLevels(["--thinking"])).toThrow(/要给档位/);
    expect(() => parseThinkingLevels(["--thinking", "--go"])).toThrow(/要给档位/);
  });

  test("只收两档：一档或三档都抛，不静默取前两个", () => {
    expect(() => parseThinkingLevels(["--thinking", "off"])).toThrow(/要给 2 个档位/);
    expect(() => parseThinkingLevels(["--thinking", "off,low,high"])).toThrow(/要给 2 个档位/);
  });
});

describe("thinkingOrderOf", () => {
  test("同一入参永远同一顺序，两侧互斥", () => {
    expect(thinkingOrderOf(7, "Q01", 1, ["off", "low"])).toStrictEqual(
      thinkingOrderOf(7, "Q01", 1, ["off", "low"]),
    );
    const order = thinkingOrderOf(7, "Q01", 1, ["off", "low"]);

    expect([order.jia, order.yi].sort()).toStrictEqual(["low", "off"]);
  });

  test("掷出来的顺序钉死：种子落盘后能复现同一套甲乙", () => {
    // 顺序只决定先跑谁；钉住具体值才能保证复跑用的是同一份落盘种子
    expect(thinkingOrderOf(7, "Q01", 1, ["off", "low"])).toStrictEqual({ jia: "off", yi: "low" });
    expect(thinkingOrderOf(7, "Q01", 2, ["off", "low"])).toStrictEqual({ jia: "low", yi: "off" });
    expect(thinkingOrderOf(1, "Q01", 1, ["off", "low"])).toStrictEqual({ jia: "off", yi: "low" });
  });

  test("档位顺序反过来，甲乙跟着反过来", () => {
    const straight = thinkingOrderOf(7, "Q01", 1, ["off", "low"]);
    const flipped = thinkingOrderOf(7, "Q01", 1, ["low", "off"]);

    expect(flipped).toStrictEqual({ jia: straight.yi, yi: straight.jia });
  });

  test("种子 / 题号 / 轮次任一变化都会重新掷", () => {
    const orders = new Set(
      [
        [1, "Q01", 1],
        [2, "Q01", 1],
        [1, "Q02", 1],
        [1, "Q01", 2],
      ].map(([seed, questionId, round]) =>
        JSON.stringify(
          thinkingOrderOf(seed as number, questionId as string, round as number, ["off", "low"]),
        ),
      ),
    );

    expect(orders.size).toBeGreaterThan(1);
  });
});

describe("collectThinkingsOf", () => {
  const written: string[] = [];
  const texts: string[] = [];
  /** `calls` 按提问顺序记 `题号#轮次:档位`：断言「甲先跑」靠它，不靠 runs 的最终排列。 */
  const deps = (
    calls: string[] = [],
    overrides: Partial<ThinkingCollectDeps> = {},
  ): ThinkingCollectDeps => ({
    questions: QUESTIONS,
    levels: ["off", "low"],
    repeats: 2,
    seed: 7,
    createdAt: "2026-12-13T18:18:00.000+08:00",
    runTurn: ({ question, thinking, round }) => {
      calls.push(`${question.id}#${String(round)}:${thinking}`);

      return Promise.resolve({
        answer: thinking === "off" ? `甲 [u-1]。` : `乙 [u-9]。`,
        evidenceUnitIds: ["u-1"],
        promptTokens: thinking === "off" ? 10 : 20,
        completionTokens: 4,
        reasoningTokens: thinking === "off" ? 0 : 9,
        totalMs: round === 1 ? 100 : 200,
        firstByteMs: thinking === "off" ? 30 : 60,
      });
    },
    judge: () => Promise.resolve({ verdict: VERDICT, promptTokens: 11, completionTokens: 5 }),
    excerptsOf: (citedIds) => citedIds.map((unitId) => ({ unitId, text: `正文-${unitId}` })),
    writeBundle: (name, text) => {
      written.push(name);
      texts.push(text);

      return Promise.resolve();
    },
    ...overrides,
  });

  test("每题每轮跑两个档位，两份 runs 各留自己那一半", async () => {
    written.length = 0;
    const runs = await collectThinkingsOf(deps());

    expect(runs.left.runs).toHaveLength(4);
    expect(runs.right.runs).toHaveLength(4);
    expect(runs.left.pairs).toHaveLength(4);
    expect(runs.left.plan).toBe("SAG-1");
    expect(runs.left.thinking).toBe("off");
    expect(runs.right.thinking).toBe("low");
    expect(written).toStrictEqual([
      "bundle-Q01-1.json",
      "bundle-Q01-2.json",
      "bundle-Q02-1.json",
      "bundle-Q02-2.json",
    ]);
  });

  test("先跑哪一侧跟着盲评顺序，硬闸按各自证据判", async () => {
    const calls: string[] = [];
    const runs = await collectThinkingsOf(deps(calls));
    // 每题每轮必须是「甲 → 乙」：`order.jia` 先跑，不然后跑者恒吃热缓存
    expect(calls).toStrictEqual(
      runs.left.pairs.flatMap((pair) => [
        `${pair.questionId}#${String(pair.round)}:${pair.jiaThinking}`,
        `${pair.questionId}#${String(pair.round)}:${pair.yiThinking}`,
      ]),
    );

    expect(runs.left.runs.every((run) => !run.hardCheckFailed)).toBe(true);
    expect(runs.right.runs.every((run) => run.hardCheckFailed)).toBe(true);
    expect(runs.left.runs[0]?.citedUnitIds).toStrictEqual(["u-1"]);
  });

  test("盲评材料是那一轮的两侧：题号、轮次、答案与引用正文，末尾带换行", async () => {
    texts.length = 0;
    await collectThinkingsOf(deps());

    // 种子 7 / Q01 / 第 1 轮掷出「甲 = off」
    expect(JSON.parse(texts[0] ?? "null")).toStrictEqual({
      questionId: "Q01",
      round: 1,
      question: "问题一？",
      jia: { answer: "甲 [u-1]。", citations: [{ unitId: "u-1", text: "正文-u-1" }] },
      yi: { answer: "乙 [u-9]。", citations: [{ unitId: "u-9", text: "正文-u-9" }] },
    });
    expect(texts[0]?.endsWith("\n")).toBe(true);
    // 材料里不许出现档位名：盲评的前提
    const text = texts[0] ?? "";

    expect(text).not.toContain("off");
    expect(text).not.toContain("low");
  });

  test("一轮报错照常落盘：error 只在有错时出现", async () => {
    const sample: ThinkingTurnSample = {
      answer: "答 [u-1]。",
      evidenceUnitIds: ["u-1"],
      promptTokens: 1,
      completionTokens: 1,
      reasoningTokens: 0,
      totalMs: 1,
      firstByteMs: null,
      error: "模型报错",
    };
    const failed = await collectThinkingsOf(deps([], { runTurn: () => Promise.resolve(sample) }));

    expect(failed.left.runs[0]?.error).toBe("模型报错");
    // 会话没起来就没有首包：null 如实落下
    expect(failed.left.runs[0]?.firstByteMs).toBeNull();
    const clean = await collectThinkingsOf(deps());

    expect("error" in (clean.left.runs[0] ?? {})).toBe(false);
  });

  test("评委没给结论记 judgeFailed 与 judgeError，给了就不带 error 键", async () => {
    const judged = await collectThinkingsOf(
      deps([], {
        judge: (): Promise<PairJudgement> =>
          Promise.resolve({
            verdict: null,
            error: "缺轴",
            promptTokens: 0,
            completionTokens: 0,
          }),
      }),
    );

    expect(judged.left.pairs[0]?.judgeFailed).toBe(true);
    expect(judged.left.pairs[0]?.judgeError).toBe("缺轴");
    expect(judged.left.pairs[0]?.verdict).toBeNull();
    const clean = await collectThinkingsOf(deps());

    expect(clean.left.pairs[0]?.judgeFailed).toBe(false);
    expect("judgeError" in (clean.left.pairs[0] ?? {})).toBe(false);
  });
});

describe("thinkingStatsOf / summarizeThinkings", () => {
  test("三轴按档位解盲；胜负平、成本、首包按各自那一半算", () => {
    const stats = thinkingStatsOf(RUNS.left);

    // 甲侧给 off 的分数：pairOffJia 的 jia(4) + pairLowJia 的 yi(1) → 2.5
    expect(stats.factual).toBe(2.5);
    expect(stats.coverage).toBe(2.5);
    expect(stats.supported).toBe(2.5);
    expect(stats.turns).toBe(2);
    expect(stats.judged).toBe(2);
    // 两轮都判甲赢：off 在 pairOffJia 是甲（赢）、在 pairLowJia 是乙（输）
    expect(stats.win).toBe(1);
    expect(stats.tie).toBe(0);
    expect(stats.loss).toBe(1);
    expect(stats.promptTokens).toBe(10);
    expect(stats.completionTokens).toBe(4);
    expect(stats.reasoningTokens).toBe(1);
    expect(stats.durationMs).toBe(100);
    expect(stats.firstByteMs).toBe(30);
    expect(stats.firstByteMissing).toBe(0);
  });

  test("首包拿不到的轮次不计入均值，单独数出来", () => {
    const stats: ThinkingStats = thinkingStatsOf(
      fileOf("low", [
        turnOf({ thinking: "low", firstByteMs: 100 }),
        turnOf({ thinking: "low", firstByteMs: null }),
      ]),
    );

    expect(stats.firstByteMs).toBe(100);
    expect(stats.firstByteMissing).toBe(1);
  });

  test("结论：三轴差过 0.5 才算显著，推荐分高的一侧", () => {
    const report = summarizeThinkings(RUNS);

    // off 拿 4 与 1（均值 2.5），low 拿 3 与 5（均值 4）
    expect(report.axisGap).toBe(1.5);
    expect(report.significant).toBe(true);
    expect(report.conclusion).toBe(
      "两档质量差异显著：三轴均值最大差 1.50 ≥ 0.5。promptTokens +100.0%、completionTokens +0.0%、durationMs +0.0%、首包 +0.0%（low 相对 off）；reasoningTokens 1.00 → 9.00。",
    );
    expect(report.recommendation).toContain("建议缺省用 low：");
  });

  test("恰好 0.5 也算显著：阈值是 ≥", () => {
    const pairs = [
      { ...PAIR_OFF_JIA, verdict: verdictOf([5, 3, 3], [4.5, 3, 3]) },
      { ...PAIR_LOW_JIA, verdict: verdictOf([4.5, 3, 3], [5, 3, 3]) },
    ];
    const report = summarizeThinkings({
      left: fileOf("off", [OFF_TURN], pairs),
      right: fileOf("low", [LOW_TURN], pairs),
    });

    expect(report.axisGap).toBe(0.5);
    expect(report.significant).toBe(true);
    expect(report.conclusion).toContain("差异显著");
  });

  test("显著时按差距最大的轴定向；两轴方向相反算平手，保留第一臂", () => {
    // off 拿 (5,5,0)、low 拿 (0,5,5)：最大差距落在 factual(+5) 与 supported(-5)，方向相反
    const pairs = [
      { ...PAIR_OFF_JIA, verdict: verdictOf([5, 5, 0], [0, 5, 5]) },
      { ...PAIR_LOW_JIA, verdict: verdictOf([0, 5, 5], [5, 5, 0]) },
    ];
    const split = summarizeThinkings({
      left: fileOf("off", [OFF_TURN], pairs),
      right: fileOf("low", [LOW_TURN], pairs),
    });

    expect(split.significant).toBe(true);
    expect(split.recommendation).toContain("方向相反");
    expect(split.recommendation).toContain("建议缺省用 off：");
  });

  test("质量平手时先比硬闸失败：它是这一轮不算分的失败", () => {
    const report = summarizeThinkings({
      left: fileOf("off", [OFF_TURN]),
      right: fileOf("low", [{ ...LOW_TURN, hardCheckFailed: true }]),
    });

    expect(report.significant).toBe(false);
    expect(report.recommendation).toBe(
      "建议缺省用 off：质量无显著差异，选硬闸失败更少的 off（0 vs 1）。",
    );
  });

  test("成本只算 prompt+completion：reasoning 已含在 completion 里，不另计", () => {
    // 两侧 prompt+completion 打平（reasoning 多 8 也不进成本）：落到比延迟，100ms 打平算给第一臂
    const sameCost = summarizeThinkings({
      left: fileOf("off", [OFF_TURN]),
      right: fileOf("low", [{ ...LOW_TURN, promptTokens: 10, reasoningTokens: 9 }]),
    });

    expect(sameCost.recommendation).toBe("建议缺省用 off：质量与成本都接近，选延迟更低的 off。");
    // completion 多一个就贵：reasoning 归零也救不了，因为 reasoning 不进成本
    const costlier = summarizeThinkings({
      left: fileOf("off", [OFF_TURN]),
      right: fileOf("low", [
        { ...LOW_TURN, promptTokens: 10, completionTokens: 5, reasoningTokens: 0 },
      ]),
    });

    expect(costlier.recommendation).toBe(
      "建议缺省用 off：质量无显著差异，选成本更低的 off（prompt+completion tokens；reasoning 已含在 completion 里，不另计）。",
    );
  });

  test("没有显著质量差时改比成本，成本相同时比延迟", () => {
    const cheaperOff = summarizeThinkings({
      left: fileOf("off", [OFF_TURN]),
      right: fileOf("low", [{ ...LOW_TURN, promptTokens: 50 }]),
    });
    const cheaperLow = summarizeThinkings({
      left: fileOf("off", [{ ...OFF_TURN, promptTokens: 50 }]),
      right: fileOf("low", [{ ...LOW_TURN, promptTokens: 10, reasoningTokens: 1 }]),
    });
    const fasterLow = summarizeThinkings({
      left: fileOf("off", [{ ...OFF_TURN, promptTokens: 10, totalMs: 200 }]),
      right: fileOf("low", [{ ...LOW_TURN, promptTokens: 10, reasoningTokens: 1, totalMs: 100 }]),
    });

    expect(cheaperOff.recommendation).toContain("质量无显著差异，选成本更低的 off");
    expect(cheaperLow.recommendation).toContain("质量无显著差异，选成本更低的 low");
    expect(fasterLow.recommendation).toBe("建议缺省用 low：质量与成本都接近，选延迟更低的 low。");
  });

  test("延迟也打平就保留第一臂：<= 把打平算给它", () => {
    const report = summarizeThinkings({
      left: fileOf("off", [OFF_TURN]),
      right: fileOf("low", [{ ...LOW_TURN, promptTokens: 10, reasoningTokens: 1 }]),
    });

    expect(report.recommendation).toBe("建议缺省用 off：质量与成本都接近，选延迟更低的 off。");
  });

  test("硬闸失败、报错与判定失败都单独计数", () => {
    const stats = thinkingStatsOf(
      fileOf(
        "off",
        [
          turnOf({ thinking: "off", hardCheckFailed: true }),
          turnOf({ thinking: "off", error: "模型报错" }),
          OFF_TURN,
        ],
        // 判定失败（verdict null）与「判废但仍有结论」两种都排掉：三轴只算有结论的轮次
        [
          { ...PAIR_OFF_JIA, judgeFailed: true, verdict: null, judgeError: "缺轴" },
          { ...PAIR_OFF_JIA, judgeFailed: true },
          { ...PAIR_OFF_JIA, judgeFailed: false, verdict: null },
          PAIR_OFF_JIA,
        ],
      ),
    );

    expect(stats.hardCheckFailures).toBe(1);
    expect(stats.errors).toBe(1);
    expect(stats.judgeFailures).toBe(2);
    expect(stats.judged).toBe(1);
    expect(stats.factual).toBe(4);
  });

  test("报告含表头、结论与口径，并把首包拿不到写清", () => {
    const text = reportOfThinkings(RUNS);

    expect(text).toContain("| 档位 | 轮数 | 盲评 | factual |");
    expect(text).toContain("| off |");
    expect(text).toContain("| low |");
    expect(text).toContain("结论：");
    expect(text).toContain("口径：");
    expect(text).toContain("真正的首个正文 token 延迟拿不到");
  });

  test("报告全文逐行对得上：标题、种子行、表格、结论、推荐与口径", () => {
    expect(reportOfThinkings(RUNS)).toBe(
      [
        "# 思考档位对照（off vs low，计划 SAG-1）",
        "",
        "随机种子 1，每档 1 轮/题，创建于 2026-12-13T18:18:00.000+08:00。",
        "",
        "| 档位 | 轮数 | 盲评 | factual | coverage | supported | 胜 | 平 | 负 | 硬闸失败 | promptTokens | completionTokens | reasoningTokens | durationMs | 首包 ms |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        "| off | 2 | 2 | 2.50 | 2.50 | 2.50 | 1 | 0 | 1 | 0 | 10.00 | 4.00 | 1.00 | 100.00 | 30.00（缺 0 轮） |",
        "| low | 1 | 2 | 4.00 | 4.00 | 4.00 | 1 | 0 | 1 | 0 | 20.00 | 4.00 | 9.00 | 100.00 | 30.00（缺 0 轮） |",
        "",
        "结论：两档质量差异显著：三轴均值最大差 1.50 ≥ 0.5。promptTokens +100.0%、completionTokens +0.0%、durationMs +0.0%、首包 +0.0%（low 相对 off）；reasoningTokens 1.00 → 9.00。",
        "建议缺省用 low：质量差过 0.5 阈值，选差距最大的 factual/coverage/supported 轴更高的 low（factual 2.50 vs 4.00、coverage 2.50 vs 4.00、supported 2.50 vs 4.00）。（只按三轴阈值定向，未计代价；成本与延迟见上表）",
        "",
        "口径：三轴由盲评给出（甲/乙 随机分配，材料不含档位名）；「无显著差异」= 三轴均值最大差 < 0.5；",
        "成本与延迟是每轮均值（含会话建立）；首包 = 本轮开始到首个助手 message_start（响应头到达、首个增量之前）。",
        "真正的首个正文 token 延迟拿不到：LoopSession 只映射 message_start / message_end，没有增量事件。",
        "`reasoning_tokens` 是会话各次模型调用 `usage.reasoning` 的和（已包含在 completion 里，只作观察字段，不进成本）；缺 usage 的轮次按 0 计。",
      ].join("\n"),
    );
  });

  test("两个档位都没首包时表格明说拿不到", () => {
    const text = reportOfThinkings({
      left: fileOf("off", [turnOf({ thinking: "off", firstByteMs: null })]),
      right: fileOf("low", [turnOf({ thinking: "low", firstByteMs: null })]),
    });

    expect(text).toContain("| -（拿不到） |");
  });
});
