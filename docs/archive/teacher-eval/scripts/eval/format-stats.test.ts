/**
 * `--format` 统计工具单测：Wilson CI、bootstrap CI、配对摘要与 Cohen's κ。
 */
import { describe, expect, test } from "bun:test";

import {
  bootstrapCiOf,
  cohenKappaOf,
  meanOf,
  pairedSummaryOf,
  seededRandom,
  summaryOf,
  wilsonCi,
} from "./format-stats.ts";

describe("wilsonCi", () => {
  test("0 样本回 null", () => {
    expect(wilsonCi(0, 0)).toBeNull();
  });

  test("边界 0/n 与 n/n：下界不为负、上界不超过 1，且包住点估计", () => {
    const zero = wilsonCi(0, 30);
    const all = wilsonCi(30, 30);

    expect(zero).not.toBeNull();
    expect(all).not.toBeNull();
    expect(zero?.low).toBeGreaterThanOrEqual(0);
    expect(zero?.high).toBeGreaterThan(0);
    expect(zero?.high).toBeLessThan(0.2);
    expect(all?.high).toBeLessThanOrEqual(1);
    expect(all?.low).toBeGreaterThan(0.8);
    for (const [wins, n] of [
      [15, 30],
      [3, 10],
      [7, 8],
    ] as const) {
      const ci = wilsonCi(wins, n);
      const p = wins / n;
      expect(ci?.low).toBeLessThanOrEqual(p);
      expect(ci?.high).toBeGreaterThanOrEqual(p);
    }
  });

  test("点估计：n=100、k=50 大致对称且宽度约 0.2", () => {
    const ci = wilsonCi(50, 100);

    expect(ci?.low).toBeCloseTo(0.4038, 3);
    expect(ci?.high).toBeCloseTo(0.5962, 3);
  });
});

describe("seededRandom / bootstrapCiOf", () => {
  test("同一 seed 重放同一串；不同 seed 不同", () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    const c = seededRandom(8);

    expect([a(), a(), a()]).toStrictEqual([b(), b(), b()]);
    expect(a()).not.toBe(c());
  });

  test("同一批数据同一 seed CI 稳定；常量样本区间退化为该常量", () => {
    const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const first = bootstrapCiOf(values, meanOf, 42);
    const second = bootstrapCiOf(values, meanOf, 42);

    expect(first).toStrictEqual(second);
    expect(first?.low).toBeLessThan(5.5);
    expect(first?.high).toBeGreaterThan(5.5);
    expect(bootstrapCiOf([3, 3, 3], meanOf, 1)).toStrictEqual({ low: 3, high: 3 });
  });

  test("空样本回 null", () => {
    expect(bootstrapCiOf([], meanOf, 1)).toBeNull();
  });
});

describe("summaryOf", () => {
  test("剔除 null；p50 / p90 用最近秩", () => {
    const summary = summaryOf([null, 1, 2, 3, 4, null]);

    expect(summary.count).toBe(4);
    expect(summary.p50).toBe(3);
    expect(summary.p90).toBe(4);
    expect(summary.mean).toBe(2.5);
    expect(summaryOf([null]).count).toBe(0);
    expect(summaryOf([null]).p50).toBeNull();
  });
});

describe("pairedSummaryOf", () => {
  test("同一题同轮两侧都非空才配对；配对差 = 右 − 左", () => {
    const summary = pairedSummaryOf([10, null, 20, 30], [5, 100, 40, 50], 1, 500);

    expect(summary.count).toBe(3);
    expect(summary.left.p50).toBe(20);
    expect(summary.right.p50).toBe(50);
    expect(summary.diffP50).toBe(20);
    expect(summary.diffMean).toBeCloseTo(35 / 3, 6);
    expect(summary.diffMeanCi).not.toBeNull();
    expect(summary.diffP50Ci).not.toBeNull();
  });

  test("空配对：差与 CI 都是 null", () => {
    const summary = pairedSummaryOf([null], [1], 1, 10);

    expect(summary.count).toBe(0);
    expect(summary.diffMean).toBeNull();
    expect(summary.diffMeanCi).toBeNull();
    expect(summary.diffP50).toBeNull();
    expect(summary.diffP50Ci).toBeNull();
  });
});

describe("cohenKappaOf", () => {
  test("完全一致 κ=1；无样本 null；只剩一类时记 1 / 0", () => {
    expect(
      cohenKappaOf([
        { human: "supported", judge: "supported" },
        { human: "unsupported", judge: "unsupported" },
      ]),
    ).toBe(1);
    expect(cohenKappaOf([])).toBeNull();
    expect(cohenKappaOf([{ human: "supported", judge: "supported" }])).toBe(1);
    expect(cohenKappaOf([{ human: "supported", judge: "unsupported" }])).toBe(0);
  });

  test("不一致样本给出手算值", () => {
    // po = 3/4；human: 3 supported / 1 contradicted；judge: 2 supported / 1 unsupported / 1 contradicted
    // pe = 3/4*2/4 + 1/4*1/4 = 7/16 → κ = (3/4 − 7/16) / (9/16) = 5/9
    const kappa = cohenKappaOf([
      { human: "supported", judge: "supported" },
      { human: "supported", judge: "supported" },
      { human: "supported", judge: "unsupported" },
      { human: "contradicted", judge: "contradicted" },
    ]);

    expect(kappa).toBeCloseTo(5 / 9, 6);
  });
});
