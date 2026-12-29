/**
 * `codemode.mode` 的 `on` / `only` 对照（spec 12-12T03-27）：两侧只差模式，题目、计划（`SAG-1`）
 * 与轮数都相同，回答盲评后出三轴均值、硬闸、成本与脚本调用的工具名分布。
 *
 * 采集在 `quality-ab.ts`（`--modes`）：真 pi 会话、检索、盲评都在那边装配；本文件只要数据形状、
 * 盲评顺序、脚本工具名解析与汇总，单测直接喂合成数据。
 *
 * 「三轴无显著差异」沿用 `quality-blind.ts` 的口径：三轴均值最大差 < 0.5。只有在质量没有显著
 * 差异时才比成本（tokens）与延迟（durationMs）。
 */
import type { ChatCodemodeMode } from "../../app/chat/tools/pi-session.ts";
import { systemPromptFor } from "../../app/chat/tools/system-prompt.ts";
import { meanOf } from "./ab-report.ts";
import {
  AXIS_GAP_THRESHOLD,
  type BlindBundle,
  type BundleSide,
  type CitationExcerpt,
  hardCheckOf,
  JUDGE_AXES,
  type JudgeAxis,
  type JudgeVerdict,
  type PairJudgement,
} from "./quality-blind.ts";
import type { EvalPlan, EvalQuestion } from "./retrieval-plan-report.ts";

/** 对照的两个模式，顺序即表格顺序。 */
export const CODEMODE_MODES: readonly ChatCodemodeMode[] = ["on", "only"];

/** 两侧共用的检索计划：spec 建议 `SAG-1`，只允许一次检索，两边跑法一致。 */
export const MODE_PLAN: EvalPlan = "SAG-1";

/**
 * 一个模式给模型看的系统提示（spec 12-13T07-35）：上一轮两侧都拿到「只能写脚本」那份，对照不公平。
 *
 * - `only`：逐字沿用生产文案（不传 `directTools`），与线上唯一那份一字不差；
 * - `on`：`directTools` 那份，说清「简单查询直接调、组合 / 循环 / 批量 / 多步才写脚本」。
 *
 * 选「给 `systemPromptFor` 加可选参数」而不是把 `on` 文案搬到评测侧：排版约定那 40 多行
 * 两边共用，搬一份出去迟早漂；生产调用点不传第二参，输出逐字不变。
 */
export function modeSystemPromptOf(mode: ChatCodemodeMode): string {
  return mode === "on"
    ? systemPromptFor(MODE_PLAN, { directTools: true })
    : systemPromptFor(MODE_PLAN);
}

/** 盲代号：与盲评材料一致，只写「甲」「乙」。 */
export type ModeSide = "jia" | "yi";

/** 甲乙各是哪个模式。 */
export interface ModeOrder {
  readonly jia: ChatCodemodeMode;
  readonly yi: ChatCodemodeMode;
}

/** 一轮问答的原始产出：答案、证据、用量、耗时与脚本调用形态。 */
export interface ModeTurnSample {
  readonly answer: string;
  readonly evidenceUnitIds: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalMs: number;
  /** 本轮模型发起 `codemode` 的次数。 */
  readonly codemodeCalls: number;
  /** 脚本里出现的 `tools.<name>`：每次出现记一条（同名出现两次记两条）。 */
  readonly scriptToolNames: readonly string[];
  readonly error?: string;
}

/** 一次（题 × 模式 × 轮）的落盘记录。 */
export interface ModeTurn {
  readonly questionId: string;
  readonly mode: ChatCodemodeMode;
  readonly round: number;
  readonly answer: string;
  readonly citedUnitIds: readonly string[];
  readonly evidenceUnitIds: readonly string[];
  readonly hardCheckFailed: boolean;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalMs: number;
  readonly codemodeCalls: number;
  readonly scriptToolNames: readonly string[];
  readonly error?: string;
}

/** 一次跨模式盲评的落盘记录。 */
export interface ModePair {
  readonly questionId: string;
  readonly round: number;
  readonly jiaMode: ChatCodemodeMode;
  readonly yiMode: ChatCodemodeMode;
  readonly judgeFailed: boolean;
  readonly verdict: JudgeVerdict | null;
  readonly judgeError?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** 一份 `runs-<模式>.json`：该模式的逐轮记录 + 跨模式盲评结论（两份文件各存一份，便于单独读）。 */
export interface ModeRunsFile {
  readonly createdAt: string;
  readonly seed: number;
  readonly repeats: number;
  readonly plan: EvalPlan;
  readonly mode: ChatCodemodeMode;
  readonly runs: readonly ModeTurn[];
  readonly pairs: readonly ModePair[];
}

/** 一次对照的两份 runs。 */
export interface ModeRuns {
  readonly on: ModeRunsFile;
  readonly only: ModeRunsFile;
}

/** FNV-1a：只用来把「种子 + 题号 + 轮次」搅开，不追求密码学强度。 */
function hashOf(text: string): number {
  let hash = 2_166_136_261;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }

  return hash >>> 0;
}

/**
 * 甲乙顺序：同一 `(seed, 题号, 轮次)` 永远给同一个顺序，种子落盘后可复现。
 * 顺序只决定先跑谁：不然后跑的那一侧恒吃热缓存，`totalMs` 不可横向比。
 */
export function modeOrderOf(seed: number, questionId: string, round: number): ModeOrder {
  const mixed = hashOf(`${String(seed)}:${questionId}:${String(round)}`);

  return mixed % 2 === 0 ? { jia: "on", yi: "only" } : { jia: "only", yi: "on" };
}

/** 脚本里 `tools.<name>` 的每次出现：正则只认标识符形状的成员名。 */
const TOOL_REFERENCE = /\btools\.([A-Za-z_$][\w$]*)/gu;

/**
 * 一段脚本里调用的工具名，按出现次数重复列出。
 *
 * 只认 `tools.<name>` 成员调用；`searchTools()` / `describeTool()` 这类 codemode 全局不在此列。
 */
export function scriptToolNamesOf(code: string): string[] {
  return [...code.matchAll(TOOL_REFERENCE)].map((match) => match[1] as string);
}

/**
 * 一次问答的脚本调用形态：`codes` 是一条脚本一段（每个 `codemode` 调用一条）。
 *
 * 调 code 取不到时仍记一次调用，工具名自然为空：调用次数比脚本分布更能反映「模型有没有走 codemode」。
 */
export function scriptUsageOf(codes: readonly string[]): {
  readonly codemodeCalls: number;
  readonly scriptToolNames: readonly string[];
} {
  return {
    codemodeCalls: codes.length,
    scriptToolNames: codes.flatMap(scriptToolNamesOf),
  };
}

/** 一次采集的全部注入点：测试整盒替掉，不碰库、不联网。 */
export interface ModeCollectDeps {
  readonly questions: readonly EvalQuestion[];
  readonly repeats: number;
  readonly seed: number;
  readonly createdAt: string;
  readonly runTurn: (input: {
    readonly question: EvalQuestion;
    readonly mode: ChatCodemodeMode;
    readonly round: number;
  }) => Promise<ModeTurnSample>;
  readonly judge: (bundle: BlindBundle) => Promise<PairJudgement>;
  readonly excerptsOf: (citedIds: readonly string[]) => readonly CitationExcerpt[];
  readonly writeBundle: (name: string, text: string) => Promise<void>;
}

/** 一轮问答 → `runs` 里的一条 + 盲评材料的一侧。 */
async function recordModeTurn(
  deps: ModeCollectDeps,
  runs: ModeTurn[],
  question: EvalQuestion,
  mode: ChatCodemodeMode,
  round: number,
): Promise<BundleSide> {
  const sample = await deps.runTurn({ question, mode, round });
  const check = hardCheckOf(sample.answer, sample.evidenceUnitIds);
  runs.push({
    questionId: question.id,
    mode,
    round,
    answer: sample.answer,
    citedUnitIds: check.citedUnitIds,
    evidenceUnitIds: sample.evidenceUnitIds,
    hardCheckFailed: !check.ok,
    promptTokens: sample.promptTokens,
    completionTokens: sample.completionTokens,
    totalMs: sample.totalMs,
    codemodeCalls: sample.codemodeCalls,
    scriptToolNames: sample.scriptToolNames,
    ...(sample.error === undefined ? {} : { error: sample.error }),
  });

  return { answer: sample.answer, citations: deps.excerptsOf(check.citedUnitIds) };
}

/**
 * 逐题逐轮跑两个模式：甲侧跑完立刻跑乙侧，同一题的两侧相邻，机器负载差异小一些；
 * 然后马上盲评并写材料。评判失败不中断，记 `judgeFailed` 留给汇总。
 */
export async function collectModesOf(deps: ModeCollectDeps): Promise<ModeRuns> {
  // Stryker disable next-line ArrayDeclaration: 这个数组只按 `mode` 过滤后交出去，多塞的非对象元素一律被 filter 掉，等价
  const runs: ModeTurn[] = [];
  const pairs: ModePair[] = [];
  for (const question of deps.questions) {
    for (let round = 1; round <= deps.repeats; round += 1) {
      const order = modeOrderOf(deps.seed, question.id, round);
      const jia = await recordModeTurn(deps, runs, question, order.jia, round);
      const yi = await recordModeTurn(deps, runs, question, order.yi, round);
      const bundle: BlindBundle = {
        questionId: question.id,
        round,
        question: question.text,
        jia,
        yi,
      };
      await deps.writeBundle(
        `bundle-${question.id}-${String(round)}.json`,
        `${JSON.stringify(bundle, null, 2)}\n`,
      );
      const judged = await deps.judge(bundle);
      pairs.push({
        questionId: question.id,
        round,
        jiaMode: order.jia,
        yiMode: order.yi,
        judgeFailed: judged.verdict === null,
        verdict: judged.verdict,
        ...(judged.error === undefined ? {} : { judgeError: judged.error }),
        promptTokens: judged.promptTokens,
        completionTokens: judged.completionTokens,
      });
    }
  }

  const fileOf = (mode: ChatCodemodeMode): ModeRunsFile => ({
    createdAt: deps.createdAt,
    seed: deps.seed,
    repeats: deps.repeats,
    plan: MODE_PLAN,
    mode,
    runs: runs.filter((run) => run.mode === mode),
    pairs,
  });

  return { on: fileOf("on"), only: fileOf("only") };
}

/** 一个模式的汇总：三轴均值、硬闸失败、成本与脚本调用形态。 */
export interface ModeStats {
  readonly mode: ChatCodemodeMode;
  readonly turns: number;
  readonly judged: number;
  readonly judgeFailures: number;
  readonly factual: number;
  readonly coverage: number;
  readonly supported: number;
  readonly hardCheckFailures: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly durationMs: number;
  readonly codemodeCalls: number;
  readonly toolNames: readonly { readonly name: string; readonly count: number }[];
  readonly errors: number;
}

/** 对照结论：三轴差是否过阈值、成本与延迟差、推荐哪个做缺省。 */
export interface ModeComparison {
  readonly on: ModeStats;
  readonly only: ModeStats;
  readonly axisGap: number;
  readonly significant: boolean;
  readonly conclusion: string;
  readonly recommendation: string;
  readonly table: string;
}

/** 一侧的三轴分数：按解盲映射取模式对应的那一侧。 */
function scoresOf(verdict: JudgeVerdict, side: ModeSide): readonly number[] {
  const scores = side === "jia" ? verdict.jia : verdict.yi;

  return JUDGE_AXES.map((axis: JudgeAxis) => scores[axis]);
}

/** 工具名分布：按出现次数从多到少，同数按名字排，输出稳定。 */
function toolNameCountsOf(runs: readonly ModeTurn[]): readonly { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const run of runs) {
    for (const name of run.scriptToolNames) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }

  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name));
}

/** 一个模式的汇总：三轴只算有评委结论的轮次，成本与调用形态算全部轮次。 */
export function modeStatsOf(file: ModeRunsFile): ModeStats {
  const judged = file.pairs.flatMap((pair) =>
    pair.judgeFailed || pair.verdict === null ? [] : [{ pair, verdict: pair.verdict }],
  );
  const sides = judged.map(({ pair, verdict }) =>
    // Stryker disable next-line StringLiteral: `ModeSide` 只有「甲」「乙」两值，scoresOf 对非 jia 一律取乙侧，"" 与 "yi" 等价
    scoresOf(verdict, pair.jiaMode === file.mode ? "jia" : "yi"),
  );
  const axis = (index: number): number => meanOf(sides.map((side) => side[index] as number));

  return {
    mode: file.mode,
    turns: file.runs.length,
    judged: judged.length,
    judgeFailures: file.pairs.filter((pair) => pair.judgeFailed).length,
    factual: axis(0),
    coverage: axis(1),
    supported: axis(2),
    hardCheckFailures: file.runs.filter((run) => run.hardCheckFailed).length,
    promptTokens: meanOf(file.runs.map((run) => run.promptTokens)),
    completionTokens: meanOf(file.runs.map((run) => run.completionTokens)),
    durationMs: meanOf(file.runs.map((run) => run.totalMs)),
    codemodeCalls: meanOf(file.runs.map((run) => run.codemodeCalls)),
    toolNames: toolNameCountsOf(file.runs),
    errors: file.runs.filter((run) => run.error !== undefined).length,
  };
}

/** 两位小数：均值与差值的展示口径。 */
function num(value: number): string {
  return value.toFixed(2);
}

/** 百分比差：`(after - before) / before`，分母 0 时打 `-`。 */
export function percentDeltaOf(before: number, after: number): string {
  if (before === 0) {
    return "-";
  }

  const percent = ((after - before) / before) * 100;

  return `${percent >= 0 ? "+" : ""}${percent.toFixed(1)}%`;
}

/** 工具名分布的一格：`sag_search×12, web_search×3`；没有就 `-`。 */
function toolNamesCell(stats: ModeStats): string {
  if (stats.toolNames.length === 0) {
    return "-";
  }

  return stats.toolNames.map((entry) => `${entry.name}×${String(entry.count)}`).join(", ");
}

/** markdown 表：两个模式各一行。 */
function tableOfModes(on: ModeStats, only: ModeStats): string {
  const header =
    "| 模式 | 轮数 | 盲评 | factual | coverage | supported | 硬闸失败 | promptTokens | completionTokens | durationMs | codemode 调用/轮 | 脚本工具名分布 |";
  const divider = "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";

  const rows = [on, only].map((stats) =>
    [
      stats.mode,
      String(stats.turns),
      String(stats.judged),
      num(stats.factual),
      num(stats.coverage),
      num(stats.supported),
      String(stats.hardCheckFailures),
      num(stats.promptTokens),
      num(stats.completionTokens),
      num(stats.durationMs),
      num(stats.codemodeCalls),
      toolNamesCell(stats),
    ].join(" | "),
  );

  return [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n");
}

/** 三轴上 on 相对 only 的差：正数偏向 on。 */
interface AxisGap {
  readonly axis: JudgeAxis;
  readonly diff: number;
  readonly on: number;
  readonly only: number;
}

/** 三轴的差值，顺序与 `JUDGE_AXES` 一致。 */
function axisGapsOf(on: ModeStats, only: ModeStats): readonly AxisGap[] {
  return JUDGE_AXES.map((axis) => ({
    axis,
    diff: on[axis] - only[axis],
    on: on[axis],
    only: only[axis],
  }));
}

/**
 * 质量显著时选哪边：按差距最大的轴定向。最大差距出现在方向相反的多个轴上
 * （如 on (5,5,0) / only (0,5,5)）就算平手，保留生产现状 `only`。
 */
function decisiveOf(
  on: ModeStats,
  only: ModeStats,
): { readonly mode: ChatCodemodeMode; readonly reason: string } {
  const gaps = axisGapsOf(on, only);
  const maxGap = Math.max(...gaps.map((gap) => Math.abs(gap.diff)));
  const top = gaps.filter((gap) => Math.abs(gap.diff) === maxGap);
  const axes = top.map((gap) => gap.axis).join("/");
  const scores = top.map((gap) => `${gap.axis} ${num(gap.on)} vs ${num(gap.only)}`).join("、");
  const signs = new Set(top.map((gap) => Math.sign(gap.diff)));
  if (signs.size !== 1) {
    return {
      mode: "only",
      reason: `质量差过 0.5 阈值，但差距最大的 ${axes} 轴方向相反（${scores}），保留生产现状 only`,
    };
  }

  // Stryker disable next-line EqualityOperator, OptionalChaining: 能走到这里说明 top 非空且 |diff| ≥ 0.5，"≥ 0" 与 "> 0" 等价，top[0] 必存在
  const mode: ChatCodemodeMode = (top[0]?.diff ?? 0) > 0 ? "on" : "only";

  return {
    mode,
    reason: `质量差过 0.5 阈值，选差距最大的 ${axes} 轴更高的 ${mode}（${scores}）`,
  };
}

/**
 * 推荐做缺省的模式：质量差 ≥ 0.5 就按差距最大的轴定向；否则先看硬闸失败（它相当于这一轮
 * 不算分），再选更省 token 的，token 打平再选更快的。`reason` 写清依据，供报告与结论段引用。
 */
function recommendationOf(
  on: ModeStats,
  only: ModeStats,
  significant: boolean,
): { readonly mode: ChatCodemodeMode; readonly reason: string } {
  if (significant) {
    return decisiveOf(on, only);
  }

  if (on.hardCheckFailures !== only.hardCheckFailures) {
    // Stryker disable next-line EqualityOperator: 两侧相等已被上游 !== 排除，"<=" 与 "<" 等价（同行 ">=" 一并豁免）
    const mode: ChatCodemodeMode = on.hardCheckFailures < only.hardCheckFailures ? "on" : "only";

    return {
      mode,
      reason: `质量无显著差异，选硬闸失败更少的 ${mode}（${String(on.hardCheckFailures)} vs ${String(only.hardCheckFailures)}）`,
    };
  }

  const onCost = on.promptTokens + on.completionTokens;
  const onlyCost = only.promptTokens + only.completionTokens;
  if (onCost !== onlyCost) {
    // Stryker disable next-line EqualityOperator: 两侧相等已被上游 !== 排除，"<=" 与 "<" 等价（同行 ">=" 一并豁免）
    const mode: ChatCodemodeMode = onCost < onlyCost ? "on" : "only";

    return { mode, reason: `质量无显著差异，选成本更低的 ${mode}（prompt+completion tokens）` };
  }

  const mode: ChatCodemodeMode = on.durationMs <= only.durationMs ? "on" : "only";

  return { mode, reason: `质量与成本都接近，选延迟更低的 ${mode}` };
}

/** 解盲与汇总：三轴均值、硬闸失败、成本、调用形态、结论与推荐。 */
export function summarizeModes(runs: ModeRuns): ModeComparison {
  const on = modeStatsOf(runs.on);
  const only = modeStatsOf(runs.only);
  const axisGap = Math.max(
    Math.abs(on.factual - only.factual),
    Math.abs(on.coverage - only.coverage),
    Math.abs(on.supported - only.supported),
  );
  const significant = axisGap >= AXIS_GAP_THRESHOLD;
  const costGap =
    `promptTokens ${percentDeltaOf(on.promptTokens, only.promptTokens)}、` +
    `completionTokens ${percentDeltaOf(on.completionTokens, only.completionTokens)}、` +
    `durationMs ${percentDeltaOf(on.durationMs, only.durationMs)}（only 相对 on）`;
  const conclusion = significant
    ? `两模式质量差异显著：三轴均值最大差 ${num(axisGap)} ≥ ${String(AXIS_GAP_THRESHOLD)}。${costGap}。`
    : `两模式质量无显著差异：三轴均值最大差 ${num(axisGap)} < ${String(AXIS_GAP_THRESHOLD)}。${costGap}。`;
  const chosen = recommendationOf(on, only, significant);

  return {
    on,
    only,
    axisGap,
    significant,
    conclusion,
    recommendation: `建议缺省用 ${chosen.mode}：${chosen.reason}。`,
    table: tableOfModes(on, only),
  };
}

/**
 * 一个模式系统提示的字符数（码点）：两臂提示词本来就不同长，token 差里混着这份差异，
 * 报告里单列，免得把提示词变长当成模式的代价（spec 12-13T07-35 premortem 2）。
 */
function promptCharsOf(mode: ChatCodemodeMode): number {
  return [...modeSystemPromptOf(mode)].length;
}

/** 报告全文：表 + 结论 + 推荐 + 口径。 */
export function reportOfModes(runs: ModeRuns): string {
  const report = summarizeModes(runs);

  return [
    `# codemode.mode 对照（计划 ${MODE_PLAN}）`,
    "",
    `随机种子 ${String(runs.on.seed)}，每模式 ${String(runs.on.repeats)} 轮/题，创建于 ${runs.on.createdAt}。`,
    "",
    report.table,
    "",
    `结论：${report.conclusion}`,
    report.recommendation,
    "",
    `提示词长度（字符）：on ${String(promptCharsOf("on"))}、only ${String(promptCharsOf("only"))}。`,
    "两臂提示词本来就不同长，上面 token 与延迟的差里含这份提示词差异，不可直接归因于模式。",
    "",
    "口径：三轴由盲评给出（甲/乙 随机分配，材料不含模式名）；「无显著差异」= 三轴均值最大差 < 0.5；",
    "成本与延迟是每轮均值（含会话建立）；脚本工具名按 `tools.<name>` 在脚本里的出现次数统计。",
  ].join("\n");
}
