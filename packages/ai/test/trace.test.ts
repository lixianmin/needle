import { describe, expect, test } from "bun:test";

import { SearchTrace } from "../src/agent-tools/sag/search-trace.js";
import {
  EVIDENCE_THRESHOLDS,
  evidenceThresholdOf,
  EXCERPT_CHARS,
  excerptOf,
  pageOf,
  retrievalTraceOf,
} from "../src/agent-tools/sag/trace.js";
import type { Candidate } from "../src/agent-tools/sag/types.js";

function candidate(id: string, overrides: Partial<Candidate> = {}): Candidate {
  return {
    id,
    documentId: "unit-1",
    parentUnitId: "unit-1",
    title: "第一章 窗口",
    heading: "窗口大小",
    content: "  上下文窗口决定了模型一次能看多少内容。  ",
    position: "12",
    bm25: -3.5,
    score: 0.8,
    order: 0,
    hash: "",
    ...overrides,
  };
}

async function clockPast(floor: number): Promise<void> {
  while (Date.now() <= floor) {
    await Bun.sleep(1);
  }
}

describe("pageOf / excerptOf", () => {
  test("position 是页码就解析成数字，没有 / 不是数字按 0", () => {
    expect(pageOf("12")).toBe(12);
    expect(pageOf(undefined)).toBe(0);
    expect(pageOf("")).toBe(0);
    expect(pageOf("第一页")).toBe(0);
  });

  test("摘要按码点截断并补省略号，短文本原样", () => {
    expect(excerptOf("  短文本  ")).toBe("短文本");
    const long = "字".repeat(EXCERPT_CHARS + 3);

    expect(excerptOf(long)).toBe(`${"字".repeat(EXCERPT_CHARS)}…`);
    expect(Array.from(excerptOf(long))).toHaveLength(EXCERPT_CHARS + 1);
  });
});

describe("retrievalTraceOf", () => {
  test("两轮 hop 映射成协议的两轮：关键词、种子、候选、证据、耗时都对上", async () => {
    const first = candidate("c1", { documentId: "unit-1" });
    const second = candidate("c2", {
      documentId: "unit-2",
      position: undefined,
      bm25: -1.2,
      score: 0.3,
    });
    const traceFloor = Date.now();
    const trace = new SearchTrace(["上下文 窗口"], ["上下文", "窗口"]);
    const traceCeil = Date.now();
    trace.record(0, [first, second], [], [first], [second.id], [first, second]);
    trace.record(1, [first], [{ term: "预算", kind: "word", score: 1.5 }], [second], [], [first]);
    await clockPast(traceCeil);

    const before = Date.now();
    const mapped = retrievalTraceOf(trace, "systemone", 0.5, false);
    const after = Date.now();

    expect(mapped.scorer).toBe("systemone");
    expect(mapped.degraded).toBe(false);
    expect(mapped.queries).toStrictEqual(["上下文 窗口"]);
    expect(mapped.durationMs).toBeGreaterThanOrEqual(before - traceCeil);
    expect(mapped.durationMs).toBeLessThanOrEqual(after - traceFloor);
    expect(mapped.rounds.map((round) => round.round)).toStrictEqual([1, 2]);
    expect(mapped.rounds[0]?.queryTokens).toStrictEqual(["上下文", "窗口"]);
    expect(mapped.rounds[0]?.seeds).toStrictEqual([]);
    expect(mapped.rounds[0]?.candidates).toStrictEqual([
      {
        unitId: "unit-1",
        page: 12,
        bm25: 3.5,
        score: 0.8,
        excerpt: excerptOf("  上下文窗口决定了模型一次能看多少内容。  "),
      },
      {
        unitId: "unit-2",
        page: 0,
        bm25: 1.2,
        score: 0.3,
        excerpt: excerptOf("  上下文窗口决定了模型一次能看多少内容。  "),
      },
    ]);
    expect(mapped.rounds[0]?.evidenceUnitIds).toStrictEqual(["unit-1"]);
    expect(mapped.rounds[1]?.queryTokens).toStrictEqual(["上下文", "窗口", "预算"]);
    expect(mapped.rounds[1]?.seeds).toStrictEqual(["预算"]);
    expect(mapped.rounds[1]?.candidates[0]?.page).toBe(12);
  });

  test("候选按 score 降序输出（同分 bm25 降序）", () => {
    const low = candidate("c1", { documentId: "unit-1", score: 0.2, bm25: -9 });
    const high = candidate("c2", { documentId: "unit-2", score: 0.9, bm25: -1 });
    const sameA = candidate("c3", { documentId: "unit-3", score: 0.5, bm25: -2 });
    const sameB = candidate("c4", { documentId: "unit-4", score: 0.5, bm25: -4 });
    const trace = new SearchTrace(["窗口"], ["窗口"]);
    trace.record(0, [low, high, sameA, sameB], [], [], [], [low, high, sameA, sameB]);

    const mapped = retrievalTraceOf(trace, "systemone", 0.5, false);

    expect(mapped.rounds[0]?.candidates.map((row) => row.unitId)).toStrictEqual([
      "unit-2",
      "unit-4",
      "unit-3",
      "unit-1",
    ]);
  });

  test("被跳过评判的候选原样带上；跳过 0 条时不写这个键", () => {
    const first = candidate("c1");
    const withSkipped = new SearchTrace(["窗口"], ["窗口"]);
    withSkipped.record(0, [first], [], [], ["c9"], [first]);

    expect(retrievalTraceOf(withSkipped, "systemone", 0.5, false).rounds[0]?.skipped).toStrictEqual(
      ["c9"],
    );

    const quiet = new SearchTrace(["窗口"], ["窗口"]);
    quiet.record(0, [first], [], [], [], [first]);
    const round = retrievalTraceOf(quiet, "systemone", 0.5, false).rounds[0];

    expect({ ...round, durationMs: 0 }).toStrictEqual({
      round: 1,
      queryTokens: ["窗口"],
      seeds: [],
      candidates: [
        {
          unitId: "unit-1",
          page: 12,
          bm25: 3.5,
          score: 0.8,
          excerpt: excerptOf("  上下文窗口决定了模型一次能看多少内容。  "),
        },
      ],
      evidenceUnitIds: ["unit-1"],
      durationMs: 0,
    });
    expect("skipped" in (round ?? {})).toBe(false);
  });

  test("没有 hop：轮次为空，不影响整帧", () => {
    const mapped = retrievalTraceOf(new SearchTrace(["窗口"], ["窗口"]), "local", 0.5, false);

    expect({ ...mapped, durationMs: 0 }).toStrictEqual({
      scorer: "local",
      degraded: false,
      truncated: false,
      queries: ["窗口"],
      rounds: [],
      durationMs: 0,
    });
  });

  test("到点截断：顶层带 truncated，与 degraded 同级", () => {
    const trace = new SearchTrace(["窗口"], ["窗口"]);
    trace.record(0, [candidate("c1")], [], [], [], [candidate("c1")]);

    const mapped = retrievalTraceOf(trace, "systemone", 0.5, true);

    expect(mapped.truncated).toBe(true);
    expect(mapped.degraded).toBe(false);
  });

  test("失败轮次：reason 与 attempts 原样带上，没有候选也不编", () => {
    const trace = new SearchTrace(["窗口"], ["窗口"]);
    trace.record(0, [candidate("c1")], [], [], [], [candidate("c1")]);
    trace.recordFailure(1, "timeout", 4);
    trace.recordFailure(2, "deadline");

    const mapped = retrievalTraceOf(trace, "systemone", 0.5, true);
    const failed = mapped.rounds[1];

    expect(failed?.reason).toBe("timeout");
    expect(failed?.attempts).toBe(4);
    expect(failed?.candidates).toStrictEqual([]);
    expect(mapped.rounds[2]?.reason).toBe("deadline");
    expect("attempts" in (mapped.rounds[2] ?? {})).toBe(false);
    expect("reason" in (mapped.rounds[0] ?? {})).toBe(false);
  });
});

describe("evidenceThresholdOf", () => {
  test("缺省按 client 取 0.5 / 0.16 / 0.5", () => {
    expect(EVIDENCE_THRESHOLDS.siliconflow).toBeCloseTo(0.5, 10);
    expect(EVIDENCE_THRESHOLDS.opencode).toBeCloseTo(0.16, 10);
    expect(evidenceThresholdOf()).toBeCloseTo(0.5, 10);
    expect(evidenceThresholdOf("opencode")).toBeCloseTo(0.16, 10);
    expect(evidenceThresholdOf("tiny")).toBe(0.5);
  });

  test("显式阈值优先，写坏 / 越界回 client 缺省", () => {
    expect(evidenceThresholdOf("opencode", 0.4)).toBeCloseTo(0.4, 10);
    expect(evidenceThresholdOf("siliconflow", "0.2")).toBeCloseTo(0.2, 10);
    expect(evidenceThresholdOf("opencode", "abc")).toBeCloseTo(0.16, 10);
    expect(evidenceThresholdOf("opencode", "0")).toBeCloseTo(0.16, 10);
    expect(evidenceThresholdOf("opencode", "-1")).toBeCloseTo(0.16, 10);
    expect(evidenceThresholdOf("opencode", "3")).toBeCloseTo(0.16, 10);
    expect(evidenceThresholdOf("opencode", "  ")).toBeCloseTo(0.16, 10);
  });
});
