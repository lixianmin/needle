/**
 * 公开集补充指标（纯函数）：
 * 答案 EM / token-F1、页级证据召回与精准、答案引用命中 gold 证据的比例。
 *
 * 复用 benchmark-ab 的 turns.jsonl 与公开题集 JSONL 的 goldAnswers / goldPages 字段；
 * 不改变 rubric 与现有报告口径。
 */
import { evidenceRecallAtKOf } from "../retrieval/recall.ts";
import { normalize } from "../rubric.ts";

export { evidenceRecallAtKOf };

export interface PublicTurnLike {
  readonly arm: string;
  readonly questionId: string;
  readonly answer: string;
  readonly evidenceUnitIds: readonly string[];
  readonly citedIds: readonly string[];
}

export interface PublicQuestionMeta {
  readonly id: string;
  readonly goldAnswers: readonly string[];
  readonly goldPages?: readonly number[];
  readonly goldUnitIds: readonly string[];
}

export interface AnswerScore {
  readonly em: number;
  readonly f1: number;
  /** 严格 EM/F1 对长篇解释型回答过严；contains 判 gold 文本是否出现在归一化回答里。 */
  readonly contains: number;
}

export interface PageScore {
  readonly recall: number | null;
  readonly precision: number | null;
}

export interface PublicArmScore {
  readonly arm: string;
  readonly turns: number;
  readonly em: number;
  readonly f1: number;
  readonly contains: number;
  readonly pageRecall: number | null;
  readonly pagePrecision: number | null;
  readonly goldCited: number | null;
}

export const PUBLIC_TOP_K = 8;

export interface EvidenceText {
  readonly title: string;
  readonly text: string;
}

export interface GoldSentence {
  readonly title: string;
  readonly text: string;
}

export interface HotpotSentenceGold extends GoldSentence {
  readonly sentId: number;
}

export interface HotpotRecallTurn {
  readonly arm: string;
  readonly questionId: string;
  readonly evidenceUnitIds: readonly string[];
}

export interface HotpotQuestionRecallMeta {
  readonly id: string;
  readonly goldUnitIds: readonly string[];
  readonly goldSentences: readonly HotpotSentenceGold[];
}

export interface HotpotMissingUnit {
  readonly unitId: string;
  readonly title: string;
}

export interface HotpotRecallMiss {
  readonly questionId: string;
  readonly missingUnits: readonly HotpotMissingUnit[];
  readonly missingSentences: readonly HotpotSentenceGold[];
}

export interface HotpotRecallArmScore {
  readonly arm: string;
  readonly turns: number;
  readonly paragraphRecallAt8: number;
  readonly sentenceRecallAt8: number;
  readonly misses: readonly HotpotRecallMiss[];
}

/** 句级匹配归一化：NFKC、小写、非字母数字压成单空格并 trim。 */
export function normalizeSentenceText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function normalizedEvidenceOf(evidence: readonly EvidenceText[]): EvidenceText[] {
  return evidence.map((item) => ({
    title: normalizeSentenceText(item.title),
    text: normalizeSentenceText(item.text),
  }));
}

function sentenceHitOf(fact: GoldSentence, evidence: readonly EvidenceText[]): boolean {
  const title = normalizeSentenceText(fact.title);
  const sentence = normalizeSentenceText(fact.text);
  return (
    sentence !== "" && evidence.some((item) => item.title === title && item.text.includes(sentence))
  );
}

/** 句级 Recall@k：top-k 中对应该标题的段落文本包含 gold 句即命中；无 gold 记满分 1。 */
export function sentenceRecallAtKOf(
  evidence: readonly EvidenceText[],
  gold: readonly GoldSentence[],
  k: number = PUBLIC_TOP_K,
): number {
  if (gold.length === 0) {
    return 1;
  }

  const top = normalizedEvidenceOf(evidence.slice(0, k));
  let hits = 0;
  for (const fact of gold) {
    if (sentenceHitOf(fact, top)) {
      hits += 1;
    }
  }

  return hits / gold.length;
}

/** HotpotQA 段级与句级 Recall@8 按臂宏平均，并列出漏召回题明细。 */
export function hotpotRecallScoresOf(
  turns: readonly HotpotRecallTurn[],
  questions: ReadonlyMap<string, HotpotQuestionRecallMeta>,
  evidenceByUnitId: ReadonlyMap<string, EvidenceText>,
): HotpotRecallArmScore[] {
  const arms = [...new Set(turns.map((turn) => turn.arm))];
  return arms.map((arm) => {
    const mine = turns.filter((turn) => turn.arm === arm);
    const paragraphScores: number[] = [];
    const sentenceScores: number[] = [];
    const misses: HotpotRecallMiss[] = [];
    for (const turn of mine) {
      const meta = questions.get(turn.questionId);
      if (meta === undefined) {
        continue;
      }

      paragraphScores.push(evidenceRecallAtKOf(turn.evidenceUnitIds, meta.goldUnitIds));
      const topIds = turn.evidenceUnitIds.slice(0, PUBLIC_TOP_K);
      const topSet = new Set(topIds);
      const evidence = topIds.flatMap((id) => {
        const item = evidenceByUnitId.get(id);
        return item === undefined ? [] : [item];
      });
      sentenceScores.push(sentenceRecallAtKOf(evidence, meta.goldSentences));
      const missingUnits = [...new Set(meta.goldUnitIds)]
        .filter((id) => !topSet.has(id))
        .map((unitId) => ({ unitId, title: evidenceByUnitId.get(unitId)?.title ?? "" }));
      const normalizedTop = normalizedEvidenceOf(evidence);
      const missingSentences = meta.goldSentences.filter(
        (fact) => !sentenceHitOf(fact, normalizedTop),
      );
      if (missingUnits.length > 0 || missingSentences.length > 0) {
        misses.push({ questionId: turn.questionId, missingUnits, missingSentences });
      }
    }

    return {
      arm,
      turns: mine.length,
      paragraphRecallAt8: meanOrNull(paragraphScores) ?? 0,
      sentenceRecallAt8: meanOrNull(sentenceScores) ?? 0,
      misses,
    };
  });
}

/** SQuAD 风格归一化：NFKC、小写、去标点与冠词、压空白。 */
export function normalizeAnswer(text: string): string {
  return normalize(text)
    .replaceAll(/[^a-z0-9\u4e00-\u9fff\s]/gu, " ")
    .replaceAll(/\b(a|an|the)\b/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

export function tokensOf(text: string): string[] {
  const normalized = normalizeAnswer(text);
  if (normalized === "") {
    return [];
  }

  // 含汉字时按「单字 + 英文/数字词」切：中文没有空格，按空格切会把整句当一个 token。
  // Stryker disable next-line ConditionalExpression: 非汉字串走同一正则分支会按 [a-z0-9]+ 切出与 split(" ") 相同的 token，恒真分支等价
  if (/[\u4e00-\u9fff]/u.test(normalized)) {
    const tokens: string[] = [];
    for (const match of normalized.matchAll(/[\u4e00-\u9fff]|[a-z0-9]+/gu)) {
      tokens.push(match[0]);
    }

    return tokens;
  }

  return normalized.split(" ");
}

function countsOf(tokens: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }

  return counts;
}

/** 单 gold 的 token-F1；多 gold 列表答案按「覆盖全部条目」判 EM，F1 对 join 文本算。 */
export function answerScoreOf(prediction: string, goldAnswers: readonly string[]): AnswerScore {
  if (goldAnswers.length === 0) {
    return { em: 0, f1: 0, contains: 0 };
  }

  const predNorm = normalizeAnswer(prediction);
  if (goldAnswers.length > 1) {
    const items = goldAnswers.map((item) => normalizeAnswer(item)).filter((item) => item !== "");
    const joined = items.join(" ");
    const contains = items.length > 0 && items.every((item) => predNorm.includes(item)) ? 1 : 0;
    return { em: contains, f1: tokenF1Of(predNorm, joined), contains };
  }

  // Stryker disable next-line StringLiteral: goldAnswers 非空已在上面早退，[0] 必有值，?? "" 兜底不可达
  const gold = normalizeAnswer(goldAnswers[0] ?? "");
  // Stryker disable next-line ConditionalExpression, StringLiteral: predNorm !== "" 被后面的 gold !== "" 与 includes 覆盖，这一守卫的判空/字面量替换等价
  const contains = predNorm !== "" && gold !== "" && predNorm.includes(gold) ? 1 : 0;
  return {
    em: predNorm !== "" && predNorm === gold ? 1 : 0,
    f1: tokenF1Of(predNorm, gold),
    contains,
  };
}

function tokenF1Of(prediction: string, gold: string): number {
  const predTokens = tokensOf(prediction);
  const goldTokens = tokensOf(gold);
  // Stryker disable next-line LogicalOperator, ConditionalExpression: 任一 token 列表为空时短路与 && 及单个判空替换都得到同一返回值
  if (predTokens.length === 0 || goldTokens.length === 0) {
    return predTokens.length === 0 && goldTokens.length === 0 ? 1 : 0;
  }

  const predCounts = countsOf(predTokens);
  const goldCounts = countsOf(goldTokens);
  let shared = 0;
  for (const [token, count] of predCounts) {
    shared += Math.min(count, goldCounts.get(token) ?? 0);
  }

  if (shared === 0) {
    return 0;
  }

  const precision = shared / predTokens.length;
  const recall = shared / goldTokens.length;
  return (2 * precision * recall) / (precision + recall);
}

/** 取前 top-k 个证据 unit，按 unit→页映射算页级召回与精准。 */
export function pageScoreOf(
  evidenceUnitIds: readonly string[],
  pageByUnitId: ReadonlyMap<string, number>,
  goldPages: readonly number[],
): PageScore {
  if (goldPages.length === 0) {
    return { recall: null, precision: null };
  }

  const pages = new Set<number>();
  for (const unitId of evidenceUnitIds.slice(0, PUBLIC_TOP_K)) {
    const page = pageByUnitId.get(unitId);
    if (page !== undefined) {
      pages.add(page);
    }
  }

  const gold = new Set(goldPages);
  let hits = 0;
  for (const page of pages) {
    if (gold.has(page)) {
      hits += 1;
    }
  }

  return {
    recall: hits / gold.size,
    precision: pages.size === 0 ? 0 : hits / pages.size,
  };
}

/** 答案引用里命中 gold 证据 unit 的比例（按 gold 条数算召回）。 */
export function goldCitedRateOf(
  citedIds: readonly string[],
  goldUnitIds: readonly string[],
): number | null {
  if (goldUnitIds.length === 0) {
    return null;
  }

  const cited = new Set(citedIds);
  const hits = new Set(goldUnitIds.filter((id) => cited.has(id))).size;
  return hits / new Set(goldUnitIds).size;
}

function meanOrNull(values: readonly (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null);
  if (present.length === 0) {
    return null;
  }

  return present.reduce((sum, value) => sum + value, 0) / present.length;
}

/** 逐轮汇总到臂：EM / F1、页级召回精准、gold 引用命中。 */
export function scoreTurnsOf(
  turns: readonly PublicTurnLike[],
  questions: ReadonlyMap<string, PublicQuestionMeta>,
  pageByUnitId: ReadonlyMap<string, number> = new Map(),
): PublicArmScore[] {
  const arms = [...new Set(turns.map((turn) => turn.arm))];
  return arms.map((arm) => {
    const mine = turns.filter((turn) => turn.arm === arm);
    const emScores: number[] = [];
    const f1Scores: number[] = [];
    const containsScores: number[] = [];
    const pageRecalls: (number | null)[] = [];
    const pagePrecisions: (number | null)[] = [];
    const goldCited: (number | null)[] = [];
    for (const turn of mine) {
      const meta = questions.get(turn.questionId);
      if (meta === undefined) {
        continue;
      }

      const answer = answerScoreOf(turn.answer, meta.goldAnswers);
      emScores.push(answer.em);
      f1Scores.push(answer.f1);
      containsScores.push(answer.contains);
      // Stryker disable next-line ConditionalExpression, EqualityOperator: goldPages 为空时 pageScoreOf 返回 null 并被均值过滤，length>0 与 >=0 等价
      if (meta.goldPages !== undefined && meta.goldPages.length > 0) {
        const page = pageScoreOf(turn.evidenceUnitIds, pageByUnitId, meta.goldPages);
        pageRecalls.push(page.recall);
        pagePrecisions.push(page.precision);
      }

      goldCited.push(goldCitedRateOf(turn.citedIds, meta.goldUnitIds));
    }

    return {
      arm,
      turns: mine.length,
      em: meanOrNull(emScores) ?? 0,
      f1: meanOrNull(f1Scores) ?? 0,
      contains: meanOrNull(containsScores) ?? 0,
      pageRecall: meanOrNull(pageRecalls),
      pagePrecision: meanOrNull(pagePrecisions),
      goldCited: meanOrNull(goldCited),
    };
  });
}
