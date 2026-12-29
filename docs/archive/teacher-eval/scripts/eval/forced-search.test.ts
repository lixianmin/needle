/**
 * `forced-search.ts` 的用例：强制提示词的开关（关时逐字等于现状）、甲乙顺序、跨臂采集、
 * 按臂汇总（含外部资料采纳率与噪声）与报告全文。
 * 全部是纯数据与假实现：不碰库、不联网。
 */
import { describe, expect, test } from "bun:test";

import type { Annotation } from "./external-annotation.ts";
import {
  type ArmOrder,
  armOrderOf,
  armStatsOf,
  collectSearchOf,
  FORCED_SEARCH_TEXT,
  forcedSearchPromptOf,
  reportOfSearch,
  type SearchCollectDeps,
  type SearchPair,
  type SearchRuns,
  type SearchRunsFile,
  type SearchTurn,
  type SearchTurnSample,
  summarizeArms,
} from "./forced-search.ts";
import type { JudgeVerdict } from "./quality-blind.ts";
import type { EvalQuestion } from "./retrieval-plan-report.ts";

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

/** 一轮问答的假产出：两臂只差联网调用次数。 */
function sampleOfArm(arm: "baseline" | "forced"): SearchTurnSample {
  return {
    answer: "答 [u-1]。",
    evidenceUnitIds: ["u-1"],
    promptTokens: arm === "forced" ? 20 : 10,
    completionTokens: 4,
    totalMs: arm === "forced" ? 200 : 100,
    webCalls: arm === "forced" ? 1 : 0,
    webMs: arm === "forced" ? 80 : 0,
    codemodeCalls: 1,
    scriptToolNames: arm === "forced" ? ["sag_search", "web_search"] : ["sag_search"],
  };
}

/** 一条落盘轮次：只写断言关心的字段，其余给固定值。 */
function turnOf(overrides: Partial<SearchTurn> & { arm: SearchTurn["arm"] }): SearchTurn {
  return {
    questionId: "Q01",
    round: 1,
    answer: "答 [u-1]。",
    citedUnitIds: ["u-1"],
    evidenceUnitIds: ["u-1"],
    sentences: 1,
    hardCheckFailed: false,
    promptTokens: 10,
    completionTokens: 4,
    totalMs: 100,
    webCalls: 0,
    webMs: 0,
    codemodeCalls: 1,
    scriptToolNames: ["sag_search"],
    ...overrides,
  };
}

/** 一份 runs：`pairs` 默认空，汇总时三轴按 0 算。 */
function fileOf(
  arm: SearchTurn["arm"],
  runs: readonly SearchTurn[] = [],
  pairs: readonly SearchPair[] = [],
): SearchRunsFile {
  return {
    createdAt: "2026-12-13T18:18:00.000+08:00",
    seed: 1,
    repeats: 1,
    plan: "SAG-1",
    arm,
    runs,
    pairs,
  };
}

/** 甲侧给了 baseline 的结论：baseline 拿 (4,4,4)，forced 拿 (3,3,3)。 */
const PAIR_BASELINE_JIA: SearchPair = {
  questionId: "Q01",
  round: 1,
  jiaArm: "baseline",
  yiArm: "forced",
  judgeFailed: false,
  verdict: VERDICT,
  promptTokens: 1,
  completionTokens: 1,
};

/** 同一轮反过来：甲侧是 forced，于是 forced 拿 (1,1,1)、baseline 拿 (5,5,5)。 */
const PAIR_FORCED_JIA: SearchPair = {
  ...PAIR_BASELINE_JIA,
  jiaArm: "forced",
  yiArm: "baseline",
  verdict: {
    jia: { factual: 1, coverage: 1, supported: 1, note: "" },
    yi: { factual: 5, coverage: 5, supported: 5, note: "" },
    winner: "yi",
    why: "乙更稳",
  },
};

describe("forcedSearchPromptOf", () => {
  test("关掉时逐字等于现状：连末尾换行都不多一个", () => {
    for (const question of ["问题一？", "带换行的问题\n第二行", ""]) {
      expect(forcedSearchPromptOf(question, false)).toBe(question);
    }
  });

  test("打开时在末尾追加强制并行指令", () => {
    const text = forcedSearchPromptOf("问题一？", true);

    expect(text).toBe(`问题一？\n\n${FORCED_SEARCH_TEXT}`);
    expect(text.endsWith(FORCED_SEARCH_TEXT)).toBe(true);
  });

  test("指令本身说清三件事：并行、两边都读、区分书内与外部", () => {
    expect(FORCED_SEARCH_TEXT).toContain("Promise.all");
    expect(FORCED_SEARCH_TEXT).toContain("tools.sag_search");
    expect(FORCED_SEARCH_TEXT).toContain("tools.web_search");
    expect(FORCED_SEARCH_TEXT).toContain("两边");
    expect(FORCED_SEARCH_TEXT).toContain("书内证据");
    expect(FORCED_SEARCH_TEXT).toContain("外部资料");
  });
});

describe("armOrderOf", () => {
  test("同一入参永远同一顺序，两侧互斥", () => {
    expect(armOrderOf(7, "Q01", 1)).toStrictEqual(armOrderOf(7, "Q01", 1));
    const order: ArmOrder = armOrderOf(7, "Q01", 1);

    expect([order.jia, order.yi].sort()).toStrictEqual(["baseline", "forced"]);
  });

  test("掷出来的顺序钉死：种子落盘后能复现同一套甲乙", () => {
    // 顺序只决定先跑谁；钉住具体值才能保证复跑用的是同一份落盘种子
    expect(armOrderOf(7, "Q01", 1)).toStrictEqual({ jia: "forced", yi: "baseline" });
    expect(armOrderOf(7, "Q01", 2)).toStrictEqual({ jia: "baseline", yi: "forced" });
    expect(armOrderOf(1, "Q01", 1)).toStrictEqual({ jia: "forced", yi: "baseline" });
  });

  test("种子 / 题号 / 轮次任一变化都会重新掷", () => {
    const orders = new Set(
      [
        [1, "Q01", 1],
        [2, "Q01", 1],
        [1, "Q02", 1],
        [1, "Q01", 2],
      ].map(([seed, questionId, round]) =>
        JSON.stringify(armOrderOf(seed as number, questionId as string, round as number)),
      ),
    );

    expect(orders.size).toBeGreaterThan(1);
  });
});

describe("collectSearchOf", () => {
  const written: string[] = [];
  const texts: string[] = [];
  const annotated: string[] = [];
  /** `calls` 按提问顺序记 `题号#轮次:臂`：断言「甲先跑」靠它，不靠 runs 的最终排列。 */
  const deps = (
    calls: string[] = [],
    overrides: Partial<SearchCollectDeps> = {},
  ): SearchCollectDeps => ({
    questions: QUESTIONS,
    repeats: 2,
    seed: 7,
    createdAt: "2026-12-13T18:18:00.000+08:00",
    runTurn: ({ question, arm, round }) => {
      calls.push(`${question.id}#${String(round)}:${arm}`);

      return Promise.resolve(sampleOfArm(arm));
    },
    judge: () => Promise.resolve({ verdict: VERDICT, promptTokens: 11, completionTokens: 5 }),
    annotate: (input, requestId): Promise<Annotation> => {
      annotated.push(`${requestId}:${input.question}`);

      return Promise.resolve({
        tally: { book: 3, external: 1, other: 0, noise: 1 },
        promptTokens: 2,
        completionTokens: 1,
      });
    },
    excerptsOf: (citedIds) => citedIds.map((unitId) => ({ unitId, text: `正文-${unitId}` })),
    writeBundle: (name, text) => {
      written.push(name);
      texts.push(text);

      return Promise.resolve();
    },
    ...overrides,
  });

  test("每题每轮跑两臂，两份 runs 各留自己那一半", async () => {
    written.length = 0;
    const runs = await collectSearchOf(deps());

    expect(runs.baseline.runs).toHaveLength(4);
    expect(runs.forced.runs).toHaveLength(4);
    expect(runs.baseline.pairs).toHaveLength(4);
    expect(runs.baseline.plan).toBe("SAG-1");
    expect(runs.baseline.arm).toBe("baseline");
    expect(runs.forced.arm).toBe("forced");
    expect(written).toStrictEqual([
      "bundle-Q01-1.json",
      "bundle-Q01-2.json",
      "bundle-Q02-1.json",
      "bundle-Q02-2.json",
    ]);
  });

  test("先跑哪一侧跟着盲评顺序；溯源标注用原问题、requestId 带题号与轮次", async () => {
    const calls: string[] = [];
    annotated.length = 0;
    const runs = await collectSearchOf(deps(calls));

    expect(calls).toStrictEqual(
      runs.baseline.pairs.flatMap((pair) => [
        `${pair.questionId}#${String(pair.round)}:${pair.jiaArm}`,
        `${pair.questionId}#${String(pair.round)}:${pair.yiArm}`,
      ]),
    );
    expect(annotated[0]).toBe("forced-search-annotate-Q01-1:问题一？");
    expect(runs.baseline.runs[0]?.tally).toStrictEqual({
      book: 3,
      external: 1,
      other: 0,
      noise: 1,
    });
  });

  test("盲评材料是那一轮的两侧：题号、轮次、答案与引用正文，末尾带换行", async () => {
    texts.length = 0;
    await collectSearchOf(deps());

    // 种子 7 / Q01 / 第 1 轮掷出「甲 = forced」
    expect(JSON.parse(texts[0] ?? "null")).toStrictEqual({
      questionId: "Q01",
      round: 1,
      question: "问题一？",
      jia: { answer: "答 [u-1]。", citations: [{ unitId: "u-1", text: "正文-u-1" }] },
      yi: { answer: "答 [u-1]。", citations: [{ unitId: "u-1", text: "正文-u-1" }] },
    });
    expect(texts[0]?.endsWith("\n")).toBe(true);
    // 材料里不许出现臂名：泄漏了就谈不上盲评
    expect(texts[0]).not.toContain("forced");
    expect(texts[0]).not.toContain("baseline");
  });

  test("标注判废照常落盘：annotationError 只在有错时出现", async () => {
    const failed = await collectSearchOf(
      deps([], {
        annotate: () =>
          Promise.resolve({ tally: null, error: "缺轴", promptTokens: 0, completionTokens: 0 }),
      }),
    );

    expect(failed.baseline.runs[0]?.annotationError).toBe("缺轴");
    expect("tally" in (failed.baseline.runs[0] ?? {})).toBe(false);
    const clean = await collectSearchOf(deps());

    expect("annotationError" in (clean.baseline.runs[0] ?? {})).toBe(false);
  });

  test("一轮问答报错照常落盘：error 只在有错时出现", async () => {
    const sample: SearchTurnSample = { ...sampleOfArm("baseline"), error: "模型报错" };
    const failed = await collectSearchOf(deps([], { runTurn: () => Promise.resolve(sample) }));

    expect(failed.baseline.runs[0]?.error).toBe("模型报错");
    const clean = await collectSearchOf(deps());

    expect("error" in (clean.baseline.runs[0] ?? {})).toBe(false);
  });

  test("评委没给结论记 judgeFailed 与 judgeError", async () => {
    const judged = await collectSearchOf(
      deps([], {
        judge: () =>
          Promise.resolve({ verdict: null, error: "缺轴", promptTokens: 0, completionTokens: 0 }),
      }),
    );

    expect(judged.forced.pairs[0]?.judgeFailed).toBe(true);
    expect(judged.forced.pairs[0]?.judgeError).toBe("缺轴");
  });
});

describe("armStatsOf / summarizeArms", () => {
  const RUNS: SearchRuns = {
    baseline: fileOf(
      "baseline",
      [
        turnOf({ arm: "baseline", tally: { book: 3, external: 1, other: 0, noise: 0 } }),
        turnOf({ arm: "baseline", tally: { book: 1, external: 1, other: 0, noise: 1 } }),
      ],
      [PAIR_BASELINE_JIA, PAIR_FORCED_JIA],
    ),
    forced: fileOf(
      "forced",
      [
        turnOf({
          arm: "forced",
          webCalls: 2,
          webMs: 120,
          tally: { book: 1, external: 3, other: 0, noise: 2 },
        }),
      ],
      [PAIR_BASELINE_JIA, PAIR_FORCED_JIA],
    ),
  };

  test("三轴按臂解盲；句子分档求和后算采纳率与噪声率", () => {
    const baseline = armStatsOf(RUNS.baseline);

    // 甲侧给 baseline 的分数：pairBaselineJia 的 jia(4) + pairForcedJia 的 yi(5) → 4.5
    expect(baseline.factual).toBe(4.5);
    expect(baseline.judged).toBe(2);
    expect(baseline.annotated).toBe(2);
    expect(baseline.bookSentences).toBe(4);
    expect(baseline.externalSentences).toBe(2);
    expect(baseline.noiseSentences).toBe(1);
    expect(baseline.adoption).toBeCloseTo(0.3333, 4);
    expect(baseline.noise).toBe(0.5);
    expect(baseline.webCalls).toBe(0);
    const forced = armStatsOf(RUNS.forced);

    expect(forced.factual).toBe(2);
    expect(forced.adoption).toBe(0.75);
    expect(forced.noise).toBeCloseTo(0.6666666, 5);
    expect(forced.webCalls).toBe(2);
    expect(forced.webMs).toBe(120);
  });

  test("没有标注时采纳率与噪声率打 null，判废计数单列", () => {
    const stats = armStatsOf(
      fileOf("forced", [
        turnOf({ arm: "forced", annotationError: "缺轴" }),
        turnOf({ arm: "forced", error: "模型报错" }),
      ]),
    );

    expect(stats.adoption).toBeNull();
    expect(stats.noise).toBeNull();
    expect(stats.judgeAnnotateFailures).toBe(1);
    expect(stats.errors).toBe(1);
  });

  test("结论：三轴差过 0.5 且方向一致时才说可以改强制并行", () => {
    const forcedAhead: readonly SearchPair[] = [
      {
        ...PAIR_BASELINE_JIA,
        verdict: {
          jia: { factual: 2, coverage: 2, supported: 2, note: "" },
          yi: { factual: 5, coverage: 5, supported: 5, note: "" },
          winner: "yi",
          why: "",
        },
      },
    ];
    const better = summarizeArms({
      baseline: fileOf("baseline", [], forcedAhead),
      forced: fileOf("forced", [], forcedAhead),
    });

    expect(better.significant).toBe(true);
    expect(better.recommendation).toContain("可以改成强制并行");
    const worse = summarizeArms({
      baseline: fileOf("baseline", [], [PAIR_BASELINE_JIA]),
      forced: fileOf("forced", [], [PAIR_BASELINE_JIA]),
    });

    expect(worse.significant).toBe(true);
    expect(worse.recommendation).toContain("建议不改生产");
    expect(worse.recommendation).toContain("现状更高");
  });

  test("三轴方向相反算平手：不改生产", () => {
    const pairs: readonly SearchPair[] = [
      {
        ...PAIR_BASELINE_JIA,
        verdict: {
          jia: { factual: 5, coverage: 3, supported: 1, note: "" },
          yi: { factual: 1, coverage: 3, supported: 5, note: "" },
          winner: "tie" as const,
          why: "",
        },
      },
    ];
    const split = summarizeArms({
      baseline: fileOf("baseline", [], pairs),
      forced: fileOf("forced", [], pairs),
    });

    expect(split.significant).toBe(true);
    expect(split.recommendation).toContain("方向相反");
  });

  test("质量平手时看硬闸失败：强制并行更差就不改", () => {
    const report = summarizeArms({
      baseline: fileOf("baseline", [turnOf({ arm: "baseline" })]),
      forced: fileOf("forced", [turnOf({ arm: "forced", hardCheckFailed: true })]),
    });

    expect(report.significant).toBe(false);
    expect(report.recommendation).toContain("硬闸失败更多（1 vs 0）");
    const flat = summarizeArms({
      baseline: fileOf("baseline", [turnOf({ arm: "baseline" })]),
      forced: fileOf("forced", [turnOf({ arm: "forced" })]),
    });

    expect(flat.recommendation).toBe(
      "建议不改生产：质量无显著差异，硬闸失败两边相同（0），强制并行只多花联网调用与外部噪声。",
    );
  });

  test("跑出错的轮次列出来：哪一臂、哪道题、什么错", () => {
    const text = reportOfSearch({
      baseline: fileOf("baseline", [turnOf({ arm: "baseline", error: "网络中断" })]),
      forced: fileOf("forced", [turnOf({ arm: "forced" })]),
    });

    expect(text).toContain("跑出错的轮次（已计入上面两张表）：");
    expect(text).toContain("- `baseline` Q01：网络中断");
    expect(text).not.toContain("`forced` Q01：");
    // 没有报错轮就不出这一节
    expect(
      reportOfSearch({
        baseline: fileOf("baseline", [turnOf({ arm: "baseline" })]),
        forced: fileOf("forced", [turnOf({ arm: "forced" })]),
      }),
    ).not.toContain("跑出错的轮次");
  });

  test("报告含两张表、结论、口径与融合方式讨论", () => {
    const text = reportOfSearch(RUNS);

    expect(text).toContain("# 首轮强制并行「书内检索 + 联网搜索」对照（计划 SAG-1）");
    expect(text).toContain("| 臂 | 轮数 | 盲评 | factual |");
    expect(text).toContain(
      "| 臂 | 标注轮数 | 书内句 | 外部句 | 无依据句 | 外部资料采纳率 | 噪声句 | 噪声率 | 判废标注 |",
    );
    expect(text).toContain("结论：两臂质量差异显著：三轴均值最大差 2.50 ≥ 0.5。");
    expect(text).toContain("口径：");
    expect(text).toContain("## 融合方式的代价（只讨论，未实装）");
    expect(text).toContain("不做融合");
    expect(text).toContain("固定配额 8 条书内 + 3 条外部");
    expect(text).toContain("RRF");
    expect(text).toContain("来源权重");
  });

  test("表格是数值口径：比率按百分比，null 打短横", () => {
    const text = reportOfSearch({
      baseline: fileOf("baseline", [turnOf({ arm: "baseline" })]),
      forced: fileOf("forced", [
        turnOf({ arm: "forced", tally: { book: 1, external: 3, other: 0, noise: 2 } }),
      ]),
    });

    expect(text).toContain(
      "| baseline | 1 | 0 | 0.00 | 0.00 | 0.00 | 0 | 0 | 10.00 | 4.00 | 100.00 | 0.00 | 0.00 | 1.00 |",
    );
    // 未标注的一侧：采纳率与噪声率都打短横
    expect(text).toContain("| baseline | 0 | 0 | 0 | 0 | - | 0 | - | 0 |");
    expect(text).toContain("| forced | 1 | 1 | 3 | 0 | 75.0% | 2 | 66.7% | 0 |");
  });
});
