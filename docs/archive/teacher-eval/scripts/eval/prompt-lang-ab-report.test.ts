import { describe, expect, test } from "bun:test";

import {
  buildReport,
  DEFAULT_PRICE_PER_K_TOKEN,
  type RunRecord,
  summarizeArm,
} from "./prompt-lang-ab-report.ts";

function record(overrides: Partial<RunRecord>): RunRecord {
  return {
    side: "rewrite",
    sampleId: "rw-01",
    category: "temporal",
    arm: "zh",
    repeat: 1,
    gold: false,
    truth: 0.9,
    predicted: true,
    correct: false,
    durationMs: 100,
    error: null,
    timeout: false,
    attempts: 1,
    timedOutAttempts: 0,
    inputTokens: 100,
    outputTokens: 16,
    ...overrides,
  };
}

const BASE_INPUT = {
  generatedAt: "2026-12-23 23:59:00",
  env: "dev",
  clientName: "opencode",
  url: "https://opencode.ai",
  model: "jev-1.14",
  rewriteTimeoutMs: 3000,
  rewriteRetries: 0,
  sagTimeoutMs: 5000,
  sagRetries: 3,
  repeats: 3,
  concurrency: 4,
};

function inputOf(
  records: readonly RunRecord[],
  overrides: Partial<typeof BASE_INPUT & { readonly pricePerKToken: number }> = {},
) {
  return { ...BASE_INPUT, records, ...overrides };
}

function armRows(
  side: "rewrite" | "sag",
  arm: "zh" | "en",
  count: number,
  row: (index: number) => Partial<RunRecord>,
): RunRecord[] {
  return Array.from({ length: count }, (_, index) =>
    record({
      side,
      arm,
      sampleId: `${side}-${arm}-${String(index)}`,
      category: "necessary-fact",
      ...row(index),
    }),
  );
}

describe("summarizeArm", () => {
  test("统计准确率、误判率、漏判率、超时与耗时", () => {
    const records: RunRecord[] = [
      record({ sampleId: "s1", gold: false, truth: 0.1, predicted: false, correct: true }),
      record({
        sampleId: "s2",
        gold: true,
        truth: 0.8,
        predicted: true,
        correct: true,
        durationMs: 300,
        repeat: 2,
      }),
      record({
        sampleId: "s3",
        gold: false,
        truth: 0.7,
        predicted: true,
        correct: false,
        durationMs: 200,
        repeat: 3,
      }),
      record({
        sampleId: "s4",
        gold: true,
        truth: null,
        predicted: null,
        correct: null,
        error: "请求超过 3000ms 未响应",
        timeout: true,
        attempts: 4,
        timedOutAttempts: 4,
        inputTokens: 400,
        outputTokens: 64,
      }),
    ];
    const summary = summarizeArm(records, "rewrite", "zh");

    expect(summary.runs).toBe(4);
    expect(summary.samples).toBe(4);
    expect(summary.successes).toBe(3);
    expect(summary.failures).toBe(1);
    expect(summary.timeouts).toBe(1);
    expect(summary.correct).toBe(2);
    expect(summary.accuracy).toBeCloseTo(2 / 3, 5);
    expect(summary.accuracyAll).toBe(0.5);
    expect(summary.falsePositives).toBe(1);
    expect(summary.falsePositiveBase).toBe(2);
    expect(summary.falsePositiveRate).toBe(0.5);
    expect(summary.falseNegatives).toBe(0);
    expect(summary.falseNegativeBase).toBe(2);
    expect(summary.timeoutRate).toBe(0.25);
    expect(summary.failureRate).toBe(0.25);
    expect(summary.duration).toStrictEqual({ mean: 200, p50: 200, p90: 300 });
    expect(summary.attempts).toBe(7);
    expect(summary.timedOutAttempts).toBe(4);
    expect(summary.inputTokens).toBe(700);
    expect(summary.outputTokens).toBe(112);
    expect(summary.majorityCorrect).toBe(2);
    expect(summary.majorityBase).toBe(3);
  });

  test("空集合与平票多数不发生产出 rate", () => {
    const empty = summarizeArm([], "sag", "en");
    expect(empty.runs).toBe(0);
    expect(empty.accuracy).toBeNull();
    expect(empty.accuracyAll).toBeNull();
    expect(empty.falsePositiveRate).toBeNull();
    expect(empty.timeoutRate).toBeNull();
    expect(empty.majorityAccuracy).toBeNull();
    expect(empty.duration).toStrictEqual({ mean: 0, p50: 0, p90: 0 });

    const tie = summarizeArm(
      [
        record({
          side: "sag",
          arm: "en",
          sampleId: "x",
          predicted: true,
          gold: true,
          correct: true,
        }),
        record({
          side: "sag",
          arm: "en",
          sampleId: "x",
          predicted: false,
          gold: true,
          correct: false,
        }),
      ],
      "sag",
      "en",
    );
    expect(tie.majorityBase).toBe(0);
    expect(tie.majorityAccuracy).toBeNull();
  });

  test("多数票判定按样本聚合，不受非法预测干扰", () => {
    const summary = summarizeArm(
      [
        record({ sampleId: "a", repeat: 1, predicted: true, gold: true, correct: true }),
        record({ sampleId: "a", repeat: 2, predicted: true, gold: true, correct: true }),
        record({ sampleId: "a", repeat: 3, predicted: false, gold: true, correct: false }),
        record({ sampleId: "b", repeat: 1, predicted: null, error: "x" }),
        record({ sampleId: "b", repeat: 2, predicted: null, error: "x" }),
      ],
      "rewrite",
      "zh",
    );
    expect(summary.majorityCorrect).toBe(1);
    expect(summary.majorityBase).toBe(1);
    expect(summary.majorityAccuracy).toBe(1);
  });

  test("多数票按样本聚合：首条错、后续两条翻盘", () => {
    const summary = summarizeArm(
      [
        record({ sampleId: "a", predicted: false, gold: true, correct: false }),
        record({ sampleId: "a", predicted: true, gold: true, correct: true }),
        record({ sampleId: "a", predicted: true, gold: true, correct: true }),
      ],
      "rewrite",
      "zh",
    );
    expect(summary.majorityCorrect).toBe(1);
    expect(summary.majorityBase).toBe(1);
  });

  test("成功筛选三条件与侧/臂交集", () => {
    const summary = summarizeArm(
      [
        record({ sampleId: "ok", error: null, truth: 0.5, predicted: true, gold: true }),
        record({ sampleId: "bad-error", error: "boom", truth: 0.5, predicted: true }),
        record({ sampleId: "bad-truth", error: null, truth: null, predicted: true }),
        record({ sampleId: "bad-pred", error: null, truth: 0.5, predicted: null }),
        record({ side: "rewrite", arm: "en", sampleId: "wrong-arm" }),
        record({ side: "sag", arm: "zh", sampleId: "wrong-side" }),
      ],
      "rewrite",
      "zh",
    );
    expect(summary.runs).toBe(4);
    expect(summary.successes).toBe(1);
    expect(summary.failures).toBe(3);
  });

  test("误判与漏判计数按 gold 与预测精确区分", () => {
    const summary = summarizeArm(
      [
        record({ sampleId: "fp1", gold: false, predicted: true }),
        record({ sampleId: "fp2", gold: false, predicted: true }),
        record({ sampleId: "tn", gold: false, predicted: false }),
        record({ sampleId: "tp1", gold: true, predicted: true }),
        record({ sampleId: "tp2", gold: true, predicted: true }),
        record({ sampleId: "tp3", gold: true, predicted: true }),
        record({ sampleId: "fn", gold: true, predicted: false }),
      ],
      "rewrite",
      "zh",
    );
    expect(summary.falsePositiveBase).toBe(3);
    expect(summary.falsePositives).toBe(2);
    expect(summary.falseNegativeBase).toBe(4);
    expect(summary.falseNegatives).toBe(1);
  });
});

describe("buildReport", () => {
  test("渲染两侧并排表、样本构成、结论、限制与花费", () => {
    const records: RunRecord[] = [
      record({
        side: "rewrite",
        sampleId: "rw-01",
        category: "temporal",
        arm: "zh",
        gold: false,
        predicted: true,
        correct: false,
      }),
      record({
        side: "rewrite",
        sampleId: "rw-01",
        category: "temporal",
        arm: "en",
        gold: false,
        predicted: false,
        correct: true,
        durationMs: 120,
      }),
      record({
        side: "sag",
        sampleId: "sag-01",
        category: "necessary-fact",
        arm: "en",
        gold: true,
        truth: null,
        predicted: null,
        correct: null,
        timeout: true,
        error: "timeout",
      }),
      record({
        side: "sag",
        sampleId: "sag-01",
        category: "necessary-fact",
        arm: "zh",
        gold: true,
        predicted: true,
        correct: true,
      }),
    ];
    const report = buildReport({
      generatedAt: "2026-12-23 23:59:00",
      env: "dev",
      clientName: "opencode",
      url: "https://opencode.ai",
      model: "jev-1.14",
      rewriteTimeoutMs: 3000,
      rewriteRetries: 0,
      sagTimeoutMs: 5000,
      sagRetries: 3,
      repeats: 3,
      concurrency: 4,
      records,
      pricePerKToken: 2,
    });

    expect(report).toContain("# System One 提示词语言 A/B 实验结果（2026-12-23）");
    expect(report).toContain("ENV=dev");
    expect(report).toContain("opencode / jev-1.14");
    expect(report).toContain("rewrite 判定 3000ms / retries=0");
    expect(report).toContain("SAG judge 5000ms / retries=3");
    expect(report).toContain("| rewrite | temporal | 1 | 0 | 1 |");
    expect(report).toContain("| sag | necessary-fact | 1 | 1 | 0 |");
    expect(report).toContain("中文 criteria (A)");
    expect(report).toContain("英文 criteria (B)");
    expect(report).toContain("英文原版 (A)");
    expect(report).toContain("中文译本 (B)");
    expect(report).toContain("差异与结论");
    expect(report).toContain("英文准确率更高");
    expect(report).toContain("中文准确率更高");
    expect(report).toContain("估算花费");
    expect(report).toContain("price=2/K token");
    expect(report).toContain("464 tokens");
  });

  test("两侧准确率与误判率相近时结论写样本量不足", () => {
    const records: RunRecord[] = [
      record({ side: "rewrite", arm: "zh" }),
      record({ side: "rewrite", arm: "en" }),
      record({ side: "sag", arm: "en", gold: true, predicted: true, correct: true }),
      record({ side: "sag", arm: "zh", gold: true, predicted: true, correct: true }),
    ];
    const report = buildReport({
      generatedAt: "2026-12-23 23:59:00",
      env: "dev",
      clientName: "opencode",
      url: "https://opencode.ai",
      model: "jev-1.14",
      rewriteTimeoutMs: 3000,
      rewriteRetries: 0,
      sagTimeoutMs: 5000,
      sagRetries: 3,
      repeats: 3,
      concurrency: 4,
      records,
    });
    expect(report).toContain("样本量不足以判定英文优于中文");
  });

  test("两侧都满分时写出天花板效应限制", () => {
    const report = buildReport({
      generatedAt: "2026-12-23 23:59:00",
      env: "dev",
      clientName: "opencode",
      url: "https://opencode.ai",
      model: "jev-1.14",
      rewriteTimeoutMs: 3000,
      rewriteRetries: 0,
      sagTimeoutMs: 5000,
      sagRetries: 3,
      repeats: 3,
      concurrency: 4,
      records: [
        record({ side: "rewrite", arm: "zh", gold: true, predicted: true, correct: true }),
        record({ side: "rewrite", arm: "en", gold: true, predicted: true, correct: true }),
      ],
    });
    expect(report).toContain("天花板效应：rewrite");
  });

  test("缺失一侧臂时单元格与差值渲染为 -", () => {
    const zhOnly = buildReport(
      inputOf([
        record({
          side: "rewrite",
          arm: "zh",
          gold: true,
          truth: 0.8,
          predicted: true,
          correct: true,
        }),
      ]),
    );
    expect(zhOnly).toContain("| 准确率（有效判定） | 1.000 | - | - |");
    expect(zhOnly).toContain("| 多数票准确率（每样本 3 次） | 1.000 (1/1) | - | - |");
    expect(zhOnly).toContain("| 误判率（gold=false 判 true） | - | - | - |");
    const enOnly = buildReport(
      inputOf([
        record({
          side: "rewrite",
          arm: "en",
          gold: true,
          truth: 0.8,
          predicted: true,
          correct: true,
        }),
      ]),
    );
    expect(enOnly).toContain("| 准确率（有效判定） | - | 1.000 | - |");
    expect(enOnly).toContain("| 多数票准确率（每样本 3 次） | - | 1.000 (1/1) | - |");
  });

  test("样本构成按首次出现的 side+sampleId 去重并排序", () => {
    const report = buildReport(
      inputOf([
        record({ side: "rewrite", sampleId: "dup", category: "temporal", gold: false }),
        record({ side: "rewrite", sampleId: "dup", category: "self-contained", gold: true }),
      ]),
    );
    expect(report).toContain("| rewrite | temporal | 1 | 0 | 1 |");
    expect(report).not.toContain("| rewrite | self-contained | 1 | 1 | 0 |");
  });

  test("准确率持平时差值带正号且结论按样本量不足输出", () => {
    const report = buildReport(
      inputOf([
        record({ side: "rewrite", arm: "zh", gold: false, predicted: true, correct: false }),
        record({ side: "rewrite", arm: "en", gold: false, predicted: true, correct: false }),
      ]),
    );
    expect(report).toContain(
      "- **rewrite 判定**：英文准确率（全部重复）0.000，中文 0.000，差（英−中）+0.000；误判率英文 1.000 vs 中文 1.000；超时率英文 0.000 vs 中文 0.000。结论：差异在 ±0.020 内，样本量不足以判定英文优于中文。",
    );
  });

  test("准确率差恰为 0.02 时不算样本量不足", () => {
    const en = armRows("rewrite", "en", 50, (index) => ({
      gold: true,
      truth: 0.5,
      predicted: true,
      correct: index === 0,
    }));
    const zh = armRows("rewrite", "zh", 50, () => ({
      gold: true,
      truth: 0.5,
      predicted: true,
      correct: false,
    }));
    const report = buildReport(inputOf([...en, ...zh]));
    expect(report).toContain(
      "- **rewrite 判定**：英文准确率（全部重复）0.020，中文 0.000，差（英−中）+0.020；误判率英文 - vs 中文 -；超时率英文 0.000 vs 中文 0.000。结论：英文准确率更高。",
    );
  });

  test("误判率差恰为 0.02 时不算样本量不足", () => {
    const en = armRows("rewrite", "en", 50, (index) => ({
      gold: false,
      truth: 0.5,
      predicted: index === 0,
      correct: true,
    }));
    const zh = armRows("rewrite", "zh", 50, () => ({
      gold: false,
      truth: 0.5,
      predicted: false,
      correct: true,
    }));
    const report = buildReport(inputOf([...en, ...zh]));
    expect(report).toContain(
      "- **rewrite 判定**：英文准确率（全部重复）1.000，中文 1.000，差（英−中）+0.000；误判率英文 0.020 vs 中文 0.000；超时率英文 0.000 vs 中文 0.000。结论：准确率持平，中文误判率更低。",
    );
  });

  test("误判率差影响持平结论的方向", () => {
    const enLower = buildReport(
      inputOf([
        ...armRows("rewrite", "en", 10, (index) => ({
          gold: false,
          truth: 0.5,
          predicted: index < 4,
          correct: true,
        })),
        ...armRows("rewrite", "zh", 10, (index) => ({
          gold: false,
          truth: 0.5,
          predicted: index < 5,
          correct: true,
        })),
      ]),
    );
    expect(enLower).toContain(
      "- **rewrite 判定**：英文准确率（全部重复）1.000，中文 1.000，差（英−中）+0.000；误判率英文 0.400 vs 中文 0.500；超时率英文 0.000 vs 中文 0.000。结论：准确率持平，英文误判率更低。",
    );
    const zhLower = buildReport(
      inputOf([
        ...armRows("rewrite", "en", 10, (index) => ({
          gold: false,
          truth: 0.5,
          predicted: index < 5,
          correct: true,
        })),
        ...armRows("rewrite", "zh", 10, (index) => ({
          gold: false,
          truth: 0.5,
          predicted: index < 4,
          correct: true,
        })),
      ]),
    );
    expect(zhLower).toContain(
      "- **rewrite 判定**：英文准确率（全部重复）1.000，中文 1.000，差（英−中）+0.000；误判率英文 0.500 vs 中文 0.400；超时率英文 0.000 vs 中文 0.000。结论：准确率持平，中文误判率更低。",
    );
  });

  test("两侧均达 0.98 门槛时写出天花板效应（含边界 0.98）", () => {
    const report = buildReport(
      inputOf([
        ...armRows("rewrite", "en", 50, (index) => ({
          gold: true,
          truth: 0.5,
          predicted: true,
          correct: index < 49,
        })),
        ...armRows("rewrite", "zh", 50, () => ({
          gold: true,
          truth: 0.5,
          predicted: true,
          correct: true,
        })),
        ...armRows("sag", "en", 50, () => ({
          gold: true,
          truth: 0.5,
          predicted: true,
          correct: true,
        })),
        ...armRows("sag", "zh", 50, (index) => ({
          gold: true,
          truth: 0.5,
          predicted: true,
          correct: index < 49,
        })),
      ]),
    );
    expect(report).toContain(
      "- 天花板效应：rewrite、sag 两侧准确率均 ≥ 0.980，样本难以区分两版 criteria。",
    );
  });

  test("只有一侧达 0.98 时不写天花板效应", () => {
    const report = buildReport(
      inputOf([
        ...armRows("rewrite", "en", 50, () => ({
          gold: true,
          truth: 0.5,
          predicted: true,
          correct: true,
        })),
        ...armRows("rewrite", "zh", 50, (index) => ({
          gold: true,
          truth: 0.5,
          predicted: true,
          correct: index < 25,
        })),
        ...armRows("sag", "en", 50, (index) => ({
          gold: true,
          truth: 0.5,
          predicted: true,
          correct: index < 25,
        })),
        ...armRows("sag", "zh", 50, () => ({
          gold: true,
          truth: 0.5,
          predicted: true,
          correct: true,
        })),
      ]),
    );
    expect(report).not.toContain("天花板效应");
  });

  test("完整报告逐行固定（含失败、超时、多臂与排序）", () => {
    const report = buildReport(
      inputOf(
        [
          record({
            side: "rewrite",
            arm: "zh",
            sampleId: "rw-01",
            category: "temporal",
            gold: false,
            truth: 0.1,
            predicted: false,
            correct: true,
            durationMs: 100,
            attempts: 1,
            timedOutAttempts: 0,
            inputTokens: 100,
            outputTokens: 16,
          }),
          record({
            side: "rewrite",
            arm: "zh",
            sampleId: "rw-02",
            category: "self-contained",
            gold: true,
            truth: 0.8,
            predicted: true,
            correct: true,
            durationMs: 300,
            attempts: 4,
            timedOutAttempts: 2,
            inputTokens: 400,
            outputTokens: 64,
            repeat: 2,
          }),
          record({
            side: "rewrite",
            arm: "zh",
            sampleId: "rw-03",
            category: "temporal",
            gold: false,
            truth: 0.8,
            predicted: true,
            correct: false,
            durationMs: 200,
            attempts: 1,
            timedOutAttempts: 0,
            inputTokens: 50,
            outputTokens: 16,
            repeat: 3,
          }),
          record({
            side: "rewrite",
            arm: "en",
            sampleId: "rw-01",
            category: "temporal",
            gold: false,
            truth: 0.1,
            predicted: false,
            correct: true,
            durationMs: 900,
            attempts: 1,
            timedOutAttempts: 0,
            inputTokens: 900,
            outputTokens: 100,
          }),
          record({
            side: "rewrite",
            arm: "en",
            sampleId: "rw-02",
            category: "self-contained",
            gold: true,
            truth: null,
            predicted: null,
            correct: null,
            durationMs: 0,
            error: "timeout",
            timeout: true,
            attempts: 2,
            timedOutAttempts: 1,
            inputTokens: 200,
            outputTokens: 32,
          }),
          record({
            side: "sag",
            arm: "zh",
            sampleId: "sag-01",
            category: "necessary-fact",
            gold: true,
            truth: 0.2,
            predicted: false,
            correct: false,
            durationMs: 50,
            attempts: 1,
            timedOutAttempts: 0,
            inputTokens: 20,
            outputTokens: 16,
          }),
          record({
            side: "sag",
            arm: "en",
            sampleId: "sag-01",
            category: "necessary-fact",
            gold: true,
            truth: 0.9,
            predicted: true,
            correct: true,
            durationMs: 80,
            attempts: 2,
            timedOutAttempts: 0,
            inputTokens: 40,
            outputTokens: 32,
          }),
        ],
        { pricePerKToken: 2 },
      ),
    );

    expect(report).toBe(`# System One 提示词语言 A/B 实验结果（2026-12-23）

> 只读实验：未改生产 criteria、未改配置、未写 \`data/\`；样本与 gold 由脚本构造。

## 运行信息

- 生成时间（东八区）：2026-12-23 23:59:00
- 环境：ENV=dev；并发 4
- 端点与模型：opencode / jev-1.14（https://opencode.ai）
- 生产口径超时与重试：rewrite 判定 3000ms / retries=0；SAG judge 5000ms / retries=3
- 样本与重复：rewrite 50 条 + SAG judge 50 条；每样本每臂 3 次；共 7 次样本判定（12 次 HTTP 尝试）
- 失败 / 超时：1 / 1
- 估算花费：输入 1710 + 输出 276 = 1986 tokens；按 price=2/K token 估算 ≈ 3.9720（输入按 ASCII 1/4、非 ASCII 1 加权，响应按固定 16/次估算，非账单值）
- key 一律不打印；重试与生产口径一致，耗时与超时只反映本次运行。

## 样本构成

| 侧 | 类别 | 样本数 | gold=true | gold=false |
| --- | --- | --- | --- | --- |
| rewrite | self-contained | 1 | 1 | 0 |
| rewrite | temporal | 2 | 0 | 2 |
| sag | necessary-fact | 1 | 1 | 0 |

样本源文件：\`scripts/eval/prompt-lang-ab-rewrite.ts\`（rewrite）与 \`scripts/eval/prompt-lang-ab-sag.ts\`（SAG）；\`bun run scripts/eval/prompt-lang-ab.ts --samples\` 可导出完整样本与 gold。

## rewrite 判定：中文 vs 英文 criteria

| 指标 | 中文 criteria (A) | 英文 criteria (B) | 差 (B−A：英−中) |
| --- | --- | --- | --- |
| 样本数 / 判定次数 | 3 / 3 | 2 / 2 | — |
| 有效判定 / 失败 | 3 / 0 | 1 / 1 | — |
| 准确率（有效判定） | 0.667 | 1.000 | +0.333 |
| 准确率（全部重复，失败算错） | 0.667 | 0.500 | -0.167 |
| 多数票准确率（每样本 3 次） | 0.667 (2/3) | 1.000 (1/1) | +0.333 |
| 误判率（gold=false 判 true） | 0.500 (1/2) | 0.000 (0/1) | -0.500 |
| 漏判率（gold=true 判 false） | 0.000 (0/1) | 0.000 (0/1) | 0.000 |
| 超时率 | 0.000 (0/3) | 0.500 (1/2) | +0.500 |
| 失败率 | 0.000 (0/3) | 0.500 (1/2) | +0.500 |
| 耗时 mean / p50 / p90 ms（成功判定） | 200 / 200 / 300 | 900 / 900 / 900 | +700 |
| HTTP 尝试数 / 超时尝试数 | 6 / 2 | 3 / 1 | — |
| 估算 tokens（输入+输出） | 646 | 1232 | +586 |
| 估算花费（price/K token） | 1.2920 | 2.4640 | — |

## SAG judge：英文原版 vs 中文译本

| 指标 | 英文原版 (A) | 中文译本 (B) | 差 (B−A：中−英) |
| --- | --- | --- | --- |
| 样本数 / 判定次数 | 1 / 1 | 1 / 1 | — |
| 有效判定 / 失败 | 1 / 0 | 1 / 0 | — |
| 准确率（有效判定） | 1.000 | 0.000 | -1.000 |
| 准确率（全部重复，失败算错） | 1.000 | 0.000 | -1.000 |
| 多数票准确率（每样本 3 次） | 1.000 (1/1) | 0.000 (0/1) | -1.000 |
| 误判率（gold=false 判 true） | - | - | - |
| 漏判率（gold=true 判 false） | 0.000 (0/1) | 1.000 (1/1) | +1.000 |
| 超时率 | 0.000 (0/1) | 0.000 (0/1) | 0.000 |
| 失败率 | 0.000 (0/1) | 0.000 (0/1) | 0.000 |
| 耗时 mean / p50 / p90 ms（成功判定） | 80 / 80 / 80 | 50 / 50 / 50 | -30 |
| HTTP 尝试数 / 超时尝试数 | 2 / 0 | 1 / 0 | — |
| 估算 tokens（输入+输出） | 72 | 36 | -36 |
| 估算花费（price/K token） | 0.1440 | 0.0720 | — |

## 差异与结论

- **rewrite 判定**：英文准确率（全部重复）0.500，中文 0.667，差（英−中）-0.167；误判率英文 0.000 vs 中文 0.500；超时率英文 0.500 vs 中文 0.000。结论：中文准确率更高。
- **SAG judge**：英文准确率（全部重复）1.000，中文 0.000，差（英−中）+1.000；误判率英文 - vs 中文 -；超时率英文 0.000 vs 中文 0.000。结论：英文准确率更高。

## 限制

- 样本为脚本构造的合成样本（每侧 50 条），不是真实线上日志，覆盖类别但仍有构造偏差。
- 每样本每臂重复 3 次，同一模型同输入重复不独立；每臂 150 次判定只够发现较大差异，未做置信区间或显著性检验。
- 仅测单一端点与模型（jev-1.14）；结论不可外推到其他模型或其他提示词组合。
- SAG 样本的问题、候选与证据均为中文，中文译本可能因语言匹配占优；英文原生样本需另测。
- 花费为估算值：输入按 ASCII 1/4、非 ASCII（中文等）1 加权，响应按 16 token/尝试计，未取厂商真实 usage；两侧同一加权口径可横向比较。
- 只测 criteria 语言差异；未改动生产提示词，也未测端到端检索或回答质量。
`);
  });

  test("空记录也能渲染且默认单价与常量一致", () => {
    expect(DEFAULT_PRICE_PER_K_TOKEN).toBeCloseTo(0.002, 5);
    const report = buildReport({
      generatedAt: "2026-12-23 23:59:00",
      env: "dev",
      clientName: "opencode",
      url: "https://opencode.ai",
      model: "jev-1.14",
      rewriteTimeoutMs: 3000,
      rewriteRetries: 0,
      sagTimeoutMs: 5000,
      sagRetries: 3,
      repeats: 3,
      concurrency: 4,
      records: [],
    });
    expect(report).toContain("共 0 次样本判定");
    expect(report).toContain("0 tokens");
    expect(report).toContain("0.0000");
  });

  test("空记录完整报告逐行固定", () => {
    const report = buildReport(inputOf([], { pricePerKToken: 2 }));
    expect(report).toBe(`# System One 提示词语言 A/B 实验结果（2026-12-23）

> 只读实验：未改生产 criteria、未改配置、未写 \`data/\`；样本与 gold 由脚本构造。

## 运行信息

- 生成时间（东八区）：2026-12-23 23:59:00
- 环境：ENV=dev；并发 4
- 端点与模型：opencode / jev-1.14（https://opencode.ai）
- 生产口径超时与重试：rewrite 判定 3000ms / retries=0；SAG judge 5000ms / retries=3
- 样本与重复：rewrite 50 条 + SAG judge 50 条；每样本每臂 3 次；共 0 次样本判定（0 次 HTTP 尝试）
- 失败 / 超时：0 / 0
- 估算花费：输入 0 + 输出 0 = 0 tokens；按 price=2/K token 估算 ≈ 0.0000（输入按 ASCII 1/4、非 ASCII 1 加权，响应按固定 16/次估算，非账单值）
- key 一律不打印；重试与生产口径一致，耗时与超时只反映本次运行。

## 样本构成

| 侧 | 类别 | 样本数 | gold=true | gold=false |
| --- | --- | --- | --- | --- |

样本源文件：\`scripts/eval/prompt-lang-ab-rewrite.ts\`（rewrite）与 \`scripts/eval/prompt-lang-ab-sag.ts\`（SAG）；\`bun run scripts/eval/prompt-lang-ab.ts --samples\` 可导出完整样本与 gold。

## rewrite 判定：中文 vs 英文 criteria

| 指标 | 中文 criteria (A) | 英文 criteria (B) | 差 (B−A：英−中) |
| --- | --- | --- | --- |
| 样本数 / 判定次数 | 0 / 0 | 0 / 0 | — |
| 有效判定 / 失败 | 0 / 0 | 0 / 0 | — |
| 准确率（有效判定） | - | - | - |
| 准确率（全部重复，失败算错） | - | - | - |
| 多数票准确率（每样本 3 次） | - | - | - |
| 误判率（gold=false 判 true） | - | - | - |
| 漏判率（gold=true 判 false） | - | - | - |
| 超时率 | - | - | - |
| 失败率 | - | - | - |
| 耗时 mean / p50 / p90 ms（成功判定） | 0 / 0 / 0 | 0 / 0 / 0 | 0 |
| HTTP 尝试数 / 超时尝试数 | 0 / 0 | 0 / 0 | — |
| 估算 tokens（输入+输出） | 0 | 0 | 0 |
| 估算花费（price/K token） | 0.0000 | 0.0000 | — |

## SAG judge：英文原版 vs 中文译本

| 指标 | 英文原版 (A) | 中文译本 (B) | 差 (B−A：中−英) |
| --- | --- | --- | --- |
| 样本数 / 判定次数 | 0 / 0 | 0 / 0 | — |
| 有效判定 / 失败 | 0 / 0 | 0 / 0 | — |
| 准确率（有效判定） | - | - | - |
| 准确率（全部重复，失败算错） | - | - | - |
| 多数票准确率（每样本 3 次） | - | - | - |
| 误判率（gold=false 判 true） | - | - | - |
| 漏判率（gold=true 判 false） | - | - | - |
| 超时率 | - | - | - |
| 失败率 | - | - | - |
| 耗时 mean / p50 / p90 ms（成功判定） | 0 / 0 / 0 | 0 / 0 / 0 | 0 |
| HTTP 尝试数 / 超时尝试数 | 0 / 0 | 0 / 0 | — |
| 估算 tokens（输入+输出） | 0 | 0 | 0 |
| 估算花费（price/K token） | 0.0000 | 0.0000 | — |

## 差异与结论

- **rewrite 判定**：英文准确率（全部重复）-，中文 -，差（英−中）+0.000；误判率英文 - vs 中文 -；超时率英文 - vs 中文 -。结论：差异在 ±0.020 内，样本量不足以判定英文优于中文。
- **SAG judge**：英文准确率（全部重复）-，中文 -，差（英−中）+0.000；误判率英文 - vs 中文 -；超时率英文 - vs 中文 -。结论：差异在 ±0.020 内，样本量不足以判定英文优于中文。

## 限制

- 样本为脚本构造的合成样本（每侧 50 条），不是真实线上日志，覆盖类别但仍有构造偏差。
- 每样本每臂重复 3 次，同一模型同输入重复不独立；每臂 150 次判定只够发现较大差异，未做置信区间或显著性检验。
- 仅测单一端点与模型（jev-1.14）；结论不可外推到其他模型或其他提示词组合。
- SAG 样本的问题、候选与证据均为中文，中文译本可能因语言匹配占优；英文原生样本需另测。
- 花费为估算值：输入按 ASCII 1/4、非 ASCII（中文等）1 加权，响应按 16 token/尝试计，未取厂商真实 usage；两侧同一加权口径可横向比较。
- 只测 criteria 语言差异；未改动生产提示词，也未测端到端检索或回答质量。
`);
  });
});
