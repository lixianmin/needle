import { describe, expect, test } from "bun:test";

import {
  allEvidenceAtKOf,
  evidenceRecallAtKOf,
  missingGoldUnitIdsOf,
  missesAtKOf,
  type RecallArmScore,
  recallScoresOf,
  recallTableMarkdownOf,
  sampleWithSeed,
} from "./recall.ts";

describe("sampleWithSeed", () => {
  test("同 seed 可复现、按 limit 截断且不改原数组", () => {
    const items = ["a", "b", "c", "d", "e", "f"];
    const first = sampleWithSeed(items, 3, 1);
    const second = sampleWithSeed(items, 3, 1);
    expect(first).toStrictEqual(second);
    expect(first).toHaveLength(3);
    expect(new Set(first).size).toBe(3);
    expect(items).toStrictEqual(["a", "b", "c", "d", "e", "f"]);
    expect(sampleWithSeed([], 10, 1)).toStrictEqual([]);
    expect(sampleWithSeed(items, 0, 1)).toStrictEqual([]);
    expect(sampleWithSeed(items, 10, 1)).toHaveLength(6);
  });
});

describe("Recall@k 与 AllEvidence@k", () => {
  test("段级 Recall 只看 top-k、按去重 gold 计且无 gold 记 1", () => {
    const evidence = Array.from({ length: 11 }, (_, index) => `u${String(index)}`);
    expect(evidenceRecallAtKOf(evidence, ["u0", "u7"], 8)).toBe(1);
    expect(evidenceRecallAtKOf(evidence, ["u0", "u8"], 8)).toBe(0.5);
    expect(evidenceRecallAtKOf(evidence, ["u0", "u8"], 10)).toBe(1);
    expect(evidenceRecallAtKOf(evidence, ["u8"], 8)).toBe(0);
    expect(evidenceRecallAtKOf(evidence, ["missing", "u0", "u0"], 8)).toBe(0.5);
    expect(evidenceRecallAtKOf([], [], 8)).toBe(1);
    expect(evidenceRecallAtKOf(evidence, ["u0"], 0)).toBe(0);
    expect(evidenceRecallAtKOf(evidence, ["u0"], -1)).toBe(0);
    expect(evidenceRecallAtKOf(["u0", "u0"], ["u0", "u0"], 1)).toBe(1);
  });

  test("AllEvidence 全部 gold 进入 top-k 才记 1", () => {
    const evidence = Array.from({ length: 11 }, (_, index) => `u${String(index)}`);
    expect(allEvidenceAtKOf(evidence, ["u0", "u7"], 8)).toBe(1);
    expect(allEvidenceAtKOf(evidence, ["u0", "u8"], 8)).toBe(0);
    expect(allEvidenceAtKOf(evidence, ["u0", "u8"], 10)).toBe(1);
    expect(allEvidenceAtKOf(evidence, [], 8)).toBe(1);
    expect(allEvidenceAtKOf([], ["u0"], 8)).toBe(0);
    expect(allEvidenceAtKOf(["u9", "u0"], ["u0", "u9"], 2)).toBe(1);
  });

  test("漏召回明细按首次出现顺序去重", () => {
    expect(missingGoldUnitIdsOf(["u0", "u1"], ["u2", "u0", "u2", "u3"], 1)).toStrictEqual([
      "u2",
      "u3",
    ]);
    expect(missingGoldUnitIdsOf(["u0", "u1"], ["u0"], 1)).toStrictEqual([]);
    expect(missingGoldUnitIdsOf(["u0"], ["u0"], 0)).toStrictEqual(["u0"]);
  });
});

describe("recallScoresOf 按臂汇总", () => {
  const questions = new Map([
    [
      "q1",
      {
        id: "q1",
        goldUnitIds: ["u0", "u1"],
      },
    ],
    [
      "q2",
      {
        id: "q2",
        goldUnitIds: ["u0", "u9"],
      },
    ],
  ]);
  const evidence = Array.from({ length: 10 }, (_, index) => `u${String(index)}`);
  const turns = [
    { arm: "SAG-1", questionId: "q1", evidenceUnitIds: evidence },
    { arm: "SAG-1", questionId: "q2", evidenceUnitIds: evidence },
    { arm: "SAG-1", questionId: "missing", evidenceUnitIds: [] },
    { arm: "Bitter-3", questionId: "q1", evidenceUnitIds: ["u0"] },
    { arm: "Bitter-3", questionId: "q2", evidenceUnitIds: ["u0"] },
  ];

  test("同时汇总 k=8/10 并逐题列漏召回", () => {
    const scores = recallScoresOf(turns, questions);
    expect(scores.map((score) => score.arm)).toStrictEqual(["SAG-1", "Bitter-3"]);
    const sag = scores[0];
    expect(sag?.turns).toBe(3);
    expect(sag?.metrics).toStrictEqual([
      { k: 8, recall: 0.75, allEvidence: 0.5 },
      { k: 10, recall: 1, allEvidence: 1 },
    ]);
    expect(sag?.misses).toStrictEqual([{ questionId: "q2", k: 8, missingUnitIds: ["u9"] }]);

    const bitter = scores[1];
    expect(bitter?.turns).toBe(2);
    expect(bitter?.metrics).toStrictEqual([
      { k: 8, recall: 0.5, allEvidence: 0 },
      { k: 10, recall: 0.5, allEvidence: 0 },
    ]);
    expect(bitter?.misses).toHaveLength(4);
    expect(missesAtKOf(bitter as RecallArmScore, 8)).toStrictEqual([
      { questionId: "q1", k: 8, missingUnitIds: ["u1"] },
      { questionId: "q2", k: 8, missingUnitIds: ["u9"] },
    ]);
  });

  test("没有轮次时回空数组，空 gold 题记满分", () => {
    expect(recallScoresOf([], questions)).toStrictEqual([]);
    const scores = recallScoresOf(
      [{ arm: "A", questionId: "empty", evidenceUnitIds: [] }],
      new Map([["empty", { id: "empty", goldUnitIds: [] }]]),
      [8],
    );
    expect(scores).toStrictEqual([
      {
        arm: "A",
        turns: 1,
        metrics: [{ k: 8, recall: 1, allEvidence: 1 }],
        misses: [],
      },
    ]);
  });

  test("某臂有轮次但没有元数据时指标为 0", () => {
    const scores = recallScoresOf(
      [{ arm: "A", questionId: "missing", evidenceUnitIds: ["u0"] }],
      questions,
      [8],
    );
    expect(scores).toStrictEqual([
      { arm: "A", turns: 1, metrics: [{ k: 8, recall: 0, allEvidence: 0 }], misses: [] },
    ]);
  });
});

describe("recallTableMarkdownOf", () => {
  test("按 k 生成两行指标表，缺指标的 k 写 -", () => {
    const table = recallTableMarkdownOf([
      {
        arm: "SAG-1",
        turns: 2,
        metrics: [
          { k: 8, recall: 0.975, allEvidence: 0.95 },
          { k: 10, recall: 1, allEvidence: 1 },
        ],
        misses: [],
      },
      {
        arm: "shallow-2",
        turns: 2,
        metrics: [{ k: 8, recall: 1, allEvidence: 1 }],
        misses: [],
      },
    ]);
    expect(table).toBe(
      [
        "| 指标 | SAG-1 | shallow-2 |",
        "| --- | ---: | ---: |",
        "| Recall@8 | 0.975 | 1.000 |",
        "| AllEvidence@8 | 0.950 | 1.000 |",
        "| Recall@10 | 1.000 | - |",
        "| AllEvidence@10 | 1.000 | - |",
        "",
      ].join("\n"),
    );
  });
});
