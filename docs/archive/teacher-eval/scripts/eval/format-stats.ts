/**
 * `--format` 轴用到的统计工具（spec 12-16T11-45）：Wilson 95% CI、配对差 bootstrap 95% CI、
 * Cohen's κ 与分位。全是纯函数，单测直接喂数字。
 *
 * 负二项 / 显著性判定口径在这里固定，不随跑完数据改：α = 0.05、bootstrap resamples 固定 2000、
 * 随机数生成器用种子化的 mulberry32（同一份落盘数据重算 CI 永远一样）。
 */

/** 95% 正态分位：α = 0.05 双侧。 */
export const Z_95 = 1.96;

/** bootstrap 重采样次数：2000 对 30 对样本够稳，又不会拖慢单测。 */
export const BOOTSTRAP_RESAMPLES = 2000;

/** 闭区间置信区间。 */
export interface Interval {
  readonly low: number;
  readonly high: number;
}

/** Wilson 95% 置信区间：`successes / total`；total 为 0 时无定义回 null。 */
export function wilsonCi(successes: number, total: number, z: number = Z_95): Interval | null {
  if (total <= 0) {
    return null;
  }

  const p = successes / total;
  const z2 = z * z;
  const denominator = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denominator;

  return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) };
}

/** 种子化伪随机数（mulberry32）：只用来复现 bootstrap，不用于密码学。 */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** 升序数组的最近秩分位：空数组回 null。 */
export function percentileOrNull(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) {
    return null;
  }

  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.round((p / 100) * (sorted.length - 1))),
  );

  return sorted[index] as number;
}

/** 任意统计量（默认均值）的 bootstrap 95% CI：空样本回 null，重采样都不变的常量回同值区间。 */
export function bootstrapCiOf(
  values: readonly number[],
  statistic: (sample: readonly number[]) => number = (sample) => meanOf(sample),
  seed = 1,
  resamples: number = BOOTSTRAP_RESAMPLES,
): Interval | null {
  if (values.length === 0) {
    return null;
  }

  const random = seededRandom(seed);
  const stats: number[] = [];
  for (let round = 0; round < resamples; round += 1) {
    const sample: number[] = [];
    for (let index = 0; index < values.length; index += 1) {
      const pick = Math.min(values.length - 1, Math.floor(random() * values.length));
      sample.push(values[pick] as number);
    }

    stats.push(statistic(sample));
  }

  stats.sort((left, right) => left - right);
  const low = percentileOrNull(stats, 2.5) ?? 0;
  const high = percentileOrNull(stats, 97.5) ?? 0;

  return { low, high };
}

/** 均值：空数组回 0（表格里不出现 NaN）。 */
export function meanOf(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** 配对差（右 − 左）：同一题同一轮两侧都有值才构成一对。 */
export function pairedDiffsOf(
  left: readonly (number | null)[],
  right: readonly (number | null)[],
): number[] {
  const diffs: number[] = [];
  const size = Math.min(left.length, right.length);
  for (let index = 0; index < size; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a !== null && a !== undefined && b !== null && b !== undefined) {
      diffs.push(b - a);
    }
  }

  return diffs;
}

/** 一组数的分布摘要：p50 / p90 / 均值；空样本回 null。 */
export interface Summary {
  readonly count: number;
  readonly p50: number | null;
  readonly p90: number | null;
  readonly mean: number | null;
}

export function summaryOf(values: readonly (number | null)[]): Summary {
  const present = values.filter((value): value is number => value !== null);
  const sorted = [...present].sort((left, right) => left - right);

  return {
    count: present.length,
    p50: percentileOrNull(sorted, 50),
    p90: percentileOrNull(sorted, 90),
    mean: present.length === 0 ? null : meanOf(present),
  };
}

/** 双侧配对统计：两侧分布摘要 + 配对差的均值 / p50 与其 bootstrap 95% CI。 */
export interface PairedSummary {
  readonly count: number;
  readonly left: Summary;
  readonly right: Summary;
  readonly diffMean: number | null;
  readonly diffMeanCi: Interval | null;
  readonly diffP50: number | null;
  readonly diffP50Ci: Interval | null;
}

/** 最近秩分位（数组可含空项，空项剔除后计算）。 */
function percentileOfPresent(values: readonly (number | null)[], p: number): number | null {
  const sorted = values
    .filter((value): value is number => value !== null)
    .sort((left, right) => left - right);

  return percentileOrNull(sorted, p);
}

/**
 * 双侧配对摘要：同一题同一轮两侧都有值才算一对；配对差 = 右 − 左。
 * p50 差的 CI 也走配对重采样（两侧一起抽同一个下标），不把独立分布硬拼。
 */
export function pairedSummaryOf(
  left: readonly (number | null)[],
  right: readonly (number | null)[],
  seed = 1,
  resamples: number = BOOTSTRAP_RESAMPLES,
): PairedSummary {
  const pairedLeft: number[] = [];
  const pairedRight: number[] = [];
  const size = Math.min(left.length, right.length);
  for (let index = 0; index < size; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a !== null && a !== undefined && b !== null && b !== undefined) {
      pairedLeft.push(a);
      pairedRight.push(b);
    }
  }

  const diffs = pairedLeft.map((value, index) => (pairedRight[index] as number) - value);
  const p50Diff =
    pairedLeft.length === 0
      ? null
      : (percentileOfPresent(pairedRight, 50) ?? 0) - (percentileOfPresent(pairedLeft, 50) ?? 0);

  let p50Ci: Interval | null = null;
  if (pairedLeft.length > 0) {
    const random = seededRandom(seed);
    const stats: number[] = [];
    for (let round = 0; round < resamples; round += 1) {
      const sampleLeft: number[] = [];
      const sampleRight: number[] = [];
      for (let index = 0; index < pairedLeft.length; index += 1) {
        const pick = Math.min(pairedLeft.length - 1, Math.floor(random() * pairedLeft.length));
        sampleLeft.push(pairedLeft[pick] as number);
        sampleRight.push(pairedRight[pick] as number);
      }

      stats.push(
        (percentileOfPresent(sampleRight, 50) ?? 0) - (percentileOfPresent(sampleLeft, 50) ?? 0),
      );
    }

    stats.sort((a, b) => a - b);
    p50Ci = { low: percentileOrNull(stats, 2.5) ?? 0, high: percentileOrNull(stats, 97.5) ?? 0 };
  }

  return {
    count: pairedLeft.length,
    left: summaryOf(left),
    right: summaryOf(right),
    diffMean: diffs.length === 0 ? null : meanOf(diffs),
    diffMeanCi: bootstrapCiOf(diffs, meanOf, seed, resamples),
    diffP50: p50Diff,
    diffP50Ci: p50Ci,
  };
}

/** 一对标注：人工与机器（或两次机器）对同一条声明的判定。 */
export interface LabelPair {
  readonly human: string;
  readonly judge: string;
}

/**
 * Cohen's κ：分类一致的矫正系数。`pe === 1`（两边都只出现过同一类）时：
 * 完全一致记 1，否则 0；样本为 0 回 null。
 */
export function cohenKappaOf(pairs: readonly LabelPair[]): number | null {
  if (pairs.length === 0) {
    return null;
  }

  const humanCounts = new Map<string, number>();
  const judgeCounts = new Map<string, number>();
  let agree = 0;
  for (const pair of pairs) {
    humanCounts.set(pair.human, (humanCounts.get(pair.human) ?? 0) + 1);
    judgeCounts.set(pair.judge, (judgeCounts.get(pair.judge) ?? 0) + 1);
    if (pair.human === pair.judge) {
      agree += 1;
    }
  }

  const total = pairs.length;
  const po = agree / total;
  const labels = new Set([...humanCounts.keys(), ...judgeCounts.keys()]);
  let pe = 0;
  for (const label of labels) {
    pe += ((humanCounts.get(label) ?? 0) / total) * ((judgeCounts.get(label) ?? 0) / total);
  }

  if (pe === 1) {
    // Stryker disable next-line ConditionalExpression: pe===1 意味着两边分布都退化为同一类，po 必为 1，else 分支不可达
    return po === 1 ? 1 : 0;
  }

  return (po - pe) / (1 - pe);
}
