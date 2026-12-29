/**
 * `quality-ab` 的盲评与汇总：甲乙随机分配、评委 prompt、judge 输出校验、确定性硬闸、解盲统计。
 *
 * 只有纯函数与一次可注入的 `LlmClient` 调用：不开库、不联网。真跑在 `quality-ab.ts`，
 * 单测直接喂合成数据与假客户端。
 *
 * 口径（spec 12-10T17-13）：
 * - `hallucinated = citedUnitIds − evidenceUnitIds`，非空即该轮不合格（硬闸，不算分）；
 * - `uncitedSentences` 只报告，不设阈值；
 * - 三轴 1–5 分由评委给，判据写进 prompt；`winner` 是甲 / 乙 / 平；
 * - 「无显著差异」= 三轴均值最大差 < 0.5 **或** 胜率差 < 60 个百分点（不是 60% 相对值）。
 */
import { citedIdsOf, extractCitations } from "../../core/chat/citation.ts";
import { splitSentences } from "../../core/chat/sentence.ts";
import type { LlmClient, LlmMessage } from "../../core/llm/client.ts";
import { meanOf } from "./ab-report.ts";
import type { EvalPlan } from "./retrieval-plan-report.ts";

/** 对照的两个计划（与 `retrieval-plan-ab.ts` 同一批）。 */
export const PLANS: readonly EvalPlan[] = ["SAG-1", "shallow-2"];

/** 盲代号：评委只知道「甲」「乙」。 */
export type BlindSide = "jia" | "yi";

/** 一次盲评的两份答案各归谁。 */
export interface BlindOrder {
  readonly jia: EvalPlan;
  readonly yi: EvalPlan;
}

/** 引用正文截断长度：400 字，够看出这段在讲什么，又不把 prompt 撑爆。 */
export const CITED_EXCERPT_CHARS = 400;

/** 三轴的合法分数范围。 */
export const SCORE_MIN = 1;
export const SCORE_MAX = 5;

/** 无显著差异的第一条判据：三轴均值最大差小于它。 */
export const AXIS_GAP_THRESHOLD = 0.5;

/** 无显著差异的第二条判据：两计划胜率差（百分点）小于它。 */
export const WIN_RATE_GAP_THRESHOLD = 60;

/** 三轴的名字与顺序：落盘、均值、表格都按它。 */
export const JUDGE_AXES = ["factual", "coverage", "supported"] as const;

export type JudgeAxis = (typeof JUDGE_AXES)[number];

/** 一条引用段落：id 与截断到 400 字的正文。 */
export interface CitationExcerpt {
  readonly unitId: string;
  readonly text: string;
}

/** 盲评材料的一侧：答案全文 + 它引用到的段落。 */
export interface BundleSide {
  readonly answer: string;
  readonly citations: readonly CitationExcerpt[];
}

/** 一份盲评材料：不含计划名，只有「甲」「乙」。 */
export interface BlindBundle {
  readonly questionId: string;
  readonly round: number;
  readonly question: string;
  readonly jia: BundleSide;
  readonly yi: BundleSide;
}

/** 评委对一侧的评分。 */
export interface VerdictSide {
  readonly factual: number;
  readonly coverage: number;
  readonly supported: number;
  readonly note: string;
}

/** 评委的完整输出：两侧三轴 + 谁赢 + 理由。 */
export interface JudgeVerdict {
  readonly jia: VerdictSide;
  readonly yi: VerdictSide;
  readonly winner: BlindSide | "tie";
  readonly why: string;
}

/** 一次评判的结果：`verdict` 为 null 表示这一轮判废（非法 JSON / 缺轴 / 越界）。 */
export interface PairJudgement {
  readonly verdict: JudgeVerdict | null;
  readonly error?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** 一轮检索的摘要：第几次检索、轮数、证据数、耗时、降级与打分器。 */
export interface HopSummary {
  readonly search: number;
  readonly rounds: number;
  readonly evidence: number;
  readonly durationMs: number;
  readonly degraded: boolean;
  readonly scorer: string;
}

/** 一次（题 × 计划 × 轮）的落盘记录。 */
export interface TurnRun {
  readonly questionId: string;
  readonly plan: EvalPlan;
  readonly round: number;
  readonly answer: string;
  readonly citedUnitIds: readonly string[];
  readonly evidenceUnitIds: readonly string[];
  readonly sentences: number;
  readonly uncitedSentences: number;
  readonly hallucinated: readonly string[];
  readonly hardCheckFailed: boolean;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalMs: number;
  readonly hops: readonly HopSummary[];
  readonly error?: string;
}

/** 一次盲评的落盘记录：甲乙各映射到哪个计划、评委结论。`judgeFailed` = 这一轮判废（已继续下一轮）。 */
export interface PairRun {
  readonly questionId: string;
  readonly round: number;
  readonly jiaPlan: EvalPlan;
  readonly yiPlan: EvalPlan;
  readonly judgeFailed: boolean;
  readonly verdict: JudgeVerdict | null;
  readonly judgeError?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** `runs.json` 的完整形状：种子可复现，逐轮问答与逐轮盲评都在里面。 */
export interface RunsFile {
  readonly createdAt: string;
  readonly seed: number;
  readonly repeats: number;
  readonly runs: readonly TurnRun[];
  readonly pairs: readonly PairRun[];
}

/** 硬闸结果：`ok` 只看 `hallucinated`，`uncitedSentences` 只报告。 */
export interface HardCheck {
  readonly citedUnitIds: readonly string[];
  readonly hallucinated: readonly string[];
  readonly sentences: number;
  readonly uncitedSentences: number;
  readonly ok: boolean;
}

/** 一个计划的汇总：三轴均值、胜负平、硬闸失败轮数。 */
export interface PlanQuality {
  readonly plan: EvalPlan;
  readonly turns: number;
  readonly judged: number;
  readonly judgeFailures: number;
  readonly factual: number;
  readonly coverage: number;
  readonly supported: number;
  readonly win: number;
  readonly tie: number;
  readonly loss: number;
  readonly hardCheckFailures: number;
}

/** 解盲后的结论：表格 + 一段「结论是否站得住」。 */
export interface QualityReport {
  readonly plans: readonly PlanQuality[];
  readonly judgeFailures: number;
  readonly axisGap: number;
  readonly winRateGap: number;
  readonly significant: boolean;
  readonly conclusion: string;
  readonly table: string;
}

/** 文本截到 `max` 字；不截时原样返回。 */
export function truncate(text: string, max = CITED_EXCERPT_CHARS): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** FNV-1a：只是把「种子 + 题号 + 轮次」搅开，不追求密码学强度。 */
function hashOf(text: string): number {
  let hash = 2_166_136_261;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }

  return hash >>> 0;
}

/**
 * 甲乙顺序：同一 `(seed, 题号, 轮次)` 永远给出同一个顺序，种子落盘后可复现。
 *
 * 「按题随机」在这里就是「每题每轮独立掷一次」：种子不同、题号不同、轮次不同都会重新掷。
 */
export function blindOrderOf(seed: number, questionId: string, round: number): BlindOrder {
  const mixed = hashOf(`${String(seed)}:${questionId}:${String(round)}`);

  return mixed % 2 === 0 ? { jia: "SAG-1", yi: "shallow-2" } : { jia: "shallow-2", yi: "SAG-1" };
}

/** 从库里读出的正文 → 每条引用一段，正文截 400 字。找不到的段落给空串（硬闸会另外列出 id）。 */
export function citationExcerptsOf(
  citedIds: readonly string[],
  textOf: (unitId: string) => string | null,
): CitationExcerpt[] {
  return citedIds.map((unitId) => ({ unitId, text: truncate(textOf(unitId) ?? "") }));
}

/** 按解盲顺序把两侧答案编成盲评材料；材料里没有计划名。 */
export function bundleOf(input: {
  readonly questionId: string;
  readonly round: number;
  readonly question: string;
  readonly order: BlindOrder;
  readonly sides: Readonly<Record<EvalPlan, BundleSide>>;
}): BlindBundle {
  return {
    questionId: input.questionId,
    round: input.round,
    question: input.question,
    jia: input.sides[input.order.jia],
    yi: input.sides[input.order.yi],
  };
}

/** 评委的 system 提示：三轴判据与 1–5 分口径，明确「只输出 JSON」。 */
const JUDGE_SYSTEM = [
  "你是严格的答案评审。只输出一个 JSON 对象，不要 markdown 代码围栏，不要额外解释。",
  "你会看到同一个问题的两份答案，标为「答案甲」「答案乙」，你不知道它们出自哪个系统。",
  "请分别按三个轴各打 1–5 的整数分：",
  "- factual：答案里的断言能否被它引用的段落正文支持；引用撑不住的断言越多，分越低。",
  "- coverage：是否回答了问题的全部要点；只答一半最多 3 分。",
  "- supported：每条引用是否真的支撑它所在的那一句；按「对得上的引用 / 全部引用」的比例给分。",
  "5 = 完全站得住 / 要点齐全 / 引用全对得上；3 = 一半；1 = 基本没有。没有引用的答案 supported 记 1。",
  '输出 JSON：{"jia":{"factual":1,"coverage":1,"supported":1,"note":"…"},"yi":{"factual":1,"coverage":1,"supported":1,"note":"…"},"winner":"jia","why":"…"}',
  '其中 winner 只能是 "jia" / "yi" / "tie"；note 与 why 写简短中文理由。',
].join("\n");

/** 一侧引用的段落：没有引用时明说，别让评委以为漏了一段。 */
function citationBlockOf(side: BundleSide): string {
  if (side.citations.length === 0) {
    return "（无引用）";
  }

  return side.citations.map((entry) => `- ${entry.unitId}：${entry.text}`).join("\n");
}

/**
 * 评委 prompt：问题 + 两份答案 + 两边引用到的段落正文（已截 400 字）。
 *
 * 材料只写「甲」「乙」，不含计划名——泄漏了就谈不上盲评。
 */
export function promptMessagesOf(bundle: BlindBundle): LlmMessage[] {
  const user = [
    `问题：${bundle.question}`,
    "",
    "【答案甲】",
    bundle.jia.answer,
    "",
    "【答案甲引用的段落】",
    citationBlockOf(bundle.jia),
    "",
    "【答案乙】",
    bundle.yi.answer,
    "",
    "【答案乙引用的段落】",
    citationBlockOf(bundle.yi),
    "",
    "按 system 里的三轴给两份答案打分，只输出 JSON。",
  ].join("\n");

  return [
    { role: "system", content: JUDGE_SYSTEM },
    { role: "user", content: user },
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 一侧的三个轴：必须齐全且都是 1–5 的整数，缺一个或越界都判这一轮失败。 */
function verdictSideOf(value: unknown, side: BlindSide): VerdictSide {
  if (!isRecord(value)) {
    throw new Error(`${side} 不是对象`);
  }

  const scores = {} as Record<JudgeAxis, number>;
  for (const axis of JUDGE_AXES) {
    const score = value[axis];
    if (
      typeof score !== "number" ||
      !Number.isInteger(score) ||
      score < SCORE_MIN ||
      score > SCORE_MAX
    ) {
      throw new Error(`${side}.${axis} 缺失或不在 1–5：${JSON.stringify(score)}`);
    }

    scores[axis] = score;
  }

  const note = value["note"];

  return {
    factual: scores.factual,
    coverage: scores.coverage,
    supported: scores.supported,
    note: typeof note === "string" ? note : "",
  };
}

/**
 * 评委的 JSON → 结论。任何不合约定都抛：非法 JSON 由客户端先挡，这里挡缺轴 / 越界 / winner 认不出。
 *
 * `note` / `why` 缺失时按空串收下：它们只用于人读，不影响计分；三轴与 winner 少一样就没法解盲。
 */
export function parseVerdict(raw: unknown): JudgeVerdict {
  if (!isRecord(raw)) {
    throw new Error("评委输出不是 JSON 对象");
  }

  const winner = raw["winner"];
  if (winner !== "jia" && winner !== "yi" && winner !== "tie") {
    throw new Error(`winner 只能是 jia / yi / tie：${JSON.stringify(winner)}`);
  }

  const why = raw["why"];

  return {
    jia: verdictSideOf(raw["jia"], "jia"),
    yi: verdictSideOf(raw["yi"], "yi"),
    winner,
    why: typeof why === "string" ? why : "",
  };
}

/**
 * 盲评一轮：调用评委客户端（JSON 模式），把失败折成 `verdict: null`。
 *
 * 失败不抛：调用方要继续跑后面的轮次，只在这一轮记 `judgeFailed`。
 */
export async function judgePairOf(llm: LlmClient, bundle: BlindBundle): Promise<PairJudgement> {
  try {
    const result = await llm.complete({
      messages: promptMessagesOf(bundle),
      json: true,
      requestId: `quality-blind-${bundle.questionId}-${String(bundle.round)}`,
    });

    return {
      verdict: parseVerdict(result.json),
      promptTokens: result.usage.prompt_tokens,
      completionTokens: result.usage.completion_tokens,
    };
  } catch (cause) {
    return {
      verdict: null,
      error: cause instanceof Error ? cause.message : String(cause),
      promptTokens: 0,
      completionTokens: 0,
    };
  }
}

/**
 * 单元 id 形状：`u-<数字>`，或 01 开头的类 ULID（`01` + 20 位以上大写字母数字）。
 *
 * `u-` 后面必须紧跟数字：正文里的 `[u-boot]`、`[u-shaped]` 是普通方括号词，不是 id。
 * 真实 id 由 `nextId()` 生成（26 位大写 Crockford Base32，01 开头）；`u-<数字>` 只出现在
 * 极简夹具里，收紧到数字即可，不会误伤线上 id。
 *
 * `citedIdsOf` 只数方括号里写了什么，markdown 链接文字（`[链接](url)`）、页码（`[1]`）、
 * 其它括注都会进来。硬闸只关心 id 形状的内容，先过滤再与证据集相减，否则会出假红。
 */
const UNIT_ID_SHAPE = /^(?:u-\d+|01[A-Z0-9]{20,})/u;

/** 正文里写出的、形状像 unit id 的引用（硬闸用；`citedIdsOf` 留给聊天主链路）。 */
function shapedIdsOf(text: string): string[] {
  return citedIdsOf(text).filter((id) => UNIT_ID_SHAPE.test(id));
}

/**
 * 硬闸：引用只能来自本次检索的证据（`evidenceUnitIds`）。
 *
 * 先按 unit id 形状过滤再比对：markdown 链接、页码不是编造 id。编造的 id 列进
 * `hallucinated` 并判不合格；`uncitedSentences` 数的是「抽掉引用标记后还有内容、
 * 但一个引用标记都没写」的句子，只报告，不参与判定。
 */
export function hardCheckOf(answer: string, evidenceUnitIds: readonly string[]): HardCheck {
  const known = new Set(evidenceUnitIds);
  const cited = shapedIdsOf(answer);
  const hallucinated = cited.filter((unitId) => !known.has(unitId));
  let sentences = 0;
  let uncitedSentences = 0;
  for (const raw of splitSentences(answer)) {
    const extracted = extractCitations(raw, known);
    // 只剩一串引用标记的「句子」不算一句：与落库口径一致
    if (extracted.text === "") {
      continue;
    }

    sentences += 1;
    if (shapedIdsOf(raw).length === 0) {
      uncitedSentences += 1;
    }
  }

  return {
    citedUnitIds: cited,
    hallucinated,
    sentences,
    uncitedSentences,
    ok: hallucinated.length === 0,
  };
}

/** 一边的三轴分数：按解盲映射取出这个计划对应的那一侧。 */
function scoresOf(verdict: JudgeVerdict, side: BlindSide): VerdictSide {
  return side === "jia" ? verdict.jia : verdict.yi;
}

/** 这一轮评委判谁赢：返回赢的那个计划，平局返回 null。 */
function winnerPlanOf(pair: PairRun, verdict: JudgeVerdict): EvalPlan | null {
  if (verdict.winner === "tie") {
    return null;
  }

  return verdict.winner === "jia" ? pair.jiaPlan : pair.yiPlan;
}

/** 一个计划的汇总：只把有评委结论的轮次算进均值与胜负。 */
function planQualityOf(plan: EvalPlan, file: RunsFile): PlanQuality {
  const turns = file.runs.filter((run) => run.plan === plan);
  const pairs = file.pairs.filter((pair) => pair.jiaPlan === plan || pair.yiPlan === plan);
  const judged = pairs.flatMap((pair) =>
    pair.judgeFailed || pair.verdict === null ? [] : [{ pair, verdict: pair.verdict }],
  );
  const sides = judged.map(({ pair, verdict }) =>
    scoresOf(verdict, pair.jiaPlan === plan ? "jia" : "yi"),
  );
  const axis = (name: JudgeAxis): number => meanOf(sides.map((side) => side[name]));
  const wins = judged.filter(({ pair, verdict }) => winnerPlanOf(pair, verdict) === plan).length;
  const ties = judged.filter(({ verdict }) => verdict.winner === "tie").length;

  return {
    plan,
    turns: turns.length,
    judged: judged.length,
    judgeFailures: pairs.filter((pair) => pair.judgeFailed).length,
    factual: axis("factual"),
    coverage: axis("coverage"),
    supported: axis("supported"),
    win: wins,
    tie: ties,
    loss: judged.length - wins - ties,
    hardCheckFailures: turns.filter((run) => run.hardCheckFailed).length,
  };
}

/** 两位小数：均值、差值的展示口径。 */
function num(value: number): string {
  return value.toFixed(2);
}

/** markdown 表：两个计划各一行。 */
function tableOfQuality(plans: readonly PlanQuality[]): string {
  const header =
    "| 计划 | 轮数 | judgeFailed | factual | coverage | supported | 胜 | 平 | 负 | 硬闸失败 |";
  const divider = "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";
  const rows = plans.map((plan) =>
    [
      plan.plan,
      String(plan.turns),
      String(plan.judgeFailures),
      num(plan.factual),
      num(plan.coverage),
      num(plan.supported),
      String(plan.win),
      String(plan.tie),
      String(plan.loss),
      String(plan.hardCheckFailures),
    ].join(" | "),
  );

  return [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n");
}

/** 胜率：赢的轮次 / 有评委结论的轮次；没有结论时记 0。 */
function winRateOf(plan: PlanQuality): number {
  return plan.judged === 0 ? 0 : plan.win / plan.judged;
}

/** 结论段：两条阈值都过了才算「显著」。 */
function conclusionOf(
  left: PlanQuality,
  right: PlanQuality,
): {
  readonly axisGap: number;
  readonly winRateGap: number;
  readonly significant: boolean;
  readonly text: string;
} {
  const axisGap = Math.max(
    Math.abs(left.factual - right.factual),
    Math.abs(left.coverage - right.coverage),
    Math.abs(left.supported - right.supported),
  );
  const winRateGap = Math.round(Math.abs(winRateOf(left) - winRateOf(right)) * 100 * 100) / 100;
  const axesClose = axisGap < AXIS_GAP_THRESHOLD;
  const winRateClose = winRateGap < WIN_RATE_GAP_THRESHOLD;
  const significant = !axesClose && !winRateClose;
  const reasons: string[] = [];
  if (axesClose) {
    reasons.push(`三轴均值最大差 ${num(axisGap)} < ${String(AXIS_GAP_THRESHOLD)}`);
  }

  if (winRateClose) {
    reasons.push(`胜率差 ${num(winRateGap)} 个百分点 < ${String(WIN_RATE_GAP_THRESHOLD)}`);
  }

  if (left.judged === 0) {
    return {
      axisGap,
      winRateGap,
      significant: false,
      // 两侧的 `judgeFailures` 是同一个数（每个计划都看全部 pair），只说一次
      text: `无显著差异：没有可用的盲评结论（${String(left.judgeFailures)} 轮判废）。`,
    };
  }

  const text = significant
    ? `两计划差异显著：三轴均值最大差 ${num(axisGap)} 不小于 ${String(AXIS_GAP_THRESHOLD)}，胜率差 ${num(winRateGap)} 个百分点不小于 ${String(WIN_RATE_GAP_THRESHOLD)}。`
    : `无显著差异：${reasons.join("；")}。`;

  return { axisGap, winRateGap, significant, text };
}

/** 解盲与汇总：甲/乙映射回计划，出三轴均值、胜负平、硬闸失败轮数与结论。 */
export function summarizeOf(file: RunsFile): QualityReport {
  const sag1 = planQualityOf("SAG-1", file);
  const shallow = planQualityOf("shallow-2", file);
  const plans = [sag1, shallow];
  const conclusion = conclusionOf(sag1, shallow);

  return {
    plans,
    judgeFailures: file.pairs.filter((pair) => pair.judgeFailed).length,
    axisGap: conclusion.axisGap,
    winRateGap: conclusion.winRateGap,
    significant: conclusion.significant,
    conclusion: conclusion.text,
    table: tableOfQuality(plans),
  };
}

/** 控制台报告：markdown 表 + 空行 + 结论。 */
export function reportOf(file: RunsFile): string {
  const report = summarizeOf(file);

  return [report.table, "", report.conclusion].join("\n");
}
