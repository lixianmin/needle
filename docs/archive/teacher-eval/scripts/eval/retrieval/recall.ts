/**
 * 共用证据召回评测模块（纯函数，不依赖具体数据集）：
 * 段级 Recall@k / AllEvidence@k、逐题漏召回明细、固定 seed 抽样、按臂汇总与报告表生成。
 *
 * 口径：Recall@k = top-k 覆盖去重后 gold 段的比例，按题宏平均；AllEvidence@k = 全部 gold 段
 * 都在 top-k 的题比例（按题宏平均，逐题取 1 / 0）；无 gold 的题两项均记 1。
 */
import { seededRandom } from "../format-stats.ts";

export const RECALL_KS = [8, 10] as const;

export type RecallK = (typeof RECALL_KS)[number];

export interface RecallTurn {
  readonly arm: string;
  readonly questionId: string;
  readonly evidenceUnitIds: readonly string[];
}

export interface RecallQuestionMeta {
  readonly id: string;
  readonly goldUnitIds: readonly string[];
}

export interface RecallMetric {
  readonly k: number;
  readonly recall: number;
  readonly allEvidence: number;
}

export interface RecallMiss {
  readonly questionId: string;
  readonly k: number;
  readonly missingUnitIds: readonly string[];
}

export interface RecallArmScore {
  readonly arm: string;
  readonly turns: number;
  readonly metrics: readonly RecallMetric[];
  readonly misses: readonly RecallMiss[];
}

/** 固定 seed 的 Fisher-Yates 抽样：同一输入永远得到同一前缀。 */
export function sampleWithSeed<T>(items: readonly T[], limit: number, seed: number): T[] {
  const list = [...items];
  const random = seededRandom(seed);
  // Stryker disable next-line EqualityOperator: index=0 时只是把 list[0] 与自身交换，>0 与 >=0 等价
  for (let index = list.length - 1; index > 0; index -= 1) {
    const pick = Math.floor(random() * (index + 1));
    const left = list[index] as T;
    list[index] = list[pick] as T;
    list[pick] = left;
  }

  return list.slice(0, limit);
}

function uniqueGoldOf(goldUnitIds: readonly string[]): string[] {
  return [...new Set(goldUnitIds)];
}

function topKSetOf(evidenceUnitIds: readonly string[], k: number): Set<string> {
  return new Set(evidenceUnitIds.slice(0, Math.max(0, k)));
}

/** 段级 Recall@k：top-k 覆盖去重后 gold 段的比例；无 gold 记 1。 */
export function evidenceRecallAtKOf(
  evidenceUnitIds: readonly string[],
  goldUnitIds: readonly string[],
  k: number = 8,
): number {
  const gold = uniqueGoldOf(goldUnitIds);
  if (gold.length === 0) {
    return 1;
  }

  const top = topKSetOf(evidenceUnitIds, k);
  let hits = 0;
  for (const id of gold) {
    if (top.has(id)) {
      hits += 1;
    }
  }

  return hits / gold.length;
}

/** AllEvidence@k：全部 gold 段都在 top-k 记 1，否则 0；无 gold 记 1。 */
export function allEvidenceAtKOf(
  evidenceUnitIds: readonly string[],
  goldUnitIds: readonly string[],
  k: number,
): number {
  const gold = uniqueGoldOf(goldUnitIds);
  if (gold.length === 0) {
    return 1;
  }

  const top = topKSetOf(evidenceUnitIds, k);
  return gold.every((id) => top.has(id)) ? 1 : 0;
}

/** 逐题漏召回 gold 段（按首次出现顺序去重）。 */
export function missingGoldUnitIdsOf(
  evidenceUnitIds: readonly string[],
  goldUnitIds: readonly string[],
  k: number,
): string[] {
  const top = topKSetOf(evidenceUnitIds, k);
  return uniqueGoldOf(goldUnitIds).filter((id) => !top.has(id));
}

function meanOrZero(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** 按臂汇总多 k 的 Recall / AllEvidence 与逐题漏召回明细。 */
export function recallScoresOf(
  turns: readonly RecallTurn[],
  questions: ReadonlyMap<string, RecallQuestionMeta>,
  ks: readonly number[] = RECALL_KS,
): RecallArmScore[] {
  const arms = [...new Set(turns.map((turn) => turn.arm))];
  return arms.map((arm) => {
    const mine = turns.filter((turn) => turn.arm === arm);
    const recallByK = new Map<number, number[]>(ks.map((k) => [k, []]));
    const allByK = new Map<number, number[]>(ks.map((k) => [k, []]));
    const misses: RecallMiss[] = [];
    for (const turn of mine) {
      const meta = questions.get(turn.questionId);
      if (meta === undefined) {
        continue;
      }

      for (const k of ks) {
        recallByK.get(k)?.push(evidenceRecallAtKOf(turn.evidenceUnitIds, meta.goldUnitIds, k));
        allByK.get(k)?.push(allEvidenceAtKOf(turn.evidenceUnitIds, meta.goldUnitIds, k));
        const missing = missingGoldUnitIdsOf(turn.evidenceUnitIds, meta.goldUnitIds, k);
        if (missing.length > 0) {
          misses.push({ questionId: turn.questionId, k, missingUnitIds: missing });
        }
      }
    }

    return {
      arm,
      turns: mine.length,
      metrics: ks.map((k) => ({
        k,
        recall: meanOrZero(recallByK.get(k) ?? []),
        allEvidence: meanOrZero(allByK.get(k) ?? []),
      })),
      misses,
    };
  });
}

function metricOf(
  score: RecallArmScore,
  k: number,
  field: "recall" | "allEvidence",
): number | null {
  const metric = score.metrics.find((item) => item.k === k);
  return metric === undefined ? null : metric[field];
}

/** 生成 Recall@k / AllEvidence@k 报告表（每 k 两行，列为各臂）。 */
export function recallTableMarkdownOf(
  scores: readonly RecallArmScore[],
  ks: readonly number[] = RECALL_KS,
): string {
  const arms = scores.map((score) => score.arm);
  const lines = [
    `| 指标 | ${arms.join(" | ")} |`,
    `| --- | ${arms.map(() => "---:").join(" | ")} |`,
  ];
  for (const k of ks) {
    const recallCells = scores.map((score) => {
      const value = metricOf(score, k, "recall");
      return value === null ? "-" : value.toFixed(3);
    });
    const allCells = scores.map((score) => {
      const value = metricOf(score, k, "allEvidence");
      return value === null ? "-" : value.toFixed(3);
    });
    lines.push(`| Recall@${String(k)} | ${recallCells.join(" | ")} |`);
    lines.push(`| AllEvidence@${String(k)} | ${allCells.join(" | ")} |`);
  }

  return `${lines.join("\n")}\n`;
}

export function missesAtKOf(score: RecallArmScore, k: number): RecallMiss[] {
  return score.misses.filter((miss) => miss.k === k);
}
