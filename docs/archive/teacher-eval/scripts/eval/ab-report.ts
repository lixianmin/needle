/**
 * `judge-ab` 的报告层：数据形状、分位统计、控制台表格与汇总。
 *
 * 与采集层（`judge-ab.ts`）分开的理由：采集要跑库和网络，报告只要算式。分位、重合、等价阈值
 * 各自都是纯函数，单测直接喂数字，不必起 FTS 库或假评判。
 *
 * 重合口径：只有两侧都命中才谈得上「同一批段落」。一侧失败或 0 命中只说明它没货（或没跑成），
 * 不是分歧，所以表格那格打 `-`，汇总也只算两侧都有命中的行。
 */
import type { Candidate } from "@needle/ai/node";

/** 两侧同值 3000ms：生产 `retrieval.systemone.timeout_ms`。单请求与整轮的超时口径都看它。 */
export const TIMEOUT_MS = 3000;

/** 「本候选是证据」的门槛：`app/sag/trace.ts` 的 EVIDENCE_THRESHOLD 同值。 */
export const EVIDENCE_THRESHOLD = 0.5;

/** 重合口径的条数：与 `searchForChat` 的 top-8 一致。 */
export const OVERLAP_K = 8;

/** 一条用户消息：只取检索需要的字段（正文与会话所属的书）。 */
export type UserMessage = {
  readonly id: string;
  readonly chatId: string;
  readonly bookId: string;
  readonly text: string;
};

/**
 * 判过的一条候选：分数、原文、以及「判它时用的 evidence」一起留着。
 *
 * evidence 必须跟着候选走：hop 1 的候选是带上一轮证据判的，标定时要拿同一份 evidence 重判，
 * 否则两边比的不是同一个输入。
 */
export type ScoredCandidate = {
  readonly id: string;
  readonly score: number;
  readonly candidate: Candidate;
  readonly evidence: readonly Candidate[];
  /** 第几 hop 判的（0 起）：同一片段在两轮各判一次时，分数与 evidence 都按最后一次算。 */
  readonly hop: number;
};

/** 一侧跑完一轮的产出。`error` 非空时 `hits` 是空数组，`scored` 只含失败前已判到的候选。 */
export type SideOutcome = {
  readonly durationMs: number;
  readonly error: string | null;
  readonly hits: readonly string[];
  readonly scored: readonly ScoredCandidate[];
};

/** 一条消息的双侧对比。`overlap` 是两侧 top-8 的绝对重合数（不清零，统计时再按行筛）。 */
export type MessageReport = {
  readonly message: UserMessage;
  readonly kev: SideOutcome;
  readonly jev: SideOutcome;
  readonly overlap: number;
};

/** 一组数字的分布：分位用最近秩（样本少，插值只是假精度）。 */
export type Distribution = {
  readonly count: number;
  readonly min: number;
  readonly p25: number;
  readonly median: number;
  readonly p75: number;
  readonly p90: number;
  readonly max: number;
  readonly mean: number;
};

/** 同一条候选在两侧的分数：标定的原始数据。 */
export type CalibrationSample = {
  readonly kevScore: number;
  readonly jevScore: number;
};

/** 标定结论：jev 在 Kev-4b 证据集上的分布，与按「同条数」定出的等价阈值。 */
export type Calibration = {
  /** Kev-4b 判为证据（≥0.5）的那些候选的 jev 分数。 */
  readonly evidenceScores: readonly number[];
  /**
   * jev 全量分数里第 `kevEvidence` 高的那个值（同分时按它判会多出几条）。
   * 没有任何 jev 分数时是 `undefined`：那时定不出阈值，表格打 `-`，按它判 0 条。
   */
  readonly threshold: number | undefined;
  readonly samples: number;
  readonly kevEvidence: number;
  /** 按阈值判证据的条数：与 `kevEvidence` 同量级。 */
  readonly jevAtThreshold: number;
  readonly jevAtHalf: number;
};

/** 一次 HTTP 请求的耗时：单请求才对应生产的 3000ms 超时。 */
export type RequestTiming = {
  readonly durationMs: number;
  readonly ok: boolean;
};

/** 均值：空数组回 0（表格里不出现 NaN）。 */
export function meanOf(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** 最近秩分位：`p` 取 0～100，空数组回 0。 */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }

  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.round((p / 100) * (sorted.length - 1))),
  );

  return sorted[index] as number;
}

/** 一组数字的分布；不排自身入参（脚本里到处要原序）。 */
export function distributionOf(values: readonly number[]): Distribution {
  const sorted = [...values].sort((left, right) => left - right);

  return {
    count: sorted.length,
    min: percentile(sorted, 0),
    p25: percentile(sorted, 25),
    median: percentile(sorted, 50),
    p75: percentile(sorted, 75),
    p90: percentile(sorted, 90),
    max: percentile(sorted, 100),
    mean: meanOf(sorted),
  };
}

/** top-K 重合数：两侧各取前 K 个 unitId，两侧都去重后再数交集。 */
export function overlapOf(
  left: readonly string[],
  right: readonly string[],
  limit = OVERLAP_K,
): number {
  const rightSet = new Set(right.slice(0, limit));

  return [...new Set(left.slice(0, limit))].filter((id) => rightSet.has(id)).length;
}

/** 这一行的重合分母：较少那一侧的命中条数；任一侧 0 命中就是 `null`（不算重合）。 */
export function overlapBaseOf(report: MessageReport): number | null {
  const base = Math.min(report.kev.hits.length, report.jev.hits.length);

  return base === 0 ? null : base;
}

/**
 * 等价阈值：jev 升序分数里第 `top` 高的那个值；`top=0` 取 1.0（没有证据就全不选）。
 *
 * 空数组回 `undefined`，不是 0：返 0 会让「≥ 阈值」把全部候选都算成证据，正与「没有样本」相反。
 */
export function thresholdOf(sorted: readonly number[], top: number): number | undefined {
  if (sorted.length === 0) {
    return undefined;
  }

  if (top <= 0) {
    // noul 概率上限是 1：阈值取满，只有恰好 1.0 的候选会过——即「两侧都没证据时不选任何一条」
    return 1;
  }

  return sorted[Math.max(0, sorted.length - top)] as number;
}

/** 由样本算分布与等价阈值：阈值取「jev 第 k 高」，k = Kev-4b 的证据条数。 */
export function summarizeCalibration(samples: readonly CalibrationSample[]): Calibration {
  const jev = samples.map((sample) => sample.jevScore).sort((left, right) => left - right);
  const evidenceScores = samples
    .filter((sample) => sample.kevScore >= EVIDENCE_THRESHOLD)
    .map((sample) => sample.jevScore);
  const threshold = thresholdOf(jev, evidenceScores.length);

  return {
    evidenceScores,
    threshold,
    samples: samples.length,
    kevEvidence: evidenceScores.length,
    jevAtThreshold: threshold === undefined ? 0 : jev.filter((score) => score >= threshold).length,
    jevAtHalf: jev.filter((score) => score >= EVIDENCE_THRESHOLD).length,
  };
}

/** 证据条数：这一侧某个门槛之上的候选数。 */
function evidenceCount(outcome: SideOutcome, threshold: number): number {
  return outcome.scored.filter((entry) => entry.score >= threshold).length;
}

/** 问题摘录：压平空白、截到 10 字，让每一行看得出是哪个问题。 */
function excerptOfText(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();

  return flat.length > 10 ? `${flat.slice(0, 10)}…` : flat;
}

/** top-8 那一格：两侧都有命中才给 `重合/较少一侧`，否则 `-`（没货不是分歧）。 */
function overlapCellOf(report: MessageReport): string {
  const base = overlapBaseOf(report);

  return base === null ? "-" : `${String(report.overlap)}/${String(base)}`;
}

/**
 * `ev@thr` 那一格：没有等价阈值（标定样本为 0）时打 `-`，不能把 `≥ 0` 当门槛。
 */
function thresholdCellOf(report: MessageReport, jevThreshold: number | undefined): string {
  return jevThreshold === undefined ? "-" : String(evidenceCount(report.jev, jevThreshold));
}

/** 失败那一格：只有一侧失败给原话；两侧都失败时各带侧名，否则分不清是谁。 */
function errorCellOf(report: MessageReport): string {
  const failureOf = (name: string, error: string | null): string => `${name}: ${error}`;
  if (report.kev.error !== null && report.jev.error !== null) {
    return [failureOf("Kev-4b", report.kev.error), failureOf("jev", report.jev.error)].join(" / ");
  }

  return report.kev.error ?? report.jev.error ?? "";
}

/** 一行：耗时、命中条数、证据条数、重合、问题摘录、失败原因。 */
function rowOf(index: number, report: MessageReport, jevThreshold: number | undefined): string {
  const cells = [
    String(index + 1).padStart(2),
    String(report.kev.durationMs).padStart(6),
    String(report.jev.durationMs).padStart(6),
    String(report.kev.hits.length).padStart(4),
    String(report.jev.hits.length).padStart(4),
    String(evidenceCount(report.kev, EVIDENCE_THRESHOLD)).padStart(6),
    String(evidenceCount(report.jev, EVIDENCE_THRESHOLD)).padStart(6),
    thresholdCellOf(report, jevThreshold).padStart(7),
    overlapCellOf(report).padStart(5),
    excerptOfText(report.message.text),
    errorCellOf(report),
  ];

  return cells.join(" ");
}

/** 控制台对比表：表头 + 每条一行。 */
export function tableOf(
  reports: readonly MessageReport[],
  jevThreshold: number | undefined,
): string {
  const header = [
    " #",
    "ms_kev",
    "ms_jev",
    "h_kev",
    "h_jev",
    "ev_kev",
    "ev_jev",
    "ev@thr",
    "top8",
    "q",
    "err",
  ].join(" ");

  return [header, ...reports.map((report, index) => rowOf(index, report, jevThreshold))].join("\n");
}

/** 分布 → 一行（表格用）：`n=… min=… …均值=…`，前缀由调用方写。 */
function distributionLine(values: readonly number[]): string {
  const dist = distributionOf(values);

  return `n=${String(dist.count)} min=${dist.min.toFixed(3)} p25=${dist.p25.toFixed(3)} 中位=${dist.median.toFixed(3)} p75=${dist.p75.toFixed(3)} p90=${dist.p90.toFixed(3)} max=${dist.max.toFixed(3)} 均值=${dist.mean.toFixed(3)}`;
}

/** top-8 重合的三行汇总：只算两侧都有命中的行，分母是较少那一侧的条数。 */
function overlapLines(reports: readonly MessageReport[]): string[] {
  const comparable = reports.filter((report) => overlapBaseOf(report) !== null);
  const absolutes = comparable.map((report) => report.overlap);
  const ratios = comparable.map((report) => report.overlap / (overlapBaseOf(report) as number));
  const excluded = reports.length - comparable.length;

  return [
    `top-8 重合（只算两侧都有命中的 ${String(comparable.length)} 行；分母 = 较少那一侧的命中条数）: 绝对 ${distributionLine(absolutes)}`,
    `  比例 ${distributionLine(ratios)}`,
    `  另有 ${String(excluded)} 行不计入：一侧失败或 0 命中，见 h_kev / h_jev`,
  ];
}

/** 等价阈值那一行：没有阈值（样本为 0）时打 `-`，条数与「按它判 0 条」对齐。 */
function thresholdLine(calibration: Calibration): string {
  const kevPart = `Kev-4b ${String(calibration.kevEvidence)} 条`;
  if (calibration.threshold === undefined) {
    return `等价阈值 -：没有 jev 分数，按它判证据 0 条（${kevPart}）；按 0.5 判只有 ${String(calibration.jevAtHalf)} 条`;
  }

  return `等价阈值 ${calibration.threshold.toFixed(3)}：按它判证据 ${String(calibration.jevAtThreshold)} 条（${kevPart}；同分会在阈值那一档多几条）；按 0.5 判只有 ${String(calibration.jevAtHalf)} 条`;
}

/** 汇总：耗时、超时、失败、命中、重合、标定分布。 */
export function summaryOf(reports: readonly MessageReport[], calibration: Calibration): string {
  const kevMs = reports.map((report) => report.kev.durationMs);
  const jevMs = reports.map((report) => report.jev.durationMs);
  const failures = (side: "kev" | "jev"): number =>
    reports.filter((report) => report[side].error !== null).length;
  const slow = (values: readonly number[]): number =>
    values.filter((value) => value >= TIMEOUT_MS).length;
  const totalEvidence = (side: "kev" | "jev"): number =>
    reports.reduce((sum, report) => sum + evidenceCount(report[side], EVIDENCE_THRESHOLD), 0);
  const lines = [
    `耗时 Kev-4b: ${distributionLine(kevMs)}`,
    `耗时 jev:    ${distributionLine(jevMs)}`,
    `超 ${String(TIMEOUT_MS)}ms: Kev-4b ${String(slow(kevMs))}/${String(reports.length)}，jev ${String(slow(jevMs))}/${String(reports.length)}`,
    `失败: Kev-4b ${String(failures("kev"))}/${String(reports.length)}，jev ${String(failures("jev"))}/${String(reports.length)}`,
    `命中条数 Kev-4b: ${distributionLine(reports.map((report) => report.kev.hits.length))}`,
    `命中条数 jev:    ${distributionLine(reports.map((report) => report.jev.hits.length))}`,
    ...overlapLines(reports),
    `Kev-4b 证据(≥${EVIDENCE_THRESHOLD.toFixed(1)}): ${String(totalEvidence("kev"))} 条候选`,
    `jev 证据(≥${EVIDENCE_THRESHOLD.toFixed(1)}): ${String(totalEvidence("jev"))} 条候选`,
    "",
    `标定样本 ${String(calibration.samples)} 条（Kev-4b 判过的候选，jev 用同一问题、同一份 evidence 重判）`,
    `Kev-4b 判为证据的 ${String(calibration.kevEvidence)} 条候选，jev 分数分布：`,
    distributionLine(calibration.evidenceScores),
    thresholdLine(calibration),
  ];

  return lines.join("\n");
}

/** 各侧单请求的耗时 / 失败：与生产 3000ms 超时同口径的那一项。 */
export function requestSummaryOf(
  kev: readonly RequestTiming[],
  jev: readonly RequestTiming[],
): string {
  const line = (name: string, timings: readonly RequestTiming[]): string => {
    const durations = timings.map((timing) => timing.durationMs);
    const failed = timings.filter((timing) => !timing.ok).length;
    const slow = durations.filter((duration) => duration >= TIMEOUT_MS).length;

    return `${name}: ${String(timings.length)} 次请求，${distributionLine(durations)}；失败 ${String(failed)} 次，≥${String(TIMEOUT_MS)}ms ${String(slow)} 次`;
  };

  return [line("单请求 Kev-4b", kev), line("单请求 jev   ", jev)].join("\n");
}
