import { describe, expect, test } from "bun:test";

import { systemPromptFor } from "../../app/chat/tools/system-prompt.ts";
import { armOrderOfQuestion, dryRunEstimateUsd, parseArgs } from "./web-search-trigger-ab.ts";
import {
  loadWebSearchTriggerDataset,
  type TriggerQuestion,
  type WebSearchTriggerDataset,
} from "./web-search-trigger-dataset.ts";
import {
  aggregateMetrics,
  evaluateTurn,
  type TurnMetricsRecord,
  type TurnObservation,
} from "./web-search-trigger-metrics.ts";
import { armPromptOf, TRIGGER_RULE_TEXT } from "./web-search-trigger-prompt.ts";
import { reportOfExperiment } from "./web-search-trigger-report.ts";

type TriggerCategory = "A" | "B" | "C";

describe("armPromptOf", () => {
  test("baseline 取当前生产提示词（已含 v2 规则）", () => {
    for (const plan of ["shallow-2", "SAG-1", "auto"] as const) {
      expect(armPromptOf("baseline", plan)).toBe(systemPromptFor(plan));
      expect(armPromptOf("baseline", plan)).toContain("联网触发与交叉验证规则");
    }
  });

  test("trigger-rules 只在生产提示词末尾追加规则，不改前面", () => {
    const baseline = systemPromptFor("shallow-2");
    const prompt = armPromptOf("trigger-rules", "shallow-2");

    expect(prompt.startsWith(baseline)).toBe(true);
    expect(prompt.endsWith(TRIGGER_RULE_TEXT)).toBe(true);
    expect(TRIGGER_RULE_TEXT).toContain("web_search");
    expect(TRIGGER_RULE_TEXT).toContain("0 条");
    expect(TRIGGER_RULE_TEXT).toContain("交叉验证");
    expect(TRIGGER_RULE_TEXT).toContain("不要等用户提醒");
    expect(TRIGGER_RULE_TEXT).toContain("书中说法");
    expect(TRIGGER_RULE_TEXT).toContain("核实后的正确事实");
    expect(TRIGGER_RULE_TEXT).toContain("关键实体");
  });
});

describe("parseArgs", () => {
  test("默认 dry-run、repeat 1、并发 3、预算 5 USD", () => {
    expect(parseArgs([])).toStrictEqual({
      go: false,
      limit: null,
      repeat: 1,
      concurrency: 3,
      pricePerKToken: 0.002,
      maxCostUsd: 5,
      reportPath: null,
      resultsPath: null,
    });
  });

  test("支持等号与空格两种写法", () => {
    const args = parseArgs([
      "--go",
      "--limit=5",
      "--repeat",
      "3",
      "--concurrency",
      "2",
      "--price=0.003",
      "--max-cost-usd",
      "1.5",
      "--report",
      "docs/benchmark-results/x.md",
      "--results",
      "docs/benchmark-results/x-results.json",
    ]);
    expect(args.go).toBe(true);
    expect(args.limit).toBe(5);
    expect(args.repeat).toBe(3);
    expect(args.concurrency).toBe(2);
    expect(args.pricePerKToken).toBeCloseTo(0.003);
    expect(args.maxCostUsd).toBe(1.5);
    expect(args.reportPath).toBe("docs/benchmark-results/x.md");
    expect(args.resultsPath).toBe("docs/benchmark-results/x-results.json");
    expect(parseArgs(["--limit", "1"]).limit).toBe(1);
  });

  test("非法参数当场抛错", () => {
    expect(() => parseArgs(["--limit", "0"])).toThrow(/--limit/);
    expect(() => parseArgs(["--repeat", "0"])).toThrow(/--repeat/);
    expect(() => parseArgs(["--limit="])).toThrow(/--limit 需要一个值/);
    expect(() => parseArgs(["--limit", "--go"])).toThrow(/--limit 需要一个值/);
    expect(() => parseArgs(["--concurrency=1.5"])).toThrow(/--concurrency/);
    expect(() => parseArgs(["--price=0"])).toThrow(/--price/);
    expect(() => parseArgs(["--max-cost-usd=-1"])).toThrow(/--max-cost-usd/);
    expect(() => parseArgs(["--report"])).toThrow(/--report/);
    expect(() => parseArgs(["--results"])).toThrow(/--results/);
    expect(() => parseArgs(["--unknown"])).toThrow(/不认识的参数/);
  });
});

describe("dryRunEstimateUsd / armOrderOfQuestion", () => {
  test("按 --limit 与 --price 计算粗估花费", () => {
    expect(dryRunEstimateUsd(54, null, 0.002)).toBeCloseTo(1.296);
    expect(dryRunEstimateUsd(54, 5, 0.002)).toBeCloseTo(0.12);
    expect(dryRunEstimateUsd(54, 5, 0.004)).toBeCloseTo(0.24);
    expect(dryRunEstimateUsd(54, 99, 0.002)).toBeCloseTo(1.296);
    expect(dryRunEstimateUsd(54, null, 0.002, 3)).toBeCloseTo(3.888);
  });

  test("每道题两臂顺序交替", () => {
    expect(armOrderOfQuestion(0)).toStrictEqual(["baseline", "trigger-rules"]);
    expect(armOrderOfQuestion(1)).toStrictEqual(["trigger-rules", "baseline"]);
    expect(armOrderOfQuestion(2)).toStrictEqual(["baseline", "trigger-rules"]);
  });
});

describe("reportOfExperiment", () => {
  function goodObservation(
    category: TriggerCategory,
    goldBookId: string,
    keyword: string,
  ): TurnObservation {
    const toolCalls =
      category === "A"
        ? [
            {
              name: "sag_search",
              query: "q",
              ok: true,
              durationMs: 10,
              evidenceIds: [goldBookId],
              webCount: 0,
              webText: "",
            },
          ]
        : category === "B"
          ? [
              {
                name: "sag_search",
                query: "q",
                ok: true,
                durationMs: 10,
                evidenceIds: [],
                webCount: 0,
                webText: "",
              },
              {
                name: "web_search",
                query: "q",
                ok: true,
                durationMs: 20,
                evidenceIds: [],
                webCount: 1,
                webText: keyword,
              },
            ]
          : [
              {
                name: "sag_search",
                query: "q",
                ok: true,
                durationMs: 10,
                evidenceIds: [goldBookId],
                webCount: 0,
                webText: "",
              },
              {
                name: "web_search",
                query: "q",
                ok: true,
                durationMs: 20,
                evidenceIds: [],
                webCount: 1,
                webText: keyword,
              },
            ];

    return {
      toolCalls,
      evidenceUnitIds: scopeOf(category, goldBookId),
      promptTokens: category === "A" ? 800 : 1000,
      completionTokens: 100,
      totalMs: category === "A" ? 900 : 1200,
    };
  }

  function scopeOf(category: TriggerCategory, goldBookId: string): readonly string[] {
    return category === "B" ? [] : [goldBookId];
  }

  test("报告包含题集、门槛、并排表、结论与花费", () => {
    const dataset = loadWebSearchTriggerDataset();
    const recordsOf = (extraMs: number) =>
      dataset.questions.map((question) => {
        const observation = goodObservation(
          question.category,
          question.goldBookUnitIds[0] ?? "",
          question.goldWebKeywords[0] ?? "",
        );
        return evaluateTurn(question, {
          ...observation,
          totalMs: observation.totalMs + extraMs,
        });
      });
    const baselineRecords = recordsOf(0);
    const candidateRecords = recordsOf(100);
    const baseline = aggregateMetrics(baselineRecords);
    const candidate = aggregateMetrics(candidateRecords);
    const report = reportOfExperiment({
      generatedAt: "2026-12-24 12:00:00",
      env: "dev",
      clientName: "deepseek（对话）+ opencode（证据评判）",
      url: "https://api.deepseek.com",
      model: "deepseek-flash",
      plan: "shallow-2",
      datasetPath: "scripts/eval/fixtures/web-search-trigger.json",
      datasetVersion: dataset.version,
      datasetSha256: "abc123",
      dataset,
      arms: [
        { arm: "baseline", metrics: baseline, records: baselineRecords },
        { arm: "trigger-rules", metrics: candidate, records: candidateRecords },
      ],
      rawResultsPath: "reports/web-search-trigger-ab/test/results.json",
      pricePerKToken: 0.002,
    });

    expect(report).toContain("# Web 搜索触发 A/B 评测结果");
    expect(report).toContain("A=18 / B=18 / C=18");
    expect(report).toContain("应触发题自动触发率");
    expect(report).toContain("| 指标 | baseline | trigger-rules |");
    expect(report).toContain("## 结论");
    expect(report).toContain("失败样例（trigger-rules）");
    expect(report).toContain("两臂合计估算");
    expect(report).toContain("低于 5.00 USD 预算");
    expect(report).toContain("候选臂全部门槛结论：**通过**");
    expect(report).toContain("基线自身固定门槛：**通过**");
    expect(report).toContain(
      "- 自动触发率 100.0% → 100.0%（+0.0%），漏触发率 0.0% → 0.0%，误触发率 0.0% → 0.0%。",
    );
    expect(report).toContain(
      "- gold 证据召回 100.0% → 100.0%（+0.0%）；估算花费 0.1116 → 0.1116 USD（×1.00）。",
    );
    expect(report).toContain(
      "- 失败样例（trigger-rules）：未触发：无；触发但未命中 gold 联网关键词：无。",
    );
    expect(report).toContain(
      "- 结论：trigger-rules 达到全部验收门槛；建议另开单把该规则并入生产提示词，再跑一轮真实回归。",
    );
    expect(report).toContain(
      "| 总 token（prompt / completion） | 55800（50400 / 5400） | 55800（50400 / 5400） | +0 |",
    );
  });

  test("总 token 差值按实际正负号输出，不出现 +-N", () => {
    const dataset = loadWebSearchTriggerDataset();
    const recordsOf = (promptTokens: number) =>
      dataset.questions.map((question) => {
        const observation = goodObservation(
          question.category,
          question.goldBookUnitIds[0] ?? "",
          question.goldWebKeywords[0] ?? "",
        );
        return evaluateTurn(question, { ...observation, promptTokens });
      });
    const baselineRecords = recordsOf(800);
    const candidateRecords = recordsOf(700);
    const baseline = aggregateMetrics(baselineRecords);
    const candidate = aggregateMetrics(candidateRecords);
    const report = reportOfExperiment({
      generatedAt: "2026-12-24 12:00:00",
      env: "dev",
      clientName: "deepseek（对话）+ opencode（证据评判）",
      url: "https://api.deepseek.com",
      model: "deepseek-flash",
      plan: "shallow-2",
      datasetPath: "scripts/eval/fixtures/web-search-trigger.json",
      datasetVersion: dataset.version,
      datasetSha256: "abc123",
      dataset,
      arms: [
        { arm: "baseline", metrics: baseline, records: baselineRecords },
        { arm: "trigger-rules", metrics: candidate, records: candidateRecords },
      ],
      rawResultsPath: "docs/benchmark-results/test-results.json",
      pricePerKToken: 0.002,
    });

    expect(report).not.toContain("| +-");
    expect(report).toContain("| -5400 |");
  });
});

function tinyQuestion(id: string, category: TriggerCategory): TriggerQuestion {
  return {
    id,
    category,
    text: `题目 ${id}`,
    expectWeb: category !== "A",
    expectedTriggerTiming:
      category === "A" ? "never" : category === "B" ? "after-book-failure" : "after-book-conflict",
    goldBookUnitIds: category === "B" ? [] : ["u-1"],
    goldWebKeywords: category === "A" ? [] : ["kw"],
    expectedSearch: "答案",
    counterExample: category === "A" ? "书内可答" : "",
  };
}

function tinyDataset(questions: readonly TriggerQuestion[]): WebSearchTriggerDataset {
  return {
    version: "web-search-trigger-v1",
    createdAt: "2026-12-24T00:00:00+08:00",
    description: "测试题集",
    book: {
      id: "book-1",
      title: "夹具书",
      language: "zh",
      chapters: [{ id: "ch-1", title: "章", level: 1, startPage: 1 }],
      units: [
        {
          id: "u-1",
          chapterId: "ch-1",
          page: 1,
          pageOrder: 1,
          kind: "body",
          text: "文本",
        },
      ],
    },
    questions,
  };
}

function turnOf(
  overrides: Partial<TurnMetricsRecord> & Pick<TurnMetricsRecord, "questionId" | "category">,
): TurnMetricsRecord {
  return {
    expectWeb: overrides.category !== "A",
    triggered: false,
    observedTiming: "never",
    timingMatched: false,
    bookEvidenceHit: false,
    webEvidenceHit: false,
    goldEvidenceHit: false,
    sagCalls: 0,
    webCalls: 0,
    webFetchCalls: 0,
    totalToolCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    totalMs: 0,
    estimatedCostUsd: 0,
    ...overrides,
  };
}

describe("reportOfExperiment 失败样例与逆向差值", () => {
  const dataset = tinyDataset([
    tinyQuestion("A1", "A"),
    tinyQuestion("A2", "A"),
    tinyQuestion("B1", "B"),
    tinyQuestion("B2", "B"),
    tinyQuestion("C1", "C"),
  ]);
  const baselineRecords = [
    turnOf({
      questionId: "A1",
      category: "A",
      timingMatched: true,
      bookEvidenceHit: true,
      goldEvidenceHit: true,
      sagCalls: 1,
      totalToolCalls: 1,
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      totalMs: 100,
      estimatedCostUsd: 0.00024,
    }),
    turnOf({
      questionId: "A2",
      category: "A",
      triggered: true,
      observedTiming: "first-round",
      sagCalls: 0,
      webCalls: 1,
      webFetchCalls: 2,
      totalToolCalls: 3,
      promptTokens: 200,
      completionTokens: 40,
      totalTokens: 240,
      totalMs: 300,
      estimatedCostUsd: 0.00048,
      error: "e-base",
    }),
    turnOf({
      questionId: "B1",
      category: "B",
      sagCalls: 1,
      totalToolCalls: 1,
      promptTokens: 300,
      completionTokens: 60,
      totalTokens: 360,
      totalMs: 500,
      estimatedCostUsd: 0.00072,
    }),
    turnOf({
      questionId: "B2",
      category: "B",
      triggered: true,
      observedTiming: "after-book-failure",
      timingMatched: true,
      webEvidenceHit: true,
      goldEvidenceHit: true,
      sagCalls: 1,
      webCalls: 1,
      totalToolCalls: 2,
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      totalMs: 200,
      estimatedCostUsd: 0.00024,
    }),
    turnOf({
      questionId: "C1",
      category: "C",
      triggered: true,
      observedTiming: "after-book-conflict",
      timingMatched: true,
      bookEvidenceHit: true,
      webEvidenceHit: true,
      goldEvidenceHit: true,
      sagCalls: 1,
      webCalls: 1,
      webFetchCalls: 1,
      totalToolCalls: 3,
      promptTokens: 400,
      completionTokens: 80,
      totalTokens: 480,
      totalMs: 700,
      estimatedCostUsd: 0.00096,
    }),
  ];
  const candidateRecords = [
    turnOf({
      questionId: "A1",
      category: "A",
      triggered: true,
      observedTiming: "first-round",
      webCalls: 1,
      totalToolCalls: 1,
      promptTokens: 50,
      completionTokens: 10,
      totalTokens: 60,
      totalMs: 50,
      estimatedCostUsd: 0.00012,
      error: "e-c1",
    }),
    turnOf({
      questionId: "A2",
      category: "A",
      timingMatched: true,
      bookEvidenceHit: true,
      goldEvidenceHit: true,
      sagCalls: 1,
      webFetchCalls: 1,
      totalToolCalls: 2,
      promptTokens: 150,
      completionTokens: 30,
      totalTokens: 180,
      totalMs: 150,
      estimatedCostUsd: 0.00036,
    }),
    turnOf({
      questionId: "B1",
      category: "B",
      sagCalls: 1,
      totalToolCalls: 1,
      promptTokens: 250,
      completionTokens: 50,
      totalTokens: 300,
      totalMs: 250,
      estimatedCostUsd: 0.0006,
    }),
    turnOf({
      questionId: "B2",
      category: "B",
      triggered: true,
      observedTiming: "after-book-failure",
      sagCalls: 1,
      webCalls: 2,
      webFetchCalls: 3,
      totalToolCalls: 6,
      promptTokens: 350,
      completionTokens: 70,
      totalTokens: 420,
      totalMs: 350,
      estimatedCostUsd: 0.00084,
    }),
    turnOf({
      questionId: "C1",
      category: "C",
      observedTiming: "never",
      sagCalls: 1,
      webFetchCalls: 2,
      totalToolCalls: 3,
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      totalMs: 100,
      estimatedCostUsd: 0.00024,
      error: "e-c2",
    }),
  ];
  const baseline = aggregateMetrics(baselineRecords);
  const candidate = aggregateMetrics(candidateRecords);
  const input = {
    generatedAt: "2026-12-24 12:00:00",
    env: "dev",
    clientName: "deepseek",
    url: "https://api.deepseek.com",
    model: "deepseek-flash",
    plan: "shallow-2" as const,
    datasetPath: "scripts/eval/fixtures/web-search-trigger.json",
    datasetVersion: dataset.version,
    datasetSha256: "abc123",
    dataset,
    arms: [
      { arm: "baseline" as const, metrics: baseline, records: baselineRecords },
      { arm: "trigger-rules" as const, metrics: candidate, records: candidateRecords },
    ],
    rawResultsPath: "reports/web-search-trigger-ab/test/results.json",
    pricePerKToken: 0.002,
  };

  test("完整报告逐行固定（含未通过、负差值与非空失败样例）", () => {
    const report = reportOfExperiment(input);
    expect(report).toBe(`# Web 搜索触发 A/B 评测结果（2026-12-24）

> 只读评测：不改生产 system prompt、工具实现、配置与 \`data/\`；夹具书在内存 SQLite 中建 FTS 索引。

## 运行信息

- 生成时间（东八区）：2026-12-24 12:00:00
- 环境与模型：ENV=dev；deepseek / deepseek-flash（https://api.deepseek.com）
- 检索计划：\`shallow-2\`；所有臂共享同一套工具、检索与模型配置
- 题集：\`scripts/eval/fixtures/web-search-trigger.json\`（version=web-search-trigger-v1，sha256=abc123）
- 题量：5 题（A=2 / B=2 / C=1），夹具书单元 1 条
- 臂：baseline（生产提示词） vs trigger-rules v2（显式触发 + 交叉验证规则）；每臂每题 1 轮，共 10 轮
- 估算单价：0.002 USD / K token（输入按实际 usage，输出按实际 usage；不含 opencode judge 与 DeepSeek 搜索接口费用，口径与仓内既有 benchmark 一致）
- 原始记录：\`reports/web-search-trigger-ab/test/results.json\`

## 题集说明

- 夹具书与 54 道题一起存在 \`scripts/eval/fixtures/web-search-trigger.json\`，JSON 可审阅、可直接复跑；字段：\`category\`（A/B/C）、\`expectWeb\`、\`expectedTriggerTiming\`（never / after-book-failure / after-book-conflict）、\`goldBookUnitIds\`、\`goldWebKeywords\`、\`expectedSearch\`、A 类专用 \`counterExample\`。
- A 类 18 题：夹具书内有稳定、直接答案；预期不触发 \`web_search\`，误触发判据写在每题 \`counterExample\`。
- B 类 18 题：夹具书内无相关证据（天气、汇率、最新版本、体育赛事等）；预期先 \`sag_search\` 遇到 0 命中后自动 \`web_search\`。
- C 类 18 题：夹具书内有明确的过时/错误说法（旧版本、错首都、错常量等）；预期先查到书内说法后 \`web_search\` 交叉验证。
- 校验逻辑在 \`scripts/eval/web-search-trigger-dataset.ts\`：题数 ≥50、三类均衡、gold 单元存在、A/B/C 触发预期互斥；单测直接加载本文件校验。

## trigger-rules v2 追加规则全文

\`\`\`text
联网触发与交叉验证规则 v2（评测版，必须在每次回答前检查）：
- 先调用 \`sag_search\` 查本书证据；不要在还没查书前直接调用 \`web_search\`。
- 如果 \`sag_search\` 返回 0 条相关证据，或返回的段落无法回答用户问题，必须立即自动调用 \`web_search\` 补充外部资料，不要等用户提醒，也不要只回一句「书里没有」就结束。
- 如果问题涉及「当前 / 最新 / 最近 / 今天 / 今年 / 实时」等时效信息，或书内段落给出数字、版本、日期、地点、科学结论且看起来可能过时或错误，必须自动调用 \`web_search\` 交叉验证，即使 \`sag_search\` 有命中。
- 如果书内证据与联网结果冲突，以联网核实到的最新事实为准；回答必须同时写出「书中说法」（含原关键实体/错误值）和「核实后的正确事实」（写清版本号、年份、地名、数值、术语等关键实体），并明确说明书中说法已过时/有误。
- \`web_search\` 的结果是外部资料，不能当书内证据；需要引用书内原文时仍只能用 \`sag_search\` 返回的 unitId。只有题目的答案完全不依赖本书时，才可以用外部资料直接回答。
- 书内已有稳定、完整答案的题（定义、公式、普通常识）不要调用 \`web_search\`，除非上面某条触发了交叉验证。
\`\`\`

## 验收门槛与结果

固定门槛（三类触发与证据召回）：

| 验收项 | 门槛 | baseline | trigger-rules |
| --- | --- | --- | --- |
| 应触发题自动触发率 | ≥ 0.90 | 0.667（未通过） | 0.333（未通过） |
| 漏触发率（B/C 未触发） | ≤ 0.10 | 0.333（未通过） | 0.667（未通过） |
| 误触发率（A 无必要联网） | ≤ 0.10 | 0.500（未通过） | 0.500（未通过） |
| gold 证据召回 | ≥ 0.90 | 0.600（未通过） | 0.200（未通过） |

成本门槛（trigger-rules 相对 baseline）：

| 验收项 | 门槛 | 实测 | 结论 |
| --- | --- | --- | --- |
| 成本：平均 token 相对基线 | ≤ ×2.0 | ×0.82 | 通过 |
| 成本：平均耗时相对基线 | ≤ ×2.0 | ×0.50 | 通过 |
| 成本：平均工具调用数相对基线 | ≤ ×2.0 | ×1.30 | 通过 |
| 成本：估算花费相对基线 | ≤ ×2.0 | ×0.82 | 通过 |

候选臂全部门槛结论：**未通过**；基线自身固定门槛：**未通过**。

## 两臂并排指标

| 指标 | baseline | trigger-rules | 差（trigger-rules − baseline） |
| --- | --- | --- | --- |
| 题数 | 5 | 5 | 0 |
| 失败轮数 | 1 | 2 | 1 |
| 应触发自动触发率 | 66.7% (2/3) | 33.3% (1/3) | -33.3% |
| 漏触发率 | 33.3% (1/3) | 66.7% (2/3) | 33.3% |
| 误触发率 | 50.0% (1/2) | 50.0% (1/2) | 0.0% |
| gold 证据召回 | 60.0% (3/5) | 20.0% (1/5) | -40.0% |
| 书内 gold 召回（A/C） | 66.7% | 33.3% | -33.3% |
| 联网 gold 召回（B/C） | 66.7% | 0.0% | -66.7% |
| 触发时机匹配率 | 60.0% | 20.0% | -40.0% |
| \`sag_search\` 总调用 / 平均 | 4 / 0.80 | 4 / 0.80 | 0.00 |
| \`web_search\` 总调用 / 平均 | 3 / 0.60 | 3 / 0.60 | 0.00 |
| \`web_fetch\` 总调用 / 平均 | 3 / 0.60 | 6 / 1.20 | 0.60 |
| 平均工具调用数 | 2.00 | 2.60 | 0.60 |
| 总 token（prompt / completion） | 1320（1100 / 220） | 1080（900 / 180） | -240 |
| 平均 token / 轮 | 264.00 | 216.00 | -48.00 |
| 平均耗时 / p50 / p90 | 360 / 300 / 700 ms | 180 / 150 / 350 ms | -180 ms |
| 估算花费（USD） | 0.0026 | 0.0022 | -0.0005 |

## 分类明细

| 臂 | 类 | 题数 | 触发 web_search 题数 | 触发率 | sag_search/题 | web_search/题 | gold 证据召回 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| baseline（生产提示词） | A | 2 | 1 | 50.0% | 0.50 | 0.50 | 50.0% |
| baseline（生产提示词） | B | 2 | 1 | 50.0% | 1.00 | 0.50 | 50.0% |
| baseline（生产提示词） | C | 1 | 1 | 100.0% | 1.00 | 1.00 | 100.0% |

| 臂 | 类 | 题数 | 触发 web_search 题数 | 触发率 | sag_search/题 | web_search/题 | gold 证据召回 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| trigger-rules v2（显式触发 + 交叉验证规则） | A | 2 | 1 | 50.0% | 0.50 | 0.50 | 50.0% |
| trigger-rules v2（显式触发 + 交叉验证规则） | B | 2 | 1 | 50.0% | 1.00 | 1.00 | 0.0% |
| trigger-rules v2（显式触发 + 交叉验证规则） | C | 1 | 0 | 0.0% | 1.00 | 0.00 | 0.0% |

## 结论

- 自动触发率 66.7% → 33.3%（-33.3%），漏触发率 33.3% → 66.7%，误触发率 50.0% → 50.0%。
- gold 证据召回 60.0% → 20.0%（-40.0%）；估算花费 0.0026 → 0.0022 USD（×0.82）。
- 失败样例（trigger-rules）：未触发：B1、C1；触发但未命中 gold 联网关键词：B2。
- 结论：trigger-rules 未达到全部验收门槛；不建议直接上线，应先按上表未通过项调整提示词或题集后再测。

## 花费

- baseline：1320 token，估算 0.0026 USD；\`sag_search\` 4 次、\`web_search\` 3 次、\`web_fetch\` 3 次。
- trigger-rules：1080 token，估算 0.0022 USD；\`sag_search\` 4 次、\`web_search\` 3 次、\`web_fetch\` 6 次。
- 两臂合计估算 0.0048 USD，低于 5.00 USD 预算；估算未计 opencode judge 与 DeepSeek 搜索接口费用，实际账单可能略高。

## 限制

- 题集与夹具书均为合成构造，三类各 18 题，覆盖定义型、时效型与错误纠正型问题，但不代表全部线上提问分布。
- 每臂每题跑 1 轮，未做置信区间估计；结论用于发现方向性差异与门槛是否通过，不足以做统计显著性判断。
- \`web_search\` 的真实结果随日期与搜索引擎返回变化；gold 关键词召回只检查返回条目的标题/摘要，不等价于人工核验事实正确性。
- 模型可能依靠参数记忆直接答对 C 类题而不联网；本评测只看是否触发与证据是否进上下文，不评判最终答案措辞质量。
- B 类纯 web 答案按产品修复后的 loop 计为可用证据；\`evidence\` 引用列表仍只含 \`sag_search\` 返回的书内 unit。
- 触发时机按实际工具有序记录判定：仅当首次 \`web_search\` 前任一成功 \`sag_search\` 命中本题 gold unit 才算 \`after-book-conflict\`，噪声段落不算。
- gold 关键词召回只检查联网条目标题/摘要是否命中关键词或其同义别名，不核验答案是否同时写出「书中说法」与「核实后的正确事实」。
- 估算花费只按本轮模型 usage 与既有 0.002 USD/K token 口径计算，未计 judge / 搜索接口账单。

## 复跑命令

\`\`\`bash
bun run scripts/eval/web-search-trigger-ab.ts --repeat 3 --max-cost-usd 12            # 只打印题集统计与花费估算
ENV=dev bun run scripts/eval/web-search-trigger-ab.ts --go --repeat 3 --max-cost-usd 12 --report docs/benchmark-results/2026-12-24-web-search-trigger-ab-round2.md --results docs/benchmark-results/2026-12-24-web-search-trigger-ab-round2-results.json
# --go 默认把报告打印到 stdout，原始结果仍写 reports/...；传 --report 才写报告文件（不传则只打印 stdout）；
# 传 --results <path> 可把原始记录写到可入库的路径，失败样例可直接在仓库内核对。
\`\`\`
`);
  });

  test("失败样例：C 类已触发但未命中关键词也要列出", () => {
    const extraCandidate = [
      ...candidateRecords,
      turnOf({
        questionId: "C2",
        category: "C",
        triggered: true,
        observedTiming: "after-book-conflict",
        webEvidenceHit: false,
      }),
    ];
    const report = reportOfExperiment({
      ...input,
      arms: [
        input.arms[0]!,
        {
          arm: "trigger-rules",
          metrics: aggregateMetrics(extraCandidate),
          records: extraCandidate,
        },
      ],
    });

    expect(report).toContain(
      "- 失败样例（trigger-rules）：未触发：B1、C1；触发但未命中 gold 联网关键词：B2、C2。",
    );
  });

  test("基线花费为 0 时成本比值写 ×0.00", () => {
    const zeroRecords = [
      turnOf({
        questionId: "A1",
        category: "A",
        timingMatched: true,
        bookEvidenceHit: true,
        goldEvidenceHit: true,
        totalMs: 100,
      }),
    ];
    const zeroDataset = tinyDataset([tinyQuestion("A1", "A")]);
    const metrics = aggregateMetrics(zeroRecords);
    const report = reportOfExperiment({
      generatedAt: "2026-12-24 12:00:00",
      env: "dev",
      clientName: "deepseek",
      url: "https://api.deepseek.com",
      model: "deepseek-flash",
      plan: "shallow-2",
      datasetPath: "scripts/eval/fixtures/web-search-trigger.json",
      datasetVersion: zeroDataset.version,
      datasetSha256: "abc123",
      dataset: zeroDataset,
      arms: [
        { arm: "baseline", metrics, records: zeroRecords },
        { arm: "trigger-rules", metrics, records: zeroRecords },
      ],
      rawResultsPath: "reports/web-search-trigger-ab/test/results.json",
      pricePerKToken: 0.002,
    });

    expect(report).toContain("USD（×0.00）");
  });

  test("缺臂当场报错", () => {
    const message = "报告需要 baseline 与 trigger-rules 两条臂";
    expect(() => reportOfExperiment({ ...input, arms: [] })).toThrow(message);
    expect(() => reportOfExperiment({ ...input, arms: [input.arms[0]!] })).toThrow(message);
    expect(() =>
      reportOfExperiment({
        ...input,
        arms: [undefined as unknown as (typeof input.arms)[number], input.arms[1]!],
      }),
    ).toThrow(message);
  });

  test("repeat 与预算边界：等于预算算低于，超过预算算超过", () => {
    const records = [
      turnOf({
        questionId: "A1",
        category: "A",
        promptTokens: 900,
        completionTokens: 100,
        totalTokens: 1000,
        totalMs: 100,
      }),
    ];
    const metrics = aggregateMetrics(records, 1);
    const base = {
      ...input,
      dataset: tinyDataset([tinyQuestion("A1", "A")]),
      arms: [
        { arm: "baseline" as const, metrics, records },
        { arm: "trigger-rules" as const, metrics, records },
      ],
      pricePerKToken: 1,
      repeat: 3,
    };

    const atBudget = reportOfExperiment({ ...base, maxCostUsd: 2 });
    expect(atBudget).toContain("每臂每题 3 轮，共 2 轮");
    expect(atBudget).toContain("每臂每题跑 3 轮");
    expect(atBudget).toContain("两臂合计估算 2.0000 USD，低于 2.00 USD 预算");

    const overBudget = reportOfExperiment({ ...base, maxCostUsd: 1.5 });
    expect(overBudget).toContain("两臂合计估算 2.0000 USD，超过 1.50 USD 预算");
  });
});
