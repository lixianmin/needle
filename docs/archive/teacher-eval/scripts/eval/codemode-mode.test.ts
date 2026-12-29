/**
 * `codemode-mode.ts` 的用例：盲评顺序、脚本工具名解析、跨模式采集、按模式汇总与报告。
 * 全部是纯数据与假实现：不碰库、不联网。
 *
 * 报告就是这两个脚本的产出，所以表格与结论按整段文本断言：措辞变了要跟着改测试，
 * 但改错一个字也拦得住。
 */
import { describe, expect, test } from "bun:test";

import { systemPromptFor } from "../../app/chat/tools/system-prompt.ts";
import {
  collectModesOf,
  type ModeCollectDeps,
  modeOrderOf,
  modeSystemPromptOf,
  type ModePair,
  type ModeRunsFile,
  modeStatsOf,
  type ModeTurn,
  type ModeTurnSample,
  percentDeltaOf,
  reportOfModes,
  scriptToolNamesOf,
  scriptUsageOf,
  summarizeModes,
} from "./codemode-mode.ts";
import type { JudgeVerdict, PairJudgement } from "./quality-blind.ts";
import type { EvalQuestion } from "./retrieval-plan-report.ts";

/**
 * 分臂的系统提示（spec 12-13T07-35）：`only` 侧必须与生产文案逐字相等，
 * `on` 侧换成「简单查询可直接调工具」那份。
 */
describe("modeSystemPromptOf", () => {
  test("only 侧逐字沿用生产文案", () => {
    expect(modeSystemPromptOf("only")).toBe(systemPromptFor("SAG-1"));
  });

  test("on 侧是模式专属文案：允许直连工具", () => {
    const on = modeSystemPromptOf("on");

    expect(on).not.toBe(modeSystemPromptOf("only"));
    expect(on).toContain("可以直接调用");
  });
});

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
function turnOf(overrides: Partial<ModeTurn> & { mode: ModeTurn["mode"] }): ModeTurn {
  return {
    questionId: "Q01",
    round: 1,
    answer: "答 [u-1]。",
    citedUnitIds: ["u-1"],
    evidenceUnitIds: ["u-1"],
    hardCheckFailed: false,
    promptTokens: 10,
    completionTokens: 4,
    totalMs: 100,
    codemodeCalls: 1,
    scriptToolNames: ["sag_search"],
    ...overrides,
  };
}

/** 一份 runs：`pairs` 默认空，汇总时三轴按 0 算。 */
function fileOf(
  mode: ModeTurn["mode"],
  runs: readonly ModeTurn[] = [],
  pairs: readonly ModePair[] = [],
): ModeRunsFile {
  return {
    createdAt: "2026-12-10T17:13:00.000+08:00",
    seed: 1,
    repeats: 1,
    plan: "SAG-1",
    mode,
    runs,
    pairs,
  };
}

const ON_TURN = turnOf({ mode: "on", promptTokens: 10 });
const ONLY_TURN = turnOf({ mode: "only", promptTokens: 20, scriptToolNames: ["web_search"] });

/** 甲侧给 on 的结论：on 拿 (4,4,4)，only 拿 (3,3,3)。 */
const PAIR_ON_JIA: ModePair = {
  questionId: "Q01",
  round: 1,
  jiaMode: "on",
  yiMode: "only",
  judgeFailed: false,
  verdict: VERDICT,
  promptTokens: 1,
  completionTokens: 1,
};

/** 同一轮反过来：甲侧是 only，于是 on 拿 (1,1,1)、only 拿 (5,5,5)。 */
const PAIR_ONLY_JIA: ModePair = {
  ...PAIR_ON_JIA,
  jiaMode: "only",
  yiMode: "on",
  verdict: {
    jia: { factual: 5, coverage: 5, supported: 5, note: "" },
    yi: { factual: 1, coverage: 1, supported: 1, note: "" },
    winner: "jia",
    why: "乙更稳",
  },
};

/** 解盲汇总的标准样本：on 三轴 2.5、only 三轴 4。 */
const RUNS = {
  on: fileOf("on", [ON_TURN, ON_TURN], [PAIR_ON_JIA, PAIR_ONLY_JIA]),
  only: fileOf("only", [ONLY_TURN], [PAIR_ON_JIA, PAIR_ONLY_JIA]),
};

describe("modeOrderOf", () => {
  test("同一入参永远同一顺序，两侧互斥", () => {
    expect(modeOrderOf(7, "Q01", 1)).toStrictEqual(modeOrderOf(7, "Q01", 1));
    const order = modeOrderOf(7, "Q01", 1);

    expect([order.jia, order.yi].sort()).toStrictEqual(["on", "only"]);
  });

  test("掷出来的顺序钉死：种子落盘后能复现同一套甲乙", () => {
    // 顺序只决定先跑谁；钉住具体值才能保证复跑用的是同一份落盘种子
    expect(modeOrderOf(7, "Q01", 1)).toStrictEqual({ jia: "only", yi: "on" });
    expect(modeOrderOf(7, "Q01", 2)).toStrictEqual({ jia: "on", yi: "only" });
    expect(modeOrderOf(1, "Q01", 1)).toStrictEqual({ jia: "only", yi: "on" });
  });

  test("种子 / 题号 / 轮次任一变化都会重新掷", () => {
    const orders = new Set(
      [
        [1, "Q01", 1],
        [2, "Q01", 1],
        [1, "Q02", 1],
        [1, "Q01", 2],
      ].map(([seed, questionId, round]) =>
        JSON.stringify(modeOrderOf(seed as number, questionId as string, round as number)),
      ),
    );

    expect(orders.size).toBeGreaterThan(1);
  });
});

describe("scriptToolNamesOf / scriptUsageOf", () => {
  test("按出现次数重复列出 tools.<name>", () => {
    const code = "await tools.sag_search({}); const r = await tools.web_search({});";

    expect(scriptToolNamesOf(code)).toStrictEqual(["sag_search", "web_search"]);
    expect(scriptToolNamesOf("tools.sag_search({}); tools.sag_search({});")).toStrictEqual([
      "sag_search",
      "sag_search",
    ]);
  });

  test("不是 tools.<name> 形状的不算", () => {
    expect(scriptToolNamesOf("my_tools.sag_search(); tools['sag_search']();")).toStrictEqual([]);
  });

  test("每次 codemode 调用算一次，空脚本没有工具名", () => {
    expect(scriptUsageOf(["tools.sag_search({});", ""])).toStrictEqual({
      codemodeCalls: 2,
      scriptToolNames: ["sag_search"],
    });
  });
});

describe("collectModesOf", () => {
  const written: string[] = [];
  const texts: string[] = [];
  /** `calls` 按提问顺序记 `题号#轮次:模式`：断言「甲先跑」靠它，不靠 runs 的最终排列。 */
  const deps = (
    calls: string[] = [],
    overrides: Partial<ModeCollectDeps> = {},
  ): ModeCollectDeps => ({
    questions: QUESTIONS,
    repeats: 2,
    seed: 7,
    createdAt: "2026-10-01T00:00:00.000+08:00",
    runTurn: ({ question, mode, round }) => {
      calls.push(`${question.id}#${String(round)}:${mode}`);

      return Promise.resolve({
        answer: mode === "on" ? `甲 [u-1]。` : `乙 [u-9]。`,
        evidenceUnitIds: ["u-1"],
        promptTokens: mode === "on" ? 10 : 20,
        completionTokens: 4,
        totalMs: round === 1 ? 100 : 200,
        codemodeCalls: 1,
        scriptToolNames: [mode === "on" ? "sag_search" : "web_search"],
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

  test("每题每轮跑两个模式，两份 runs 各留自己那一半", async () => {
    written.length = 0;
    const runs = await collectModesOf(deps());

    expect(runs.on.runs).toHaveLength(4);
    expect(runs.only.runs).toHaveLength(4);
    expect(runs.on.pairs).toHaveLength(4);
    expect(runs.on.plan).toBe("SAG-1");
    expect(runs.on.mode).toBe("on");
    expect(runs.only.mode).toBe("only");
    expect(written).toStrictEqual([
      "bundle-Q01-1.json",
      "bundle-Q01-2.json",
      "bundle-Q02-1.json",
      "bundle-Q02-2.json",
    ]);
  });

  test("先跑哪一侧跟着盲评顺序，硬闸按各自证据判", async () => {
    const calls: string[] = [];
    const runs = await collectModesOf(deps(calls));
    // 每题每轮必须是「甲 → 乙」：`order.jia` 先跑，不然后跑者恒吃热缓存
    expect(calls).toStrictEqual(
      runs.on.pairs.flatMap((pair) => [
        `${pair.questionId}#${String(pair.round)}:${pair.jiaMode}`,
        `${pair.questionId}#${String(pair.round)}:${pair.yiMode}`,
      ]),
    );

    expect(runs.on.runs.every((run) => !run.hardCheckFailed)).toBe(true);
    expect(runs.only.runs.every((run) => run.hardCheckFailed)).toBe(true);
    expect(runs.on.runs[0]?.citedUnitIds).toStrictEqual(["u-1"]);
  });

  test("盲评材料是那一轮的两侧：题号、轮次、答案与引用正文，末尾带换行", async () => {
    texts.length = 0;
    await collectModesOf(deps());

    // 种子 7 / Q01 / 第 1 轮掷出「甲 = only」
    expect(JSON.parse(texts[0] ?? "null")).toStrictEqual({
      questionId: "Q01",
      round: 1,
      question: "问题一？",
      jia: { answer: "乙 [u-9]。", citations: [{ unitId: "u-9", text: "正文-u-9" }] },
      yi: { answer: "甲 [u-1]。", citations: [{ unitId: "u-1", text: "正文-u-1" }] },
    });
    expect(texts[0]?.endsWith("\n")).toBe(true);
  });

  test("一轮报错照常落盘：error 只在有错时出现", async () => {
    const sample: ModeTurnSample = {
      answer: "答 [u-1]。",
      evidenceUnitIds: ["u-1"],
      promptTokens: 1,
      completionTokens: 1,
      totalMs: 1,
      codemodeCalls: 0,
      scriptToolNames: [],
      error: "模型报错",
    };
    const failed = await collectModesOf(deps([], { runTurn: () => Promise.resolve(sample) }));

    expect(failed.on.runs[0]?.error).toBe("模型报错");
    const clean = await collectModesOf(deps());

    expect("error" in (clean.on.runs[0] ?? {})).toBe(false);
  });

  test("评委没给结论记 judgeFailed 与 judgeError，给了就不带 error 键", async () => {
    const judged = await collectModesOf(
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

    expect(judged.on.pairs[0]?.judgeFailed).toBe(true);
    expect(judged.on.pairs[0]?.judgeError).toBe("缺轴");
    expect(judged.on.pairs[0]?.verdict).toBeNull();
    const clean = await collectModesOf(deps());

    expect(clean.on.pairs[0]?.judgeFailed).toBe(false);
    expect("judgeError" in (clean.on.pairs[0] ?? {})).toBe(false);
  });
});

describe("modeStatsOf / summarizeModes", () => {
  test("三轴按模式解盲；成本、延迟、调用与工具名算每轮均值/分布", () => {
    const stats = modeStatsOf(RUNS.on);

    // 甲侧给 on 的分数：pairOnJia 的 jia(4) + pairOnlyJia 的 yi(1) → 2.5
    expect(stats.factual).toBe(2.5);
    expect(stats.coverage).toBe(2.5);
    expect(stats.supported).toBe(2.5);
    expect(stats.turns).toBe(2);
    expect(stats.judged).toBe(2);
    expect(stats.promptTokens).toBe(10);
    expect(stats.completionTokens).toBe(4);
    expect(stats.durationMs).toBe(100);
    expect(stats.codemodeCalls).toBe(1);
    expect(stats.toolNames).toStrictEqual([{ name: "sag_search", count: 2 }]);
  });

  test("工具名分布按次数降序、并列按名字；没有工具名打短横", () => {
    const stats = modeStatsOf(
      fileOf("on", [
        turnOf({ mode: "on", scriptToolNames: ["c", "b"] }),
        turnOf({ mode: "on", scriptToolNames: ["a", "b"] }),
      ]),
    );

    // b 出现两次排最前；a 与 c 各一次，按名字排
    expect(stats.toolNames).toStrictEqual([
      { name: "b", count: 2 },
      { name: "a", count: 1 },
      { name: "c", count: 1 },
    ]);
    const table = summarizeModes({
      on: fileOf("on", [
        turnOf({ mode: "on", scriptToolNames: ["c", "b"] }),
        turnOf({ mode: "on", scriptToolNames: ["a", "b"] }),
      ]),
      only: fileOf("only"),
    }).table;

    expect(table).toContain(
      "| on | 2 | 0 | 0.00 | 0.00 | 0.00 | 0 | 10.00 | 4.00 | 100.00 | 1.00 | b×2, a×1, c×1 |",
    );
    expect(table).toContain(
      "| only | 0 | 0 | 0.00 | 0.00 | 0.00 | 0 | 0.00 | 0.00 | 0.00 | 0.00 | - |",
    );
  });

  test("结论：三轴差过 0.5 才算显著，推荐分高的一侧", () => {
    const report = summarizeModes(RUNS);

    // on 拿 4 与 1（均值 2.5），only 拿 3 与 5（均值 4）
    expect(report.axisGap).toBe(1.5);
    expect(report.significant).toBe(true);
    expect(report.conclusion).toBe(
      "两模式质量差异显著：三轴均值最大差 1.50 ≥ 0.5。promptTokens +100.0%、completionTokens +0.0%、durationMs +0.0%（only 相对 on）。",
    );
    expect(report.recommendation).toBe(
      "建议缺省用 only：质量差过 0.5 阈值，选差距最大的 factual/coverage/supported 轴更高的 only（factual 2.50 vs 4.00、coverage 2.50 vs 4.00、supported 2.50 vs 4.00）。",
    );
  });

  test("恰好 0.5 也算显著：阈值是 ≥", () => {
    const pairs = [
      { ...PAIR_ON_JIA, verdict: verdictOf([5, 3, 3], [4.5, 3, 3]) },
      { ...PAIR_ONLY_JIA, verdict: verdictOf([4.5, 3, 3], [5, 3, 3]) },
    ];
    const report = summarizeModes({
      on: fileOf("on", [ON_TURN], pairs),
      only: fileOf("only", [ONLY_TURN], pairs),
    });

    expect(report.axisGap).toBe(0.5);
    expect(report.significant).toBe(true);
    expect(report.conclusion).toContain("差异显著");
  });

  test("显著时按差距最大的轴定向；两轴方向相反算平手，保留 only", () => {
    // on 拿 (5,5,0)、only 拿 (0,5,5)：最大差距落在 factual(+5) 与 supported(-5)，方向相反
    const pairs = [
      { ...PAIR_ON_JIA, verdict: verdictOf([5, 5, 0], [0, 5, 5]) },
      { ...PAIR_ONLY_JIA, verdict: verdictOf([0, 5, 5], [5, 5, 0]) },
    ];
    const split = summarizeModes({
      on: fileOf("on", [ON_TURN], pairs),
      only: fileOf("only", [ONLY_TURN], pairs),
    });

    expect(split.significant).toBe(true);
    expect(split.recommendation).toContain("方向相反");
    expect(split.recommendation).toContain("建议缺省用 only：");
  });

  test("显著时只看差距最大的轴，其余轴不进理由", () => {
    // on (5,5,3) / only (0,0,3)：最大差距 5 落在 factual 与 coverage，supported 打平
    const pairs = [
      { ...PAIR_ON_JIA, verdict: verdictOf([5, 5, 3], [0, 0, 3]) },
      { ...PAIR_ONLY_JIA, verdict: verdictOf([0, 0, 3], [5, 5, 3]) },
    ];
    const report = summarizeModes({
      on: fileOf("on", [ON_TURN], pairs),
      only: fileOf("only", [ONLY_TURN], pairs),
    });

    expect(report.recommendation).toBe(
      "建议缺省用 on：质量差过 0.5 阈值，选差距最大的 factual/coverage 轴更高的 on（factual 5.00 vs 0.00、coverage 5.00 vs 0.00）。",
    );
    expect(report.recommendation).not.toContain("supported");
    expect(report.recommendation).not.toContain("方向相反");
  });

  test("质量平手时先比硬闸失败：它是这一轮不算分的失败", () => {
    const report = summarizeModes({
      on: fileOf("on", [ON_TURN]),
      only: fileOf("only", [{ ...ONLY_TURN, hardCheckFailed: true }]),
    });

    expect(report.significant).toBe(false);
    expect(report.recommendation).toBe(
      "建议缺省用 on：质量无显著差异，选硬闸失败更少的 on（0 vs 1）。",
    );
    const flipped = summarizeModes({
      on: fileOf("on", [{ ...ON_TURN, hardCheckFailed: true }]),
      only: fileOf("only", [ONLY_TURN]),
    });

    expect(flipped.recommendation).toContain("选硬闸失败更少的 only（1 vs 0）");
  });

  test("没有显著质量差时改比成本，成本相同比延迟", () => {
    const flat = summarizeModes({
      on: fileOf("on", [ON_TURN]),
      only: fileOf("only", [ONLY_TURN]),
    });
    const cheaperOn = summarizeModes({
      on: fileOf("on", [{ ...ON_TURN, promptTokens: 5 }]),
      only: fileOf("only", [{ ...ONLY_TURN, promptTokens: 50 }]),
    });
    const fasterOnly = summarizeModes({
      // 两侧 token 打平，才落到比较延迟的分支
      on: fileOf("on", [{ ...ON_TURN, totalMs: 200 }]),
      only: fileOf("only", [{ ...ONLY_TURN, promptTokens: 10, totalMs: 100 }]),
    });

    expect(flat.conclusion).toBe(
      "两模式质量无显著差异：三轴均值最大差 0.00 < 0.5。promptTokens +100.0%、completionTokens +0.0%、durationMs +0.0%（only 相对 on）。",
    );
    expect(flat.recommendation).toBe(
      "建议缺省用 on：质量无显著差异，选成本更低的 on（prompt+completion tokens）。",
    );
    expect(cheaperOn.significant).toBe(false);
    expect(cheaperOn.recommendation).toContain("建议缺省用 on：");
    // 反过来：只有一侧更省，推荐跟着换边
    const cheaperOnly = summarizeModes({
      on: fileOf("on", [{ ...ON_TURN, promptTokens: 50 }]),
      only: fileOf("only", [{ ...ONLY_TURN, promptTokens: 5 }]),
    });

    expect(cheaperOnly.recommendation).toBe(
      "建议缺省用 only：质量无显著差异，选成本更低的 only（prompt+completion tokens）。",
    );
    // on 200ms、only 100ms：两侧 token 打平，落到比延迟
    expect(fasterOnly.recommendation).toBe(
      "建议缺省用 only：质量与成本都接近，选延迟更低的 only。",
    );
    expect(flat.on.judged).toBe(0);
  });

  test("延迟也打平就保留 on：<= 把打平算给 on", () => {
    const report = summarizeModes({
      on: fileOf("on", [{ ...ON_TURN, totalMs: 100 }]),
      only: fileOf("only", [{ ...ONLY_TURN, promptTokens: 10, totalMs: 100 }]),
    });

    expect(report.recommendation).toBe("建议缺省用 on：质量与成本都接近，选延迟更低的 on。");
  });

  test("硬闸失败、报错与判定失败都单独计数", () => {
    const withFailures = fileOf(
      "on",
      [
        turnOf({ mode: "on", hardCheckFailed: true }),
        turnOf({ mode: "on", error: "模型报错" }),
        ON_TURN,
      ],
      // 判定失败（verdict null）与「判废但仍有结论」两种都排掉：三轴只算有结论又有明文的轮次
      [
        { ...PAIR_ON_JIA, judgeFailed: true, verdict: null, judgeError: "缺轴" },
        { ...PAIR_ON_JIA, judgeFailed: true },
        { ...PAIR_ON_JIA, judgeFailed: false, verdict: null },
        PAIR_ON_JIA,
      ],
    );
    const stats = modeStatsOf(withFailures);

    expect(stats.hardCheckFailures).toBe(1);
    expect(stats.errors).toBe(1);
    expect(stats.judgeFailures).toBe(2);
    expect(stats.judged).toBe(1);
    expect(stats.factual).toBe(4);
  });

  test("percentage：分母 0 打短横，打平也算升", () => {
    expect(percentDeltaOf(10, 12)).toBe("+20.0%");
    expect(percentDeltaOf(10, 5)).toBe("-50.0%");
    expect(percentDeltaOf(0, 5)).toBe("-");
    expect(percentDeltaOf(10, 10)).toBe("+0.0%");
  });

  test("报告含表头、结论与口径", () => {
    const text = reportOfModes(RUNS);

    expect(text).toContain("| 模式 | 轮数 | 盲评 | factual |");
    expect(text).toContain("| on |");
    expect(text).toContain("| only |");
    expect(text).toContain("结论：");
    expect(text).toContain("口径：");
    // 两臂提示词长度单列：token 差里混着这份差异（premortem 2）
    expect(text).toContain(
      `提示词长度（字符）：on ${String([...modeSystemPromptOf("on")].length)}、only ${String([...modeSystemPromptOf("only")].length)}。`,
    );
    expect(text).toContain("不可直接归因于模式");
  });

  test("报告全文逐行对得上：标题、种子行、表格、结论、推荐与口径", () => {
    expect(reportOfModes(RUNS)).toBe(
      [
        "# codemode.mode 对照（计划 SAG-1）",
        "",
        "随机种子 1，每模式 1 轮/题，创建于 2026-12-10T17:13:00.000+08:00。",
        "",
        "| 模式 | 轮数 | 盲评 | factual | coverage | supported | 硬闸失败 | promptTokens | completionTokens | durationMs | codemode 调用/轮 | 脚本工具名分布 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        "| on | 2 | 2 | 2.50 | 2.50 | 2.50 | 0 | 10.00 | 4.00 | 100.00 | 1.00 | sag_search×2 |",
        "| only | 1 | 2 | 4.00 | 4.00 | 4.00 | 0 | 20.00 | 4.00 | 100.00 | 1.00 | web_search×1 |",
        "",
        "结论：两模式质量差异显著：三轴均值最大差 1.50 ≥ 0.5。promptTokens +100.0%、completionTokens +0.0%、durationMs +0.0%（only 相对 on）。",
        "建议缺省用 only：质量差过 0.5 阈值，选差距最大的 factual/coverage/supported 轴更高的 only（factual 2.50 vs 4.00、coverage 2.50 vs 4.00、supported 2.50 vs 4.00）。",
        "",
        `提示词长度（字符）：on ${String([...modeSystemPromptOf("on")].length)}、only ${String([...modeSystemPromptOf("only")].length)}。`,
        "两臂提示词本来就不同长，上面 token 与延迟的差里含这份提示词差异，不可直接归因于模式。",
        "",
        "口径：三轴由盲评给出（甲/乙 随机分配，材料不含模式名）；「无显著差异」= 三轴均值最大差 < 0.5；",
        "成本与延迟是每轮均值（含会话建立）；脚本工具名按 `tools.<name>` 在脚本里的出现次数统计。",
      ].join("\n"),
    );
  });
});
