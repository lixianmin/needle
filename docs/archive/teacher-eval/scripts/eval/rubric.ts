/**
 * 确定性 rubric（spec 12-10T16-52 / `docs/design/benchmark.md` §3.1）：
 * 纯函数、无网络、不读配置；引用与句子口径复用 `core/chat/citation.ts` 与 `core/chat/sentence.ts`。
 *
 * 五项：hard-gate（无 error、引用全在 evidence、格式合法）、citation-density、
 * expects-coverage、evidence-utilization、cost；标了 `goldUnitIds` 的题再追加 retrieval-recall@8。
 * 退化输入不抛错，记失败并带原因。
 */
import { citedIdsOf, extractCitations } from "../../core/chat/citation.ts";
import { splitSentences } from "../../core/chat/sentence.ts";
import { normalizeText } from "../../core/text/normalize.ts";

/** 单题默认成本预算（prompt + completion token）：沿用 12-10T16-52-eval-rubric。 */
export const DEFAULT_COST_BUDGET = 12000;

/** 引用句数 / 总句数下限（设计 §3.1）。 */
export const CITATION_DENSITY_THRESHOLD = 0.3;

/** expects 覆盖下限（设计 §3.1）。 */
export const EXPECTS_COVERAGE_THRESHOLD = 0.6;

/** 被引 evidence / evidence 总数下限（设计 §3.1）。 */
export const EVIDENCE_UTILIZATION_THRESHOLD = 0.25;

/** v1 起有 gold 时的 recall@8 下限（设计 §3.1）。 */
export const RECALL_AT_8_THRESHOLD = 0.6;

/** recall@8 的 top-k 口径（与 `ab-report.ts` 的 `OVERLAP_K` 一致）。 */
const RECALL_TOP_K = 8;

/** 引用 id 形状：与 `quality-blind.ts` 的 `UNIT_ID_SHAPE` 同口径，先过滤再统计。 */
const UNIT_ID_SHAPE = /^(?:u-\d+|01[A-Z0-9]{20,})/u;

export const RUBRIC_ITEM_NAMES = [
  "hard-gate",
  "citation-density",
  "expects-coverage",
  "evidence-utilization",
  "cost",
] as const;

export type RubricItemName = (typeof RUBRIC_ITEM_NAMES)[number] | "retrieval-recall@8";

export interface RubricItem {
  readonly name: RubricItemName;
  readonly pass: boolean;
  readonly applicable: boolean;
  readonly value: number | null;
  readonly threshold: number;
  readonly reason?: string;
}

export interface ExpectsHit {
  readonly hit: number;
  readonly total: number;
  readonly rate: number | null;
}

export interface RubricMetrics {
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalMs?: number;
}

export interface RubricInput {
  readonly answer: string;
  readonly expects?: readonly string[];
  readonly evidence?: readonly string[] | ReadonlySet<string>;
  readonly evidenceUnitIds?: readonly string[];
  readonly cited?: readonly string[];
  readonly sentences?: number;
  readonly metrics?: RubricMetrics;
  /** 兼容直接传 token 的调用方；`metrics` 里同名字段优先。 */
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly costBudget?: number;
  readonly error?: string | null;
  readonly formatValid?: boolean;
  readonly goldUnitIds?: readonly string[];
  readonly mustCite?: boolean;
  readonly answerable?: boolean;
}

export interface RubricResult {
  readonly items: readonly RubricItem[];
  readonly passed: number;
  readonly applicable: number;
  readonly score: number;
  readonly pass: boolean;
  readonly hallucinated: readonly string[];
  readonly expectsHitRate: ExpectsHit;
}

/** 归一化：NFKC（全半角 / 连字）→ 空白 / 汉字间距 → 小写。 */
export function normalize(text: string): string {
  return normalizeText(text.normalize("NFKC")).toLowerCase();
}

/**
 * 机械命中率：`expects` 每项是一个同义组（`|` 分隔），任一别名归一化后是答案子串即算命中。
 * 空 `expects` 的 rate 记 null（分母为 0，不当成 0 或 1）。
 */
export function expectsHitRate(answer: string, expects: readonly string[]): ExpectsHit {
  const total = expects.length;
  if (total === 0) {
    return { hit: 0, total: 0, rate: null };
  }

  const haystack = normalize(answer);
  let hit = 0;
  for (const group of expects) {
    const aliases = group
      .split("|")
      .map((part) => normalize(part))
      .filter((part) => part !== "");
    if (aliases.some((alias) => haystack.includes(alias))) {
      hit += 1;
    }
  }

  return { hit, total, rate: hit / total };
}

/** 引用 id 形状过滤：Markdown 链接文字、页码、`[u-boot]` 这类方括号不算引用。 */
function isUnitIdShaped(id: string): boolean {
  return UNIT_ID_SHAPE.test(id);
}

/** 正文里写出的 unit id（按出现顺序去重）：先复用 `core/chat/citation.ts` 解析，再按形状过滤。 */
export function citedIds(answer: string): string[] {
  return citedIdsOf(answer).filter(isUnitIdShaped);
}

function evidenceSetOf(input: RubricInput): ReadonlySet<string> {
  // Stryker disable next-line BlockStatement: Set 分支返回原 Set 与落到 new Set(input.evidence) 构造内容相同的副本，本函数只读成员判断，行为等价
  if (input.evidence instanceof Set) {
    return input.evidence;
  }

  if (input.evidence !== undefined) {
    return new Set(input.evidence);
  }

  return new Set(input.evidenceUnitIds ?? []);
}

/** 与落库同口径的句子统计：抽掉已知引用标记后为空的句子不算；引用句按句计而非按 id 计。 */
function sentenceStatsOf(
  answer: string,
  known: ReadonlySet<string>,
): { readonly sentences: number; readonly citedSentences: number } {
  let sentences = 0;
  let citedSentences = 0;
  for (const raw of splitSentences(answer)) {
    if (extractCitations(raw, known).text === "") {
      continue;
    }

    sentences += 1;
    if (citedIds(raw).length > 0) {
      citedSentences += 1;
    }
  }

  return { sentences, citedSentences };
}

function itemOf(
  name: RubricItemName,
  pass: boolean,
  value: number | null,
  threshold: number,
  reason?: string,
  applicable = true,
): RubricItem {
  return {
    name,
    pass,
    applicable,
    value,
    threshold,
    ...(reason === undefined ? {} : { reason }),
  };
}

function hardGateItemOf(input: {
  readonly answer: string;
  readonly error: string | null;
  readonly formatValid: boolean;
  readonly hallucinated: readonly string[];
}): RubricItem {
  const reasons: string[] = [];
  if (input.answer.trim() === "") {
    reasons.push("答案为空");
  }

  if (input.error !== null && input.error.trim() !== "") {
    reasons.push(`error: ${input.error}`);
  }

  if (!input.formatValid) {
    reasons.push("格式不合法");
  }

  if (input.hallucinated.length > 0) {
    reasons.push(`invalidCitations: ${input.hallucinated.join(", ")}`);
  }

  const reason = reasons.length > 0 ? reasons.join("; ") : undefined;
  return itemOf("hard-gate", reasons.length === 0, input.hallucinated.length, 0, reason);
}

function densityItemOf(input: {
  readonly emptyAnswer: boolean;
  readonly sentences: number;
  readonly citedSentences: number;
}): RubricItem {
  const density = input.sentences > 0 ? input.citedSentences / input.sentences : 0;
  const pass =
    !input.emptyAnswer &&
    input.sentences > 0 &&
    input.citedSentences > 0 &&
    density >= CITATION_DENSITY_THRESHOLD;
  const reason = input.emptyAnswer
    ? "答案为空"
    : input.sentences === 0
      ? "无句子可计"
      : input.citedSentences === 0
        ? "无引用"
        : pass
          ? undefined
          : "引用密度不足";
  return itemOf("citation-density", pass, density, CITATION_DENSITY_THRESHOLD, reason);
}

function expectsItemOf(input: {
  readonly emptyAnswer: boolean;
  readonly hit: ExpectsHit;
}): RubricItem {
  const pass = input.hit.rate !== null && input.hit.rate >= EXPECTS_COVERAGE_THRESHOLD;
  const reason = input.emptyAnswer
    ? "答案为空"
    : input.hit.total === 0
      ? "expects 为空（退化输入）"
      : pass
        ? undefined
        : `命中率 ${String(input.hit.hit)}/${String(input.hit.total)} 低于 0.6`;
  return itemOf("expects-coverage", pass, input.hit.rate, EXPECTS_COVERAGE_THRESHOLD, reason);
}

function utilizationItemOf(input: {
  readonly emptyAnswer: boolean;
  readonly evidenceSize: number;
  readonly citedCount: number;
  readonly citedFromEvidenceCount: number;
}): RubricItem {
  const utilization =
    input.evidenceSize > 0 ? input.citedFromEvidenceCount / input.evidenceSize : 0;
  const pass =
    !input.emptyAnswer && input.evidenceSize > 0 && utilization >= EVIDENCE_UTILIZATION_THRESHOLD;
  const reason = input.emptyAnswer
    ? "答案为空"
    : input.evidenceSize === 0
      ? "无 evidence"
      : input.citedCount === 0
        ? "无引用"
        : input.citedFromEvidenceCount === 0
          ? "引用不在 evidence 内"
          : pass
            ? undefined
            : "证据利用率不足";
  return itemOf("evidence-utilization", pass, utilization, EVIDENCE_UTILIZATION_THRESHOLD, reason);
}

function costItemOf(input: {
  readonly emptyAnswer: boolean;
  readonly tokens: number;
  readonly budget: number;
}): RubricItem {
  const pass = !input.emptyAnswer && input.tokens <= input.budget;
  const reason = input.emptyAnswer
    ? "答案为空"
    : pass
      ? undefined
      : `成本 ${String(input.tokens)} 超过预算 ${String(input.budget)}`;
  return itemOf("cost", pass, input.tokens, input.budget, reason);
}

function recallItemOf(input: {
  readonly goldUnitIds: readonly string[];
  readonly evidenceIds: readonly string[];
}): RubricItem {
  const top = new Set(input.evidenceIds.slice(0, RECALL_TOP_K));
  const recalled = input.goldUnitIds.filter((id) => top.has(id)).length;
  const recall = recalled / input.goldUnitIds.length;
  const pass = recall >= RECALL_AT_8_THRESHOLD;
  return itemOf(
    "retrieval-recall@8",
    pass,
    recall,
    RECALL_AT_8_THRESHOLD,
    pass ? undefined : `recall@8=${recall.toFixed(3)} 低于 0.6`,
  );
}

/** 算出五项 rubric 与总分；硬闸失败或任一适用项失败都记整轮不通过。 */
export function rubricOf(input: RubricInput): RubricResult {
  const answer = input.answer ?? "";
  const emptyAnswer = answer.trim() === "";
  const mustCite = input.mustCite ?? input.answerable !== false;
  const evidence = evidenceSetOf(input);
  const cited =
    input.cited === undefined ? citedIds(answer) : [...new Set(input.cited)].filter(isUnitIdShaped);
  const known = new Set<string>([...evidence, ...cited]);
  const stats = sentenceStatsOf(answer, known);
  const sentences = input.sentences ?? stats.sentences;
  const hallucinated = cited.filter((id) => !evidence.has(id));
  const citedFromEvidenceCount = cited.filter((id) => evidence.has(id)).length;
  const error = input.error ?? null;
  const formatValid = input.formatValid !== false;
  const hit = expectsHitRate(answer, input.expects ?? []);
  const promptTokens = input.metrics?.promptTokens ?? input.promptTokens ?? 0;
  const completionTokens = input.metrics?.completionTokens ?? input.completionTokens ?? 0;
  const tokens = promptTokens + completionTokens;
  const costBudget = input.costBudget ?? DEFAULT_COST_BUDGET;

  const hardGate = hardGateItemOf({ answer, error, formatValid, hallucinated });
  const densityItem = mustCite
    ? densityItemOf({ emptyAnswer, sentences, citedSentences: stats.citedSentences })
    : itemOf(
        "citation-density",
        true,
        null,
        CITATION_DENSITY_THRESHOLD,
        "不适用：mustCite=false",
        false,
      );
  const utilizationItem = mustCite
    ? utilizationItemOf({
        emptyAnswer,
        evidenceSize: evidence.size,
        citedCount: cited.length,
        citedFromEvidenceCount,
      })
    : itemOf(
        "evidence-utilization",
        true,
        null,
        EVIDENCE_UTILIZATION_THRESHOLD,
        "不适用：mustCite=false",
        false,
      );
  const items: RubricItem[] = [
    hardGate,
    densityItem,
    expectsItemOf({ emptyAnswer, hit }),
    utilizationItem,
    costItemOf({ emptyAnswer, tokens, budget: costBudget }),
  ];

  const goldUnitIds = input.goldUnitIds ?? [];
  if (goldUnitIds.length > 0) {
    const evidenceIds =
      input.evidenceUnitIds ?? (Array.isArray(input.evidence) ? input.evidence : [...evidence]);
    items.push(recallItemOf({ goldUnitIds, evidenceIds }));
  }

  const passed = items.filter((item) => item.applicable && item.pass).length;
  const applicable = items.filter((item) => item.applicable).length;
  const score = applicable === 0 ? 0 : passed / applicable;
  const pass = hardGate.pass && items.every((item) => !item.applicable || item.pass);

  return {
    items,
    passed,
    applicable,
    score,
    pass,
    hallucinated,
    expectsHitRate: hit,
  };
}
