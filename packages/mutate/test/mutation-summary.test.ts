import { describe, expect, test } from "bun:test";

import {
  renderRoundSummary,
  type RoundFacts,
  shanghaiTime,
  SUMMARY_MAX_LINES,
} from "../src/mutation-summary.js";

const START = Date.UTC(2026, 10, 24, 3, 4, 5);
const END = START + 20 * 60 * 1_000;

const TALLY = {
  killed: 100,
  timeout: 2,
  survived: 6,
  noCoverage: 3,
  runtimeError: 0,
  compileError: 0,
};

function facts(overrides: Partial<RoundFacts> = {}): RoundFacts {
  return {
    startAt: START,
    endAt: END,
    base: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    head: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    candidates: ["core/a.ts", "core/b.ts", "orch/core/c.ts"],
    fullLane: false,
    reason: null,
    error: null,
    score: 86.2,
    breaking: 85,
    tally: TALLY,
    survivedFiles: ["core/a.ts", "orch/core/c.ts"],
    survivedLocations: { "core/a.ts": 12 },
    survivedCounts: { "core/a.ts": 4, "orch/core/c.ts": 2 },
    noCoverageFiles: [],
    verdict: "passed",
    pushed: true,
    pushFailure: null,
    reportPath: "reports/2026-11-24T11-04-05/mutation.json",
    ...overrides,
  };
}

function linesOf(text: string): string[] {
  return text.split("\n");
}

describe("shanghaiTime", () => {
  test("固定 +08:00，可读且不含毫秒", () => {
    expect(shanghaiTime(START)).toBe("2026-11-24 11:04:05 +08:00");
  });
});

describe("renderRoundSummary", () => {
  test("通过的一轮：起止、base → head、候选、分数、分桶、结论、存活、报告都在", () => {
    const text = renderRoundSummary(facts());

    expect(text).toContain("2026-11-24 11:04:05 +08:00");
    expect(text).toContain("2026-11-24 11:24:05 +08:00");
    expect(text).toContain("aaaaaaaaaaaa → bbbbbbbbbbbb");
    expect(text).toContain("候选：3 个文件");
    expect(text).toContain("  - core/a.ts");
    expect(text).toContain("  - core/b.ts");
    expect(text).toContain("  - orch/core/c.ts");
    expect(text).toContain("分数：86.20%（门槛 break 85）");
    expect(text).toContain("killed 100 / timeout 2 / survived 6 / noCoverage 3");
    expect(text).toContain("结论：通过");
    expect(text).toContain("存活文件（2 个）：");
    // 每行缀条数（台账 `t-96czss2a`）：「存活文件 1 个」不告诉你到底几个突变体待处置。
    expect(text).toContain("  - core/a.ts（该文件内 4 个突变体存活）");
    expect(text).toContain("  - orch/core/c.ts（该文件内 2 个突变体存活）");
    expect(text).toContain("报告：reports/2026-11-24T11-04-05/mutation.json");
    expect(text).toContain("机器产物，不要整份读");
  });

  test("未过：结论是「未过」，存活清单逐行列出", () => {
    const text = renderRoundSummary(
      facts({ verdict: "failed", score: 70, survivedFiles: ["core/x.ts", "core/y.ts"] }),
    );

    expect(text).toContain("结论：未过");
    expect(linesOf(text)).toContain("  - core/x.ts");
    expect(linesOf(text)).toContain("  - core/y.ts");
  });

  test("没跑成：没有分数与分桶，原因写在结论里", () => {
    const text = renderRoundSummary(
      facts({
        verdict: "error",
        tally: null,
        score: null,
        survivedFiles: [],
        error: "stryker 没有产出报告",
      }),
    );

    expect(text).toContain("分数：没跑成（stryker 没有产出报告）");
    expect(text).toContain("结论：没跑成");
    expect(text).not.toContain("killed");
    expect(text).not.toContain("存活文件");
  });

  test("没跑成且有 digest：摘要只追加首行，不把整段塞进去", () => {
    const text = renderRoundSummary(
      facts({
        verdict: "error",
        tally: null,
        score: null,
        survivedFiles: [],
        error: "stryker 没有产出报告（日志 reports/x/stryker.log）",
        failureDigest: [
          "scripts/x.test.ts > kvFor > 名字",
          'Expected to contain: "foreman.url"',
          'Received: "foreman KV 读不到：不该发请求"',
        ].join("\n"),
      }),
    );

    expect(text).toContain(
      "分数：没跑成（stryker 没有产出报告（日志 reports/x/stryker.log）：scripts/x.test.ts > kvFor > 名字）",
    );
    expect(text).not.toContain("Expected to contain");
  });

  test("无 base 退化全量：候选行写明全量与原因", () => {
    const text = renderRoundSummary(
      facts({ base: null, fullLane: true, reason: "读不到 base，本轮退化全量", candidates: [] }),
    );

    expect(text).toContain("候选：全量（读不到 base，本轮退化全量）");
    expect(text).toContain("（无） → bbbbbbbbbbbb");
  });

  test("无候选：候选 0 个文件，分数写未跑，结论仍是通过", () => {
    const text = renderRoundSummary(
      facts({ candidates: [], tally: null, score: null, survivedFiles: [], reason: "无候选" }),
    );

    expect(text).toContain("候选：0 个文件（无候选）");
    expect(text).toContain("分数：未跑（无候选）");
    expect(text).toContain("结论：通过");
  });

  test("行数不超过 25：候选与存活都按上限截断并给剩余数", () => {
    const candidates = Array.from({ length: 30 }, (_, index) => `core/c${String(index)}.ts`);
    const survivedFiles = Array.from({ length: 20 }, (_, index) => `core/s${String(index)}.ts`);
    const survivedLocations = { "core/s0.ts": 3 };

    const lines = linesOf(
      renderRoundSummary(facts({ candidates, survivedFiles, survivedLocations })),
    );

    expect(lines.length).toBeLessThanOrEqual(SUMMARY_MAX_LINES);
    expect(lines[0]).toContain("变异看护一轮");
    expect(lines[lines.length - 1]).toContain("报告：");
  });

  test("分数不可算（NaN）时印 n/a，不印 NaN", () => {
    const text = renderRoundSummary(facts({ score: Number.NaN, tally: null }));

    expect(text).toContain("分数：n/a");
    expect(text).not.toContain("NaN");
  });

  test("多配置：逐配置印分数 / 门槛 / 结论，不印合并分对门槛", () => {
    const text = renderRoundSummary(
      facts({
        score: 93.7,
        breaking: null,
        verdict: "failed",
        scopes: [
          { file: "stryker.conf.json", score: 93.7, breaking: 90, code: 0 },
          { file: "stryker.logo.conf.json", score: 85.5, breaking: 95, code: 1 },
        ],
      }),
    );

    expect(text).toContain("分数：stryker.conf.json 分数 93.70% / 门槛 break 90 / 通过");
    expect(text).toContain("分数：stryker.logo.conf.json 分数 85.50% / 门槛 break 95 / 未过");
    expect(text).toContain("结论：未过");
    expect(text).not.toContain("93.70%（门槛 break");
  });
});

describe("基底与故障那一行", () => {
  test("通过且写回成功：已推 → head 短 sha", () => {
    expect(renderRoundSummary(facts())).toContain("- 基底：已推 → bbbbbbbbbbbb");
  });

  test("通过但写回失败：没推（原因），不让只读摘要的人以为已推进", () => {
    const text = renderRoundSummary(
      facts({ pushed: false, pushFailure: "foreman KV 写回 HTTP 500" }),
    );

    expect(text).toContain("- 基底：没推（foreman KV 写回 HTTP 500）");
    expect(text).not.toContain("已推");
  });

  test("未过 / 没跑成：基底一律写没推（本轮未通过）", () => {
    expect(renderRoundSummary(facts({ verdict: "failed", pushed: false }))).toContain(
      "- 基底：没推（本轮未通过）",
    );
  });

  test("HEAD 读不到（head 为空）：候选写「未评估」，不写「无候选」", () => {
    const text = renderRoundSummary(
      facts({
        verdict: "error",
        head: "",
        error: "读不到 HEAD（git rev-parse 失败）",
        reason: "读不到 HEAD（git rev-parse 失败）",
        candidates: [],
        tally: null,
        score: null,
        survivedFiles: [],
        pushed: false,
      }),
    );

    expect(text).toContain("候选：未评估（读不到 HEAD（git rev-parse 失败））");
    expect(text).toContain("结论：没跑成");
    expect(text).not.toContain("无候选");
  });

  test("没跑成但候选已算出（stryker 没产出报告）：候选行照常报个数，不写「未评估」", () => {
    const text = renderRoundSummary(
      facts({
        verdict: "error",
        error: "stryker 没有产出报告",
        tally: null,
        score: null,
        survivedFiles: [],
        pushed: false,
      }),
    );

    expect(text).toContain("候选：3 个文件");
    expect(text).not.toContain("未评估");
  });

  test("没跑成但本轮退化全量：候选行写全量，不藏进「未评估」的括号里", () => {
    const text = renderRoundSummary(
      facts({
        verdict: "error",
        error: "worktree add 失败",
        fullLane: true,
        reason: "读不到 base（foreman KV 读不到），本轮退化全量",
        candidates: [],
        tally: null,
        score: null,
        survivedFiles: [],
        pushed: false,
      }),
    );

    expect(text).toContain("候选：全量（读不到 base（foreman KV 读不到），本轮退化全量）");
    expect(text).not.toContain("未评估");
  });
});
