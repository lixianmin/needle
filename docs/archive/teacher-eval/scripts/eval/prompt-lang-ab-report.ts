/**
 * System One 提示词语言 A/B 的指标汇总与报告渲染（纯函数，喂合成记录即可单测）。
 *
 * 指标口径：
 * - 准确率（有效判定）= 判对次数 / 成功拿到 truth 的次数；
 * - 准确率（全部重复）= 判对次数 / 全部尝试（失败算错）；
 * - 误判率 = gold=false 里被判 true 的次数 / 全部 gold=false 尝试；
 * - 漏判率 = gold=true 里被判 false 的次数 / 全部 gold=true 尝试；
 * - 耗时统计只取成功判定。
 */
export type Side = "rewrite" | "sag";

export type SideArm = "zh" | "en";

export interface RunRecord {
  readonly side: Side;
  readonly sampleId: string;
  readonly category: string;
  readonly arm: SideArm;
  readonly repeat: number;
  readonly gold: boolean;
  readonly truth: number | null;
  readonly predicted: boolean | null;
  readonly correct: boolean | null;
  readonly durationMs: number;
  readonly error: string | null;
  readonly timeout: boolean;
  readonly attempts: number;
  readonly timedOutAttempts: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface DurationStats {
  readonly mean: number;
  readonly p50: number;
  readonly p90: number;
}

export interface ArmSummary {
  readonly runs: number;
  readonly samples: number;
  readonly successes: number;
  readonly failures: number;
  readonly timeouts: number;
  readonly correct: number;
  readonly accuracy: number | null;
  readonly accuracyAll: number | null;
  readonly falsePositives: number;
  readonly falsePositiveBase: number;
  readonly falsePositiveRate: number | null;
  readonly falseNegatives: number;
  readonly falseNegativeBase: number;
  readonly falseNegativeRate: number | null;
  readonly timeoutRate: number | null;
  readonly failureRate: number | null;
  readonly duration: DurationStats;
  readonly attempts: number;
  readonly timedOutAttempts: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly majorityCorrect: number;
  readonly majorityBase: number;
  readonly majorityAccuracy: number | null;
}

export interface ReportInput {
  readonly generatedAt: string;
  readonly env: string;
  readonly clientName: string;
  readonly url: string;
  readonly model: string;
  readonly rewriteTimeoutMs: number;
  readonly rewriteRetries: number;
  readonly sagTimeoutMs: number;
  readonly sagRetries: number;
  readonly repeats: number;
  readonly concurrency: number;
  readonly records: readonly RunRecord[];
  readonly pricePerKToken?: number;
}

/** 沿用既有 benchmark 报告的估算单价：每 K token 0.002。 */
export const DEFAULT_PRICE_PER_K_TOKEN = 0.002;

export const ARMS: readonly SideArm[] = ["zh", "en"];

interface SideMeta {
  readonly title: string;
  readonly aArm: SideArm;
  readonly bArm: SideArm;
  readonly aLabel: string;
  readonly bLabel: string;
  readonly deltaLabel: string;
}

const SIDE_META: Record<Side, SideMeta> = {
  rewrite: {
    title: "rewrite 判定",
    aArm: "zh",
    bArm: "en",
    aLabel: "中文 criteria (A)",
    bLabel: "英文 criteria (B)",
    deltaLabel: "差 (B−A：英−中)",
  },
  sag: {
    title: "SAG judge",
    aArm: "en",
    bArm: "zh",
    aLabel: "英文原版 (A)",
    bLabel: "中文译本 (B)",
    deltaLabel: "差 (B−A：中−英)",
  },
};

function rateOf(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

function percentile(sorted: readonly number[], p: number): number {
  // Stryker disable next-line ConditionalExpression, BlockStatement: durationOf 已在空数组时早退，percentile 不会收到空数组，删早退不可达
  if (sorted.length === 0) {
    // Stryker disable next-line BlockStatement: 上一行不可达，return 0 不可达
    return 0;
  }

  const index = Math.min(
    // Stryker disable next-line ArithmeticOperator: p 只在 0..100 调用，内层 Math.round 结果 ≤ sorted.length-1，上限不改变索引
    sorted.length - 1,
    Math.max(0, Math.round((p / 100) * (sorted.length - 1))),
  );
  return sorted[index] as number;
}

function durationOf(values: readonly number[]): DurationStats {
  if (values.length === 0) {
    return { mean: 0, p50: 0, p90: 0 };
  }

  const sorted = [...values].sort((left, right) => left - right);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    mean: Math.round(sum / sorted.length),
    p50: Math.round(percentile(sorted, 50)),
    p90: Math.round(percentile(sorted, 90)),
  };
}

function majorityOf(records: readonly RunRecord[]): {
  readonly correct: number;
  readonly base: number;
} {
  const bySample = new Map<string, RunRecord[]>();
  for (const record of records) {
    const list = bySample.get(record.sampleId);
    if (list === undefined) {
      bySample.set(record.sampleId, [record]);
    } else {
      list.push(record);
    }
  }

  let correct = 0;
  let base = 0;
  for (const list of bySample.values()) {
    const votes = list.filter((record) => record.predicted !== null);
    const yes = votes.filter((record) => record.predicted === true).length;
    const no = votes.length - yes;
    if (yes === no) {
      continue;
    }

    base += 1;
    // Stryker disable next-line EqualityOperator, OptionalChaining, BooleanLiteral: 平票已跳过故 yes>=no 恒同 yes>no；list 由首条记录创建且非空，gold 必为布尔值，?? false 兜底不可达
    if (yes > no === (list[0]?.gold ?? false)) {
      correct += 1;
    }
  }

  return { correct, base };
}

export function summarizeArm(records: readonly RunRecord[], side: Side, arm: SideArm): ArmSummary {
  const rows = records.filter((record) => record.side === side && record.arm === arm);
  const successful = rows.filter(
    (record) => record.error === null && record.truth !== null && record.predicted !== null,
  );
  const failures = rows.length - successful.length;
  const timeouts = rows.filter((record) => record.timeout).length;
  const correct = successful.filter((record) => record.correct === true).length;
  const falsePositiveBase = rows.filter((record) => !record.gold).length;
  const falsePositives = rows.filter((record) => !record.gold && record.predicted === true).length;
  const falseNegativeBase = rows.filter((record) => record.gold).length;
  const falseNegatives = rows.filter((record) => record.gold && record.predicted === false).length;
  const majority = majorityOf(rows);

  return {
    runs: rows.length,
    samples: new Set(rows.map((record) => record.sampleId)).size,
    successes: successful.length,
    failures,
    timeouts,
    correct,
    accuracy: rateOf(correct, successful.length),
    accuracyAll: rateOf(correct, rows.length),
    falsePositives,
    falsePositiveBase,
    falsePositiveRate: rateOf(falsePositives, falsePositiveBase),
    falseNegatives,
    falseNegativeBase,
    falseNegativeRate: rateOf(falseNegatives, falseNegativeBase),
    timeoutRate: rateOf(timeouts, rows.length),
    failureRate: rateOf(failures, rows.length),
    duration: durationOf(successful.map((record) => record.durationMs)),
    attempts: rows.reduce((total, record) => total + record.attempts, 0),
    timedOutAttempts: rows.reduce((total, record) => total + record.timedOutAttempts, 0),
    inputTokens: rows.reduce((total, record) => total + record.inputTokens, 0),
    outputTokens: rows.reduce((total, record) => total + record.outputTokens, 0),
    majorityCorrect: majority.correct,
    majorityBase: majority.base,
    majorityAccuracy: rateOf(majority.correct, majority.base),
  };
}

function rateText(value: number | null): string {
  return value === null ? "-" : value.toFixed(3);
}

function rateCell(numerator: number, denominator: number): string {
  const value = rateOf(numerator, denominator);
  return value === null ? "-" : `${value.toFixed(3)} (${String(numerator)}/${String(denominator)})`;
}

function deltaCell(left: string, right: string, kind: "rate" | "count" | "ms"): string {
  if (left === "-" || right === "-") {
    return "-";
  }

  // Stryker disable next-line LogicalOperator: 值为字符串数字或以空格分隔的数字文本，?? 右侧整串经 parseFloat 与取首段结果相同
  const a = Number.parseFloat(left.split(" ")[0] ?? left);
  // Stryker disable next-line LogicalOperator: 同上，整串与首段 parseFloat 结果相同
  const b = Number.parseFloat(right.split(" ")[0] ?? right);
  const delta = b - a;
  const sign = delta > 0 ? "+" : "";
  if (kind === "rate") {
    return `${sign}${delta.toFixed(3)}`;
  }

  // Stryker disable next-line ConditionalExpression, EqualityOperator, StringLiteral, BlockStatement: durationOf 已把 mean/p50/p90 取整，ms 分支与 count 兜底对整数差值输出同一文本
  if (kind === "ms") {
    return `${sign}${delta.toFixed(0)}`;
  }

  return `${sign}${String(Math.round(delta))}`;
}

interface RowSpec {
  readonly label: string;
  readonly kind: "rate" | "count" | "ms" | "text";
  readonly value: (summary: ArmSummary) => string;
}

function rowsOf(pricePerKToken: number): readonly RowSpec[] {
  return [
    {
      label: "样本数 / 判定次数",
      kind: "text",
      value: (s) => `${String(s.samples)} / ${String(s.runs)}`,
    },
    {
      label: "有效判定 / 失败",
      kind: "text",
      value: (s) => `${String(s.successes)} / ${String(s.failures)}`,
    },
    {
      label: "准确率（有效判定）",
      kind: "rate",
      value: (s) => rateText(s.accuracy),
    },
    {
      label: "准确率（全部重复，失败算错）",
      kind: "rate",
      value: (s) => rateText(s.accuracyAll),
    },
    {
      label: "多数票准确率（每样本 3 次）",
      kind: "rate",
      value: (s) => rateCell(s.majorityCorrect, s.majorityBase),
    },
    {
      label: "误判率（gold=false 判 true）",
      kind: "rate",
      value: (s) => rateCell(s.falsePositives, s.falsePositiveBase),
    },
    {
      label: "漏判率（gold=true 判 false）",
      kind: "rate",
      value: (s) => rateCell(s.falseNegatives, s.falseNegativeBase),
    },
    {
      label: "超时率",
      kind: "rate",
      value: (s) => rateCell(s.timeouts, s.runs),
    },
    {
      label: "失败率",
      kind: "rate",
      value: (s) => rateCell(s.failures, s.runs),
    },
    {
      label: "耗时 mean / p50 / p90 ms（成功判定）",
      // Stryker disable next-line StringLiteral: durationOf 已把耗时取整，ms 行落到 count 兜底也输出同一整数文本
      kind: "ms",
      value: (s) =>
        `${String(s.duration.mean)} / ${String(s.duration.p50)} / ${String(s.duration.p90)}`,
    },
    {
      label: "HTTP 尝试数 / 超时尝试数",
      kind: "text",
      value: (s) => `${String(s.attempts)} / ${String(s.timedOutAttempts)}`,
    },
    {
      label: "估算 tokens（输入+输出）",
      // Stryker disable next-line StringLiteral: count 是兜底分支，kind 变成空串仍走同一兜底
      kind: "count",
      value: (s) => `${String(s.inputTokens + s.outputTokens)}`,
    },
    {
      label: "估算花费（price/K token）",
      kind: "text",
      value: (s) => (((s.inputTokens + s.outputTokens) / 1000) * pricePerKToken).toFixed(4),
    },
  ];
}

function sideTable(side: Side, records: readonly RunRecord[], pricePerKToken: number): string {
  const meta = SIDE_META[side];
  const a = summarizeArm(records, side, meta.aArm);
  const b = summarizeArm(records, side, meta.bArm);
  const lines = [
    `| 指标 | ${meta.aLabel} | ${meta.bLabel} | ${meta.deltaLabel} |`,
    "| --- | --- | --- | --- |",
  ];

  for (const row of rowsOf(pricePerKToken)) {
    const aText = row.value(a);
    const bText = row.value(b);
    const delta = row.kind === "text" ? "—" : deltaCell(aText, bText, row.kind);
    lines.push(`| ${row.label} | ${aText} | ${bText} | ${delta} |`);
  }

  return lines.join("\n");
}

function sampleComposition(records: readonly RunRecord[]): string {
  const seen = new Map<string, { side: Side; category: string; gold: boolean }>();
  for (const record of records) {
    const key = `${record.side}:${record.sampleId}`;
    if (!seen.has(key)) {
      seen.set(key, { side: record.side, category: record.category, gold: record.gold });
    }
  }

  const counts = new Map<string, { total: number; yes: number; no: number }>();
  for (const entry of seen.values()) {
    const key = `${entry.side}:${entry.category}`;
    const current = counts.get(key) ?? { total: 0, yes: 0, no: 0 };
    current.total += 1;
    if (entry.gold) {
      current.yes += 1;
    } else {
      current.no += 1;
    }

    counts.set(key, current);
  }

  const lines = [
    "| 侧 | 类别 | 样本数 | gold=true | gold=false |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const side of ["rewrite", "sag"] as const) {
    for (const [key, value] of counts.entries()) {
      if (!key.startsWith(`${side}:`)) {
        continue;
      }

      lines.push(
        `| ${side} | ${key.slice(side.length + 1)} | ${String(value.total)} | ${String(value.yes)} | ${String(value.no)} |`,
      );
    }
  }

  // 按侧与类别稳定输出，避免 Map 插入顺序随记录顺序变化
  const sorted = lines.slice(2).sort();
  return [...lines.slice(0, 2), ...sorted].join("\n");
}

function accuracyDiff(en: ArmSummary, zh: ArmSummary): number {
  return (en.accuracyAll ?? 0) - (zh.accuracyAll ?? 0);
}

function falsePositiveDiff(en: ArmSummary, zh: ArmSummary): number {
  return (en.falsePositiveRate ?? 0) - (zh.falsePositiveRate ?? 0);
}

function verdictOf(en: ArmSummary, zh: ArmSummary): string {
  const accDiff = accuracyDiff(en, zh);
  const fpDiff = falsePositiveDiff(en, zh);
  if (Math.abs(accDiff) < 0.02 && Math.abs(fpDiff) < 0.02) {
    return "差异在 ±0.020 内，样本量不足以判定英文优于中文";
  }

  if (accDiff > 0) {
    return "英文准确率更高";
  }

  if (accDiff < 0) {
    return "中文准确率更高";
  }

  // Stryker disable next-line EqualityOperator: accDiff === 0 时 |fpDiff| < 0.02 已前置早退，到达此处 fpDiff 非零，< 0 与 <= 0 等价
  return fpDiff < 0 ? "准确率持平，英文误判率更低" : "准确率持平，中文误判率更低";
}

function conclusionText(records: readonly RunRecord[]): string {
  const lines: string[] = [];
  for (const side of ["rewrite", "sag"] as const) {
    const en = summarizeArm(records, side, "en");
    const zh = summarizeArm(records, side, "zh");
    const text = SIDE_META[side].title;
    lines.push(
      `- **${text}**：英文准确率（全部重复）${rateText(en.accuracyAll)}，中文 ${rateText(zh.accuracyAll)}，` +
        `差（英−中）${accuracyDiff(en, zh) >= 0 ? "+" : ""}${accuracyDiff(en, zh).toFixed(3)}；` +
        `误判率英文 ${rateText(en.falsePositiveRate)} vs 中文 ${rateText(zh.falsePositiveRate)}；` +
        `超时率英文 ${rateText(en.timeoutRate)} vs 中文 ${rateText(zh.timeoutRate)}。结论：${verdictOf(en, zh)}。`,
    );
  }

  return lines.join("\n");
}

function ceilingSidesOf(records: readonly RunRecord[]): Side[] {
  const sides: Side[] = [];
  for (const side of ["rewrite", "sag"] as const) {
    const en = summarizeArm(records, side, "en");
    const zh = summarizeArm(records, side, "zh");
    if ((en.accuracyAll ?? 0) >= 0.98 && (zh.accuracyAll ?? 0) >= 0.98) {
      sides.push(side);
    }
  }

  return sides;
}

/** 渲染完整 markdown 报告。 */
export function buildReport(input: ReportInput): string {
  const price = input.pricePerKToken ?? DEFAULT_PRICE_PER_K_TOKEN;
  const totalAttempts = input.records.reduce((sum, record) => sum + record.attempts, 0);
  const totalInput = input.records.reduce((sum, record) => sum + record.inputTokens, 0);
  const totalOutput = input.records.reduce((sum, record) => sum + record.outputTokens, 0);
  const totalTokens = totalInput + totalOutput;
  const cost = ((totalTokens / 1000) * price).toFixed(4);
  const totalRuns = input.records.length;
  const totalFailures = input.records.filter((record) => record.error !== null).length;
  const totalTimeouts = input.records.filter((record) => record.timeout).length;
  const ceilingSides = ceilingSidesOf(input.records);

  return [
    "# System One 提示词语言 A/B 实验结果（2026-12-23）",
    "",
    "> 只读实验：未改生产 criteria、未改配置、未写 `data/`；样本与 gold 由脚本构造。",
    "",
    "## 运行信息",
    "",
    `- 生成时间（东八区）：${input.generatedAt}`,
    `- 环境：ENV=${input.env}；并发 ${String(input.concurrency)}`,
    `- 端点与模型：${input.clientName} / ${input.model}（${input.url}）`,
    `- 生产口径超时与重试：rewrite 判定 ${String(input.rewriteTimeoutMs)}ms / retries=${String(input.rewriteRetries)}；` +
      `SAG judge ${String(input.sagTimeoutMs)}ms / retries=${String(input.sagRetries)}`,
    `- 样本与重复：rewrite 50 条 + SAG judge 50 条；每样本每臂 ${String(input.repeats)} 次；` +
      `共 ${String(totalRuns)} 次样本判定（${String(totalAttempts)} 次 HTTP 尝试）`,
    `- 失败 / 超时：${String(totalFailures)} / ${String(totalTimeouts)}`,
    `- 估算花费：输入 ${String(totalInput)} + 输出 ${String(totalOutput)} = ${String(totalTokens)} tokens；` +
      `按 price=${String(price)}/K token 估算 ≈ ${cost}（输入按 ASCII 1/4、非 ASCII 1 加权，响应按固定 16/次估算，非账单值）`,
    "- key 一律不打印；重试与生产口径一致，耗时与超时只反映本次运行。",
    "",
    "## 样本构成",
    "",
    sampleComposition(input.records),
    "",
    "样本源文件：`scripts/eval/prompt-lang-ab-rewrite.ts`（rewrite）与 `scripts/eval/prompt-lang-ab-sag.ts`（SAG）；" +
      "`bun run scripts/eval/prompt-lang-ab.ts --samples` 可导出完整样本与 gold。",
    "",
    "## rewrite 判定：中文 vs 英文 criteria",
    "",
    sideTable("rewrite", input.records, price),
    "",
    "## SAG judge：英文原版 vs 中文译本",
    "",
    sideTable("sag", input.records, price),
    "",
    "## 差异与结论",
    "",
    conclusionText(input.records),
    "",
    "## 限制",
    "",
    "- 样本为脚本构造的合成样本（每侧 50 条），不是真实线上日志，覆盖类别但仍有构造偏差。",
    `- 每样本每臂重复 ${String(input.repeats)} 次，同一模型同输入重复不独立；每臂 ${String(input.repeats * 50)} 次判定只够发现较大差异，未做置信区间或显著性检验。`,
    `- 仅测单一端点与模型（${input.model}）；结论不可外推到其他模型或其他提示词组合。`,
    "- SAG 样本的问题、候选与证据均为中文，中文译本可能因语言匹配占优；英文原生样本需另测。",
    ...(ceilingSides.length === 0
      ? []
      : [
          `- 天花板效应：${ceilingSides.join("、")} 两侧准确率均 ≥ 0.980，样本难以区分两版 criteria。`,
        ]),
    "- 花费为估算值：输入按 ASCII 1/4、非 ASCII（中文等）1 加权，响应按 16 token/尝试计，未取厂商真实 usage；两侧同一加权口径可横向比较。",
    "- 只测 criteria 语言差异；未改动生产提示词，也未测端到端检索或回答质量。",
    "",
  ].join("\n");
}
