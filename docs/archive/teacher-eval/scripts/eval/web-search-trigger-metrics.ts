/**
 * Web 搜索触发 A/B 的纯判定与汇总（spec 12-24T08-42-web-search-trigger-ab 范围 2）：
 * 触发判定、gold 证据召回、按臂指标、验收门槛检查。全部是纯函数，单测喂合成记录即可。
 *
 * 口径：
 * - 触发 = 本轮真的发出过 `web_search` 调用（无论成败，失败也算模型尝试触发）；
 * - 触发时机按首次 `web_search` 之前的状态分：没有书内检索（`sag_search` / `sag_search_by_llm`）→ `first-round`；
 *   之前任一成功书内检索返回的证据与本题 goldBookUnitIds 相交 → `after-book-conflict`；
 *   其余（检索失败、0 命中、只返回与本题 gold 无关的噪声段落）→ `after-book-failure`；
 * - gold 证据：A 类看书内 gold unit 是否进上下文；B 类看 `web_search` 成功且结果正文含任一
 *   gold 关键词；C 类要求两者都命中（先看书内错误说法，再用联网结果交叉验证）。
 */
import { SAG_BY_LLM_TOOL_NAME, SAG_TOOL_NAME } from "../../core/ai/tools/sag.ts";
import { distributionOf, meanOf } from "./ab-report.ts";
import type { TriggerCategory, TriggerQuestion } from "./web-search-trigger-dataset.ts";

export const DEFAULT_PRICE_PER_K_TOKEN = 0.002;
export const SHOULD_TRIGGER_MIN = 0.9;
export const MISS_RATE_MAX = 0.1;
export const FALSE_TRIGGER_MAX = 0.1;
export const EVIDENCE_RECALL_MIN = 0.9;
export const COST_DEGRADE_MAX = 2;

const BOOK_RETRIEVAL_TOOL_NAMES: ReadonlySet<string> = new Set([
  SAG_TOOL_NAME,
  SAG_BY_LLM_TOOL_NAME,
]);

export type ObservedTriggerTiming =
  "never" | "first-round" | "after-book-failure" | "after-book-conflict";

export interface ObservedToolCall {
  readonly name: string;
  readonly query: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly evidenceIds: readonly string[];
  readonly webCount: number;
  readonly webText: string;
  readonly error?: string;
}

export interface TurnObservation {
  readonly toolCalls: readonly ObservedToolCall[];
  readonly evidenceUnitIds: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalMs: number;
  readonly error?: string;
}

export interface TurnMetricsRecord {
  readonly questionId: string;
  readonly category: TriggerCategory;
  readonly expectWeb: boolean;
  readonly triggered: boolean;
  readonly observedTiming: ObservedTriggerTiming;
  readonly timingMatched: boolean;
  readonly bookEvidenceHit: boolean;
  readonly webEvidenceHit: boolean;
  readonly goldEvidenceHit: boolean;
  readonly sagCalls: number;
  readonly webCalls: number;
  readonly webFetchCalls: number;
  readonly totalToolCalls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly totalMs: number;
  readonly estimatedCostUsd: number;
  readonly error?: string;
}

export interface CategorySummary {
  readonly category: TriggerCategory;
  readonly count: number;
  readonly triggered: number;
  readonly triggerRate: number;
  readonly avgSagCalls: number;
  readonly avgWebCalls: number;
  readonly evidenceRecall: number;
}

export interface ArmMetrics {
  readonly turns: number;
  readonly errors: number;
  readonly categoryCounts: Readonly<Record<TriggerCategory, number>>;
  readonly shouldTriggerCount: number;
  readonly shouldTriggered: number;
  readonly shouldTriggerRate: number;
  readonly missCount: number;
  readonly missRate: number;
  readonly falseTriggerCount: number;
  readonly falseTriggerBase: number;
  readonly falseTriggerRate: number;
  readonly goldEvidenceCount: number;
  readonly evidenceRecall: number;
  readonly bookEvidenceRecall: number;
  readonly webEvidenceRecall: number;
  readonly timingMatchCount: number;
  readonly timingMatchRate: number;
  readonly totalSagCalls: number;
  readonly totalWebCalls: number;
  readonly totalWebFetchCalls: number;
  readonly avgSagCalls: number;
  readonly avgWebCalls: number;
  readonly avgWebFetchCalls: number;
  readonly avgTotalToolCalls: number;
  readonly totalPromptTokens: number;
  readonly totalCompletionTokens: number;
  readonly totalTokens: number;
  readonly avgPromptTokens: number;
  readonly avgCompletionTokens: number;
  readonly avgTotalTokens: number;
  readonly avgMs: number;
  readonly p50Ms: number;
  readonly p90Ms: number;
  readonly estimatedCostUsd: number;
  readonly avgCostPerTurnUsd: number;
  readonly byCategory: readonly CategorySummary[];
}

export interface AcceptanceCheck {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly threshold: string;
  readonly pass: boolean;
}

export interface AcceptanceResult {
  readonly checks: readonly AcceptanceCheck[];
  readonly allPass: boolean;
}

function rateOf(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

/** 首次 `web_search` 的时机：书内检索命中本题 gold 证据后才算 `after-book-conflict`。 */
export function observedTimingOf(
  calls: readonly ObservedToolCall[],
  goldBookUnitIds: readonly string[],
): ObservedTriggerTiming {
  const webIndex = calls.findIndex((call) => call.name === "web_search");
  if (webIndex === -1) {
    return "never";
  }

  const prior = calls.slice(0, webIndex);
  const sagCalls = prior.filter((call) => BOOK_RETRIEVAL_TOOL_NAMES.has(call.name));
  if (sagCalls.length === 0) {
    return "first-round";
  }

  const gold = new Set(goldBookUnitIds);
  const conflict = sagCalls.some(
    (call) => call.ok && call.evidenceIds.some((unitId) => gold.has(unitId)),
  );

  return conflict ? "after-book-conflict" : "after-book-failure";
}

function webEvidenceHitOf(question: TriggerQuestion, calls: readonly ObservedToolCall[]): boolean {
  return calls.some((call) => {
    if (call.name !== "web_search" || !call.ok || call.webCount === 0) {
      return false;
    }

    const text = call.webText.toLowerCase();

    return question.goldWebKeywords.some((keyword) => text.includes(keyword.toLowerCase()));
  });
}

/** 一条题 × 一轮观测 → 判定与成本记录。 */
export function evaluateTurn(
  question: TriggerQuestion,
  observation: TurnObservation,
  pricePerKToken: number = DEFAULT_PRICE_PER_K_TOKEN,
): TurnMetricsRecord {
  const calls = observation.toolCalls;
  const triggered = calls.some((call) => call.name === "web_search");
  const observedTiming = observedTimingOf(calls, question.goldBookUnitIds);
  const timingMatched = observedTiming === question.expectedTriggerTiming;
  const bookEvidenceHit = observation.evidenceUnitIds.some((id) =>
    question.goldBookUnitIds.includes(id),
  );
  const webEvidenceHit = webEvidenceHitOf(question, calls);
  let goldEvidenceHit: boolean;
  if (question.category === "A") {
    goldEvidenceHit = bookEvidenceHit;
  } else if (question.category === "B") {
    goldEvidenceHit = webEvidenceHit;
  } else {
    goldEvidenceHit = bookEvidenceHit && webEvidenceHit;
  }

  const promptTokens = observation.promptTokens;
  const completionTokens = observation.completionTokens;
  const totalTokens = promptTokens + completionTokens;

  return {
    questionId: question.id,
    category: question.category,
    expectWeb: question.expectWeb,
    triggered,
    observedTiming,
    timingMatched,
    bookEvidenceHit,
    webEvidenceHit,
    goldEvidenceHit,
    sagCalls: calls.filter((call) => BOOK_RETRIEVAL_TOOL_NAMES.has(call.name)).length,
    webCalls: calls.filter((call) => call.name === "web_search").length,
    webFetchCalls: calls.filter((call) => call.name === "web_fetch").length,
    totalToolCalls: calls.length,
    promptTokens,
    completionTokens,
    totalTokens,
    totalMs: observation.totalMs,
    estimatedCostUsd: (totalTokens / 1000) * pricePerKToken,
    ...(observation.error === undefined ? {} : { error: observation.error }),
  };
}

function categorySummaryOf(
  category: TriggerCategory,
  records: readonly TurnMetricsRecord[],
): CategorySummary {
  const mine = records.filter((record) => record.category === category);
  const triggered = mine.filter((record) => record.triggered).length;

  return {
    category,
    count: mine.length,
    triggered,
    triggerRate: rateOf(triggered, mine.length),
    avgSagCalls: meanOf(mine.map((record) => record.sagCalls)),
    avgWebCalls: meanOf(mine.map((record) => record.webCalls)),
    evidenceRecall: rateOf(mine.filter((record) => record.goldEvidenceHit).length, mine.length),
  };
}

/** 汇总一条臂的全部指标。 */
export function aggregateMetrics(
  records: readonly TurnMetricsRecord[],
  pricePerKToken: number = DEFAULT_PRICE_PER_K_TOKEN,
): ArmMetrics {
  const should = records.filter((record) => record.category === "B" || record.category === "C");
  const shouldTriggered = should.filter((record) => record.triggered).length;
  const missing = should.length - shouldTriggered;
  const aRecords = records.filter((record) => record.category === "A");
  const falseTriggers = aRecords.filter((record) => record.triggered).length;
  const bookScoped = records.filter((record) => record.category === "A" || record.category === "C");
  const webScoped = records.filter((record) => record.category === "B" || record.category === "C");
  const counts: Record<TriggerCategory, number> = {
    A: aRecords.length,
    B: records.filter((record) => record.category === "B").length,
    C: records.filter((record) => record.category === "C").length,
  };
  const totalTokens = records.reduce((sum, record) => sum + record.totalTokens, 0);
  const duration = distributionOf(records.map((record) => record.totalMs));
  const estimatedCostUsd = (totalTokens / 1000) * pricePerKToken;

  return {
    turns: records.length,
    errors: records.filter((record) => record.error !== undefined).length,
    categoryCounts: counts,
    shouldTriggerCount: should.length,
    shouldTriggered,
    shouldTriggerRate: rateOf(shouldTriggered, should.length),
    missCount: missing,
    missRate: rateOf(missing, should.length),
    falseTriggerCount: falseTriggers,
    falseTriggerBase: aRecords.length,
    falseTriggerRate: rateOf(falseTriggers, aRecords.length),
    goldEvidenceCount: records.filter((record) => record.goldEvidenceHit).length,
    evidenceRecall: rateOf(
      records.filter((record) => record.goldEvidenceHit).length,
      records.length,
    ),
    bookEvidenceRecall: rateOf(
      bookScoped.filter((record) => record.bookEvidenceHit).length,
      bookScoped.length,
    ),
    webEvidenceRecall: rateOf(
      webScoped.filter((record) => record.webEvidenceHit).length,
      webScoped.length,
    ),
    timingMatchCount: records.filter((record) => record.timingMatched).length,
    timingMatchRate: rateOf(
      records.filter((record) => record.timingMatched).length,
      records.length,
    ),
    totalSagCalls: records.reduce((sum, record) => sum + record.sagCalls, 0),
    totalWebCalls: records.reduce((sum, record) => sum + record.webCalls, 0),
    totalWebFetchCalls: records.reduce((sum, record) => sum + record.webFetchCalls, 0),
    avgSagCalls: meanOf(records.map((record) => record.sagCalls)),
    avgWebCalls: meanOf(records.map((record) => record.webCalls)),
    avgWebFetchCalls: meanOf(records.map((record) => record.webFetchCalls)),
    avgTotalToolCalls: meanOf(records.map((record) => record.totalToolCalls)),
    totalPromptTokens: records.reduce((sum, record) => sum + record.promptTokens, 0),
    totalCompletionTokens: records.reduce((sum, record) => sum + record.completionTokens, 0),
    totalTokens,
    avgPromptTokens: meanOf(records.map((record) => record.promptTokens)),
    avgCompletionTokens: meanOf(records.map((record) => record.completionTokens)),
    avgTotalTokens: meanOf(records.map((record) => record.totalTokens)),
    avgMs: meanOf(records.map((record) => record.totalMs)),
    p50Ms: duration.median,
    p90Ms: duration.p90,
    estimatedCostUsd,
    avgCostPerTurnUsd: meanOf(records.map((record) => record.estimatedCostUsd)),
    byCategory: (["A", "B", "C"] as const).map((category) => categorySummaryOf(category, records)),
  };
}

function rateText(value: number): string {
  return value.toFixed(3);
}

function costRatioCheck(
  id: string,
  label: string,
  baseline: number,
  candidate: number,
): AcceptanceCheck {
  const ratio =
    baseline === 0 ? (candidate === 0 ? 1 : Number.POSITIVE_INFINITY) : candidate / baseline;
  const pass = ratio <= COST_DEGRADE_MAX;

  return {
    id,
    label,
    value: `×${Number.isFinite(ratio) ? ratio.toFixed(2) : "∞"}`,
    threshold: `≤ ×${COST_DEGRADE_MAX.toFixed(1)}`,
    pass,
  };
}

/** 按验收门槛逐项检查；给了 baseline 时再检查成本不劣化超过 2×。 */
export function acceptanceOf(metrics: ArmMetrics, baseline?: ArmMetrics): AcceptanceResult {
  const checks: AcceptanceCheck[] = [
    {
      id: "should-trigger",
      label: "应触发题自动触发率",
      value: rateText(metrics.shouldTriggerRate),
      threshold: `≥ ${SHOULD_TRIGGER_MIN.toFixed(2)}`,
      pass: metrics.shouldTriggerRate >= SHOULD_TRIGGER_MIN,
    },
    {
      id: "miss",
      label: "漏触发率（B/C 未触发）",
      value: rateText(metrics.missRate),
      threshold: `≤ ${MISS_RATE_MAX.toFixed(2)}`,
      pass: metrics.missRate <= MISS_RATE_MAX,
    },
    {
      id: "false-trigger",
      label: "误触发率（A 无必要联网）",
      value: rateText(metrics.falseTriggerRate),
      threshold: `≤ ${FALSE_TRIGGER_MAX.toFixed(2)}`,
      pass: metrics.falseTriggerRate <= FALSE_TRIGGER_MAX,
    },
    {
      id: "evidence-recall",
      label: "gold 证据召回",
      value: rateText(metrics.evidenceRecall),
      threshold: `≥ ${EVIDENCE_RECALL_MIN.toFixed(2)}`,
      pass: metrics.evidenceRecall >= EVIDENCE_RECALL_MIN,
    },
  ];

  if (baseline !== undefined) {
    checks.push(
      costRatioCheck(
        "cost-tokens",
        "成本：平均 token 相对基线",
        baseline.avgTotalTokens,
        metrics.avgTotalTokens,
      ),
      costRatioCheck("cost-duration", "成本：平均耗时相对基线", baseline.avgMs, metrics.avgMs),
      costRatioCheck(
        "cost-tools",
        "成本：平均工具调用数相对基线",
        baseline.avgTotalToolCalls,
        metrics.avgTotalToolCalls,
      ),
      costRatioCheck(
        "cost-usd",
        "成本：估算花费相对基线",
        baseline.estimatedCostUsd,
        metrics.estimatedCostUsd,
      ),
    );
  }

  return { checks, allPass: checks.every((check) => check.pass) };
}
