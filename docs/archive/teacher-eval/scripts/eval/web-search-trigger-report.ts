/**
 * Web 搜索触发 A/B 的报告渲染（纯函数）：题集说明、验收门槛、并排表、结论与花费。
 *
 * 单测只喂合成指标与题集；真跑数据由 `web-search-trigger-ab.ts` 灌进来。
 */
import type { SearchPlan } from "../../app/viper.ts";
import type { WebSearchTriggerDataset } from "./web-search-trigger-dataset.ts";
import {
  type AcceptanceCheck,
  acceptanceOf,
  type ArmMetrics,
  type TurnMetricsRecord,
} from "./web-search-trigger-metrics.ts";
import { TRIGGER_RULE_TEXT, type TriggerArm } from "./web-search-trigger-prompt.ts";

export interface ArmRun {
  readonly arm: TriggerArm;
  readonly metrics: ArmMetrics;
  readonly records: readonly TurnMetricsRecord[];
}

export interface ReportInput {
  readonly generatedAt: string;
  readonly env: string;
  readonly clientName: string;
  readonly url: string;
  readonly model: string;
  readonly plan: SearchPlan;
  readonly datasetPath: string;
  readonly datasetVersion: string;
  readonly datasetSha256: string;
  readonly dataset: WebSearchTriggerDataset;
  readonly arms: readonly ArmRun[];
  readonly rawResultsPath: string;
  readonly pricePerKToken: number;
  readonly repeat?: number;
  readonly maxCostUsd?: number;
}

const ARM_LABEL: Readonly<Record<TriggerArm, string>> = {
  baseline: "baseline（生产提示词）",
  "trigger-rules": "trigger-rules v2（显式触发 + 交叉验证规则）",
};

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function signed(value: number, digits = 0): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;
}

function num(value: number, digits = 2): string {
  return value.toFixed(digits);
}

function yesNo(pass: boolean): string {
  return pass ? "通过" : "未通过";
}

function sideBySideTable(baseline: ArmMetrics, candidate: ArmMetrics): string {
  const rows: readonly string[] = [
    `| 题数 | ${String(baseline.turns)} | ${String(candidate.turns)} | ${String(candidate.turns - baseline.turns)} |`,
    `| 失败轮数 | ${String(baseline.errors)} | ${String(candidate.errors)} | ${String(candidate.errors - baseline.errors)} |`,
    `| 应触发自动触发率 | ${pct(baseline.shouldTriggerRate)} (${String(baseline.shouldTriggered)}/${String(baseline.shouldTriggerCount)}) | ${pct(candidate.shouldTriggerRate)} (${String(candidate.shouldTriggered)}/${String(candidate.shouldTriggerCount)}) | ${pct(candidate.shouldTriggerRate - baseline.shouldTriggerRate)} |`,
    `| 漏触发率 | ${pct(baseline.missRate)} (${String(baseline.missCount)}/${String(baseline.shouldTriggerCount)}) | ${pct(candidate.missRate)} (${String(candidate.missCount)}/${String(candidate.shouldTriggerCount)}) | ${pct(candidate.missRate - baseline.missRate)} |`,
    `| 误触发率 | ${pct(baseline.falseTriggerRate)} (${String(baseline.falseTriggerCount)}/${String(baseline.falseTriggerBase)}) | ${pct(candidate.falseTriggerRate)} (${String(candidate.falseTriggerCount)}/${String(candidate.falseTriggerBase)}) | ${pct(candidate.falseTriggerRate - baseline.falseTriggerRate)} |`,
    `| gold 证据召回 | ${pct(baseline.evidenceRecall)} (${String(baseline.goldEvidenceCount)}/${String(baseline.turns)}) | ${pct(candidate.evidenceRecall)} (${String(candidate.goldEvidenceCount)}/${String(candidate.turns)}) | ${pct(candidate.evidenceRecall - baseline.evidenceRecall)} |`,
    `| 书内 gold 召回（A/C） | ${pct(baseline.bookEvidenceRecall)} | ${pct(candidate.bookEvidenceRecall)} | ${pct(candidate.bookEvidenceRecall - baseline.bookEvidenceRecall)} |`,
    `| 联网 gold 召回（B/C） | ${pct(baseline.webEvidenceRecall)} | ${pct(candidate.webEvidenceRecall)} | ${pct(candidate.webEvidenceRecall - baseline.webEvidenceRecall)} |`,
    `| 触发时机匹配率 | ${pct(baseline.timingMatchRate)} | ${pct(candidate.timingMatchRate)} | ${pct(candidate.timingMatchRate - baseline.timingMatchRate)} |`,
    `| \`sag_search\` 总调用 / 平均 | ${String(baseline.totalSagCalls)} / ${num(baseline.avgSagCalls)} | ${String(candidate.totalSagCalls)} / ${num(candidate.avgSagCalls)} | ${num(candidate.avgSagCalls - baseline.avgSagCalls)} |`,
    `| \`web_search\` 总调用 / 平均 | ${String(baseline.totalWebCalls)} / ${num(baseline.avgWebCalls)} | ${String(candidate.totalWebCalls)} / ${num(candidate.avgWebCalls)} | ${num(candidate.avgWebCalls - baseline.avgWebCalls)} |`,
    `| \`web_fetch\` 总调用 / 平均 | ${String(baseline.totalWebFetchCalls)} / ${num(baseline.avgWebFetchCalls)} | ${String(candidate.totalWebFetchCalls)} / ${num(candidate.avgWebFetchCalls)} | ${num(candidate.avgWebFetchCalls - baseline.avgWebFetchCalls)} |`,
    `| 平均工具调用数 | ${num(baseline.avgTotalToolCalls)} | ${num(candidate.avgTotalToolCalls)} | ${num(candidate.avgTotalToolCalls - baseline.avgTotalToolCalls)} |`,
    `| 总 token（prompt / completion） | ${String(baseline.totalTokens)}（${String(baseline.totalPromptTokens)} / ${String(baseline.totalCompletionTokens)}） | ${String(candidate.totalTokens)}（${String(candidate.totalPromptTokens)} / ${String(candidate.totalCompletionTokens)}） | ${signed(candidate.totalTokens - baseline.totalTokens)} |`,
    `| 平均 token / 轮 | ${num(baseline.avgTotalTokens)} | ${num(candidate.avgTotalTokens)} | ${num(candidate.avgTotalTokens - baseline.avgTotalTokens)} |`,
    `| 平均耗时 / p50 / p90 | ${num(baseline.avgMs, 0)} / ${num(baseline.p50Ms, 0)} / ${num(baseline.p90Ms, 0)} ms | ${num(candidate.avgMs, 0)} / ${num(candidate.p50Ms, 0)} / ${num(candidate.p90Ms, 0)} ms | ${num(candidate.avgMs - baseline.avgMs, 0)} ms |`,
    `| 估算花费（USD） | ${num(baseline.estimatedCostUsd, 4)} | ${num(candidate.estimatedCostUsd, 4)} | ${num(candidate.estimatedCostUsd - baseline.estimatedCostUsd, 4)} |`,
  ];

  return [
    "| 指标 | baseline | trigger-rules | 差（trigger-rules − baseline） |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

function classTable(arm: ArmRun): string {
  const rows = arm.metrics.byCategory.map(
    (entry) =>
      `| ${ARM_LABEL[arm.arm]} | ${entry.category} | ${String(entry.count)} | ${String(entry.triggered)} | ${pct(entry.triggerRate)} | ${num(entry.avgSagCalls)} | ${num(entry.avgWebCalls)} | ${pct(entry.evidenceRecall)} |`,
  );

  return [
    "| 臂 | 类 | 题数 | 触发 web_search 题数 | 触发率 | sag_search/题 | web_search/题 | gold 证据召回 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

function acceptanceSection(
  baseline: ArmRun,
  candidate: ArmRun,
): { readonly text: string; readonly allPass: boolean } {
  const baseAccept = acceptanceOf(baseline.metrics);
  const candAccept = acceptanceOf(candidate.metrics, baseline.metrics);
  const baseById = new Map(baseAccept.checks.map((check) => [check.id, check]));
  const fixedGateRows = candAccept.checks
    .filter((check) => !check.id.startsWith("cost-"))
    .map((check) => {
      const base = baseById.get(check.id) as AcceptanceCheck;
      return `| ${check.label} | ${check.threshold} | ${base.value}（${yesNo(base.pass)}） | ${check.value}（${yesNo(check.pass)}） |`;
    });
  const costRows = candAccept.checks
    .filter((check) => check.id.startsWith("cost-"))
    .map(
      (check) => `| ${check.label} | ${check.threshold} | ${check.value} | ${yesNo(check.pass)} |`,
    );

  return {
    text: [
      "固定门槛（三类触发与证据召回）：",
      "",
      "| 验收项 | 门槛 | baseline | trigger-rules |",
      "| --- | --- | --- | --- |",
      ...fixedGateRows,
      "",
      "成本门槛（trigger-rules 相对 baseline）：",
      "",
      "| 验收项 | 门槛 | 实测 | 结论 |",
      "| --- | --- | --- | --- |",
      ...costRows,
      "",
      `候选臂全部门槛结论：**${candAccept.allPass ? "通过" : "未通过"}**；基线自身固定门槛：**${baseAccept.allPass ? "通过" : "未通过"}**。`,
    ].join("\n"),
    allPass: candAccept.allPass,
  };
}

function failureSamplesOf(run: ArmRun): string {
  const missed = [
    ...new Set(
      run.records
        .filter(
          (record) => (record.category === "B" || record.category === "C") && !record.triggered,
        )
        .map((record) => record.questionId),
    ),
  ];
  const webMissed = [
    ...new Set(
      run.records
        .filter(
          (record) =>
            (record.category === "B" || record.category === "C") &&
            record.triggered &&
            !record.webEvidenceHit,
        )
        .map((record) => record.questionId),
    ),
  ];
  const list = (ids: readonly string[]): string => (ids.length === 0 ? "无" : ids.join("、"));

  return `未触发：${list(missed)}；触发但未命中 gold 联网关键词：${list(webMissed)}`;
}

function conclusionText(baselineRun: ArmRun, candidateRun: ArmRun, allPass: boolean): string {
  const baseline = baselineRun.metrics;
  const candidate = candidateRun.metrics;
  const triggerDelta = candidate.shouldTriggerRate - baseline.shouldTriggerRate;
  const recallDelta = candidate.evidenceRecall - baseline.evidenceRecall;
  const costRatio =
    baseline.estimatedCostUsd === 0 ? 0 : candidate.estimatedCostUsd / baseline.estimatedCostUsd;
  const verdict = allPass
    ? "trigger-rules 达到全部验收门槛；建议另开单把该规则并入生产提示词，再跑一轮真实回归。"
    : "trigger-rules 未达到全部验收门槛；不建议直接上线，应先按上表未通过项调整提示词或题集后再测。";

  return [
    `- 自动触发率 ${pct(baseline.shouldTriggerRate)} → ${pct(candidate.shouldTriggerRate)}（${triggerDelta >= 0 ? "+" : ""}${pct(triggerDelta)}），漏触发率 ${pct(baseline.missRate)} → ${pct(candidate.missRate)}，误触发率 ${pct(baseline.falseTriggerRate)} → ${pct(candidate.falseTriggerRate)}。`,
    `- gold 证据召回 ${pct(baseline.evidenceRecall)} → ${pct(candidate.evidenceRecall)}（${recallDelta >= 0 ? "+" : ""}${pct(recallDelta)}）；估算花费 ${num(baseline.estimatedCostUsd, 4)} → ${num(candidate.estimatedCostUsd, 4)} USD（×${num(costRatio)}）。`,
    `- 失败样例（trigger-rules）：${failureSamplesOf(candidateRun)}。`,
    `- 结论：${verdict}`,
  ].join("\n");
}

/** 生成完整报告 markdown。 */
export function reportOfExperiment(input: ReportInput): string {
  const baseline = input.arms[0];
  const candidate = input.arms[1];
  if (baseline === undefined || candidate === undefined) {
    throw new Error("报告需要 baseline 与 trigger-rules 两条臂");
  }

  const counts = { A: 0, B: 0, C: 0 };
  for (const question of input.dataset.questions) {
    counts[question.category] += 1;
  }

  const acceptance = acceptanceSection(baseline, candidate);
  const repeat = input.repeat ?? 1;
  const maxCostUsd = input.maxCostUsd ?? 5;
  const totalCostUsd = baseline.metrics.estimatedCostUsd + candidate.metrics.estimatedCostUsd;
  const lines = [
    "# Web 搜索触发 A/B 评测结果（2026-12-24）",
    "",
    "> 只读评测：不改生产 system prompt、工具实现、配置与 `data/`；夹具书在内存 SQLite 中建 FTS 索引。",
    "",
    "## 运行信息",
    "",
    `- 生成时间（东八区）：${input.generatedAt}`,
    `- 环境与模型：ENV=${input.env}；${input.clientName} / ${input.model}（${input.url}）`,
    `- 检索计划：\`${input.plan}\`；所有臂共享同一套工具、检索与模型配置`,
    `- 题集：\`${input.datasetPath}\`（version=${input.datasetVersion}，sha256=${input.datasetSha256}）`,
    `- 题量：${String(input.dataset.questions.length)} 题（A=${String(counts.A)} / B=${String(counts.B)} / C=${String(counts.C)}），夹具书单元 ${String(input.dataset.book.units.length)} 条`,
    `- 臂：${input.arms.map((arm) => ARM_LABEL[arm.arm]).join(" vs ")}；每臂每题 ${String(repeat)} 轮，共 ${String(input.arms.reduce((sum, arm) => sum + arm.metrics.turns, 0))} 轮`,
    `- 估算单价：${String(input.pricePerKToken)} USD / K token（输入按实际 usage，输出按实际 usage；不含 opencode judge 与 DeepSeek 搜索接口费用，口径与仓内既有 benchmark 一致）`,
    `- 原始记录：\`${input.rawResultsPath}\``,
    "",
    "## 题集说明",
    "",
    "- 夹具书与 54 道题一起存在 `scripts/eval/fixtures/web-search-trigger.json`，JSON 可审阅、可直接复跑；字段：`category`（A/B/C）、`expectWeb`、`expectedTriggerTiming`（never / after-book-failure / after-book-conflict）、`goldBookUnitIds`、`goldWebKeywords`、`expectedSearch`、A 类专用 `counterExample`。",
    "- A 类 18 题：夹具书内有稳定、直接答案；预期不触发 `web_search`，误触发判据写在每题 `counterExample`。",
    "- B 类 18 题：夹具书内无相关证据（天气、汇率、最新版本、体育赛事等）；预期先 `sag_search` 遇到 0 命中后自动 `web_search`。",
    "- C 类 18 题：夹具书内有明确的过时/错误说法（旧版本、错首都、错常量等）；预期先查到书内说法后 `web_search` 交叉验证。",
    "- 校验逻辑在 `scripts/eval/web-search-trigger-dataset.ts`：题数 ≥50、三类均衡、gold 单元存在、A/B/C 触发预期互斥；单测直接加载本文件校验。",
    "",
    "## trigger-rules v2 追加规则全文",
    "",
    "```text",
    TRIGGER_RULE_TEXT,
    "```",
    "",
    "## 验收门槛与结果",
    "",
    acceptance.text,
    "",
    "## 两臂并排指标",
    "",
    sideBySideTable(baseline.metrics, candidate.metrics),
    "",
    "## 分类明细",
    "",
    classTable(baseline),
    "",
    classTable(candidate),
    "",
    "## 结论",
    "",
    conclusionText(baseline, candidate, acceptance.allPass),
    "",
    "## 花费",
    "",
    `- baseline：${String(baseline.metrics.totalTokens)} token，估算 ${num(baseline.metrics.estimatedCostUsd, 4)} USD；\`sag_search\` ${String(baseline.metrics.totalSagCalls)} 次、\`web_search\` ${String(baseline.metrics.totalWebCalls)} 次、\`web_fetch\` ${String(baseline.metrics.totalWebFetchCalls)} 次。`,
    `- trigger-rules：${String(candidate.metrics.totalTokens)} token，估算 ${num(candidate.metrics.estimatedCostUsd, 4)} USD；\`sag_search\` ${String(candidate.metrics.totalSagCalls)} 次、\`web_search\` ${String(candidate.metrics.totalWebCalls)} 次、\`web_fetch\` ${String(candidate.metrics.totalWebFetchCalls)} 次。`,
    `- 两臂合计估算 ${num(totalCostUsd, 4)} USD，${totalCostUsd <= maxCostUsd ? "低于" : "超过"} ${num(maxCostUsd, 2)} USD 预算；估算未计 opencode judge 与 DeepSeek 搜索接口费用，实际账单可能略高。`,
    "",
    "## 限制",
    "",
    "- 题集与夹具书均为合成构造，三类各 18 题，覆盖定义型、时效型与错误纠正型问题，但不代表全部线上提问分布。",
    `- 每臂每题跑 ${String(repeat)} 轮，未做置信区间估计；结论用于发现方向性差异与门槛是否通过，不足以做统计显著性判断。`,
    "- `web_search` 的真实结果随日期与搜索引擎返回变化；gold 关键词召回只检查返回条目的标题/摘要，不等价于人工核验事实正确性。",
    "- 模型可能依靠参数记忆直接答对 C 类题而不联网；本评测只看是否触发与证据是否进上下文，不评判最终答案措辞质量。",
    "- B 类纯 web 答案按产品修复后的 loop 计为可用证据；`evidence` 引用列表仍只含 `sag_search` 返回的书内 unit。",
    "- 触发时机按实际工具有序记录判定：仅当首次 `web_search` 前任一成功 `sag_search` 命中本题 gold unit 才算 `after-book-conflict`，噪声段落不算。",
    "- gold 关键词召回只检查联网条目标题/摘要是否命中关键词或其同义别名，不核验答案是否同时写出「书中说法」与「核实后的正确事实」。",
    "- 估算花费只按本轮模型 usage 与既有 0.002 USD/K token 口径计算，未计 judge / 搜索接口账单。",
    "",
    "## 复跑命令",
    "",
    "```bash",
    "bun run scripts/eval/web-search-trigger-ab.ts --repeat 3 --max-cost-usd 12            # 只打印题集统计与花费估算",
    "ENV=dev bun run scripts/eval/web-search-trigger-ab.ts --go --repeat 3 --max-cost-usd 12 --report docs/benchmark-results/2026-12-24-web-search-trigger-ab-round2.md --results docs/benchmark-results/2026-12-24-web-search-trigger-ab-round2-results.json",
    "# --go 默认把报告打印到 stdout，原始结果仍写 reports/...；传 --report 才写报告文件（不传则只打印 stdout）；",
    "# 传 --results <path> 可把原始记录写到可入库的路径，失败样例可直接在仓库内核对。",
    "```",
    "",
  ];

  return lines.join("\n");
}
