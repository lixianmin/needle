/**
 * `scripts/eval/ab-report.ts` 的用例：分位、重合、等价阈值、表格与汇总。全是纯函数，不起库、不联网。
 */
import { describe, expect, test } from "bun:test";

import type { Candidate } from "@needle/ai/node";
import {
  distributionOf,
  meanOf,
  type MessageReport,
  overlapBaseOf,
  overlapOf,
  percentile,
  requestSummaryOf,
  type ScoredCandidate,
  summarizeCalibration,
  summaryOf,
  tableOf,
  thresholdOf,
} from "./ab-report.ts";

/** 假候选：只填标定要用到的字段（id 是 scoreMap 的键，缺了就丢分）。 */
function synthCandidate(id: string): Candidate {
  return { id, documentId: `u-${id}`, content: id } as Candidate;
}

/** 假打分记录：hop 0、无 evidence。 */
function scored(id: string, score: number): ScoredCandidate {
  return { id, score, candidate: synthCandidate(id), evidence: [], hop: 0 };
}

/**
 * 一条固定的对比行：断言表格格式用，不依赖检索。
 *
 * 默认 Kev-4b 命中 2 条、jev 命中 1 条（都在前 2 条里），重合 1，分母 = 较少一侧的 1。
 */
function fixedReport(
  overrides: {
    kevError?: string | null;
    jevError?: string | null;
    kevHits?: readonly string[];
    jevHits?: readonly string[];
  } = {},
): MessageReport {
  const message = { id: "m-1", chatId: "chat-1", bookId: "b-1", text: "问题" };

  return {
    message,
    kev: {
      durationMs: 1234,
      error: overrides.kevError ?? null,
      hits: overrides.kevHits ?? ["a", "b"],
      scored: [scored("c1", 0.6), scored("c2", 0.4)],
    },
    jev: {
      durationMs: 391,
      error: overrides.jevError ?? null,
      hits: overrides.jevHits ?? ["a"],
      scored: [scored("c1", 0.2), scored("c2", 0.1)],
    },
    overlap: 1,
  };
}

describe("统计", () => {
  test("overlapOf 两侧对称：都取前 K 个、都去重", () => {
    expect(overlapOf(["a", "b", "c"], ["c", "b", "a"])).toBe(3);
    expect(overlapOf(["a", "b"], ["b", "a", "z"], 1)).toBe(0);
    expect(overlapOf([], ["a"])).toBe(0);
    // 两侧重复项都不会把重合数算大
    expect(overlapOf(["a", "a", "b"], ["a", "a"])).toBe(1);
  });

  test("overlapBaseOf 任一侧 0 命中就是 null（没货不是分歧）", () => {
    expect(overlapBaseOf(fixedReport())).toBe(1);
    expect(overlapBaseOf(fixedReport({ kevError: "超时", kevHits: [] }))).toBeNull();
    expect(overlapBaseOf(fixedReport({ jevHits: [] }))).toBeNull();
  });

  test("percentile 取最近秩，空数组回 0", () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([1], 90)).toBe(1);
    expect(percentile([1, 2, 3, 4], 0)).toBe(1);
    expect(percentile([1, 2, 3, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4], 100)).toBe(4);
    // 超出 100 的 p 也不能越界读
    expect(percentile([1, 2, 3, 4], 150)).toBe(4);
  });

  test("thresholdOf 越界的 top 不会读到值，空数组回 undefined", () => {
    // 空样本定不出阈值：回 0 会把「≥ 0」当成门槛、把所有候选算成证据
    expect(thresholdOf([], 3)).toBeUndefined();
    expect(thresholdOf([0.1, 0.2], 0)).toBe(1);
    expect(thresholdOf([0.1, 0.2], 1)).toBeCloseTo(0.2);
    expect(thresholdOf([0.1, 0.2], 99)).toBeCloseTo(0.1);
  });

  test("distributionOf 不改入参顺序", () => {
    const values = [4, 1, 3, 2];
    const dist = distributionOf(values);

    expect(values).toStrictEqual([4, 1, 3, 2]);
    expect(dist).toStrictEqual({
      count: 4,
      min: 1,
      p25: 2,
      median: 3,
      p75: 3,
      p90: 4,
      max: 4,
      mean: 2.5,
    });
  });

  test("meanOf 空数组回 0", () => {
    expect(meanOf([])).toBe(0);
    expect(meanOf([1, 2, 3])).toBe(2);
  });
});

describe("summarizeCalibration", () => {
  test("阈值取 jev 第 k 高，k = Kev-4b 的证据条数", () => {
    // jev 0.1…1.0 十档，Kev-4b 有 3 条证据 → 阈值 = 第 3 高 = 0.8
    const jev = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
    const kev = [0.9, 0.8, 0.6, 0.4, 0.4, 0.2, 0.2, 0.1, 0.1, 0.1].map((score, index) => ({
      kevScore: score,
      jevScore: jev[index] as number,
    }));
    const calibration = summarizeCalibration(kev);

    expect(calibration.evidenceScores).toStrictEqual([0.1, 0.2, 0.3]);
    expect(calibration.threshold).toBeCloseTo(0.8);
    expect(calibration.samples).toBe(10);
    expect(calibration.kevEvidence).toBe(3);
    expect(calibration.jevAtThreshold).toBe(3);
    expect(calibration.jevAtHalf).toBe(6);
  });

  test("没有证据时阈值取满，按它一条都不选", () => {
    const calibration = summarizeCalibration([
      { kevScore: 0.3, jevScore: 0.4 },
      { kevScore: 0.1, jevScore: 0.2 },
    ]);

    expect(calibration.threshold).toBe(1);
    expect(calibration.kevEvidence).toBe(0);
    expect(calibration.jevAtThreshold).toBe(0);
  });

  test("空样本不炸：阈值 undefined、条数 0", () => {
    expect(summarizeCalibration([])).toStrictEqual({
      evidenceScores: [],
      threshold: undefined,
      samples: 0,
      kevEvidence: 0,
      jevAtThreshold: 0,
      jevAtHalf: 0,
    });
  });
});

describe("表格与汇总", () => {
  test("tableOf 的列与行：每侧命中条数 + 重合/较少一侧", () => {
    const lines = tableOf([fixedReport()], 0.15).split("\n");

    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(" # ms_kev ms_jev h_kev h_jev ev_kev ev_jev ev@thr top8 q err");
    expect(lines[1]).toBe(" 1   1234    391    2    1      1      0       1   1/1 问题 ");
  });

  test("一侧失败 / 0 命中：重合那格打 `-`", () => {
    const report = fixedReport({ kevError: "超时 3000ms", kevHits: [] });
    const cells = (tableOf([report], 0.15).split("\n")[1] as string).split(" ");

    expect(cells).toContain("-");
    expect(cells.filter((cell) => cell === "0/0")).toStrictEqual([]);
  });

  test("失败行把原因写在最后", () => {
    const lines = tableOf([fixedReport({ kevError: "超时 3000ms" })], 0.15).split("\n");

    expect(lines[1]?.endsWith("超时 3000ms")).toBe(true);
  });

  test("两侧都失败：两边的失败原因都印", () => {
    const report = fixedReport({ kevError: "超时 3000ms", jevError: "429 TPM" });
    const line = tableOf([report], 0.15).split("\n")[1] as string;

    expect(line.endsWith("Kev-4b: 超时 3000ms / jev: 429 TPM")).toBe(true);
  });

  test("没有等价阈值（标定样本 0）时 ev@thr 打 `-`，不算成证据", () => {
    const cells = (tableOf([fixedReport()], undefined).split("\n")[1] as string)
      .trim()
      .split(/\s+/u);

    // 列序：# ms_kev ms_jev h_kev h_jev ev_kev ev_jev ev@thr …
    expect(cells[7]).toBe("-");
  });

  test("长问题截到 10 字，并压平空白", () => {
    const report = fixedReport();
    const long = {
      ...report,
      message: { ...report.message, text: "一 二 三\n四五六七八九十十一" },
    };

    expect(tableOf([long], 0.15).split("\n")[1]).toContain("一 二 三 四五六七…");
  });

  test("summaryOf 统计超时、失败与标定", () => {
    const calibration = summarizeCalibration([{ kevScore: 0.9, jevScore: 0.2 }]);
    const text = summaryOf([fixedReport({ jevError: "jev 超时" })], calibration);

    expect(text).toContain("超 3000ms: Kev-4b 0/1，jev 0/1");
    expect(text).toContain("失败: Kev-4b 0/1，jev 1/1");
    expect(text).toContain("命中条数 Kev-4b: n=1 min=2.000");
    expect(text).toContain("命中条数 jev:    n=1 min=1.000");
    expect(text).toContain("Kev-4b 证据(≥0.5): 1 条候选");
    expect(text).toContain("jev 证据(≥0.5): 0 条候选");
    expect(text).toContain("标定样本 1 条");
    expect(text).toContain("等价阈值 0.200：按它判证据 1 条（Kev-4b 1 条");
  });

  test("summaryOf 没有标定样本时阈值打 `-`、按它判 0 条", () => {
    const text = summaryOf([fixedReport()], summarizeCalibration([]));

    expect(text).toContain("等价阈值 -：没有 jev 分数，按它判证据 0 条（Kev-4b 0 条）");
  });

  test("summaryOf 的重合只算两侧都有命中的行", () => {
    const failed = fixedReport({ kevError: "超时", kevHits: [] });
    const text = summaryOf([fixedReport(), failed], summarizeCalibration([]));

    expect(text).toContain("top-8 重合（只算两侧都有命中的 1 行");
    expect(text).toContain("另有 1 行不计入：一侧失败或 0 命中");
  });

  test("summaryOf 把 3000ms 算超时（含等于）", () => {
    const report = fixedReport();
    const slow: MessageReport = {
      ...report,
      kev: { ...report.kev, durationMs: 3000 },
      jev: { ...report.jev, durationMs: 2999 },
    };
    const text = summaryOf([slow], summarizeCalibration([]));

    expect(text).toContain("超 3000ms: Kev-4b 1/1，jev 0/1");
  });
});

describe("requestSummaryOf", () => {
  test("统计请求数、耗时分布、失败与超 3000ms 次数", () => {
    const text = requestSummaryOf(
      [
        { durationMs: 900, ok: true },
        { durationMs: 3000, ok: false },
      ],
      [{ durationMs: 400, ok: true }],
    );

    expect(text).toContain("单请求 Kev-4b: 2 次请求，n=2 min=900.000 ");
    expect(text).toContain("失败 1 次，≥3000ms 1 次");
    expect(text).toContain("单请求 jev   : 1 次请求，n=1 min=400.000 ");
    expect(text).toContain("失败 0 次，≥3000ms 0 次");
  });
});
