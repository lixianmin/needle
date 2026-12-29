import { describe, expect, test } from "bun:test";

import { CRITERION, SCORE_NOTE } from "@needle/ai/node";
import {
  buildSagSamples,
  SAG_CRITERIA,
  SAG_CRITERION_ZH,
  SAG_FALSE_EN,
  SAG_FALSE_ZH,
  SAG_SCORE_NOTE_ZH,
  SAG_TRUE_EN,
  SAG_TRUE_ZH,
  sagKeyOf,
  sagQuestionOf,
  sagStateOf,
  validateSagSamples,
} from "./prompt-lang-ab-sag.ts";

describe("SAG judge 样本", () => {
  test("构造 50 条、四类数量正确并通过校验", () => {
    const samples = buildSagSamples();

    expect(samples).toHaveLength(50);
    expect(validateSagSamples(samples)).toStrictEqual([]);
    expect(samples[0]?.id).toBe("sag-01");
    expect(samples[0]?.candidate.id).toBe("s01");
    expect(samples[0]?.candidate.heading).toBe("WAL");
    expect(samples[38]?.id).toBe("sag-39");
    expect(samples[38]?.candidate.id).toBe("s39");
    expect(samples[38]?.evidence).toStrictEqual([
      {
        title: "opencode 配置",
        passage: "systemone 路径是 /inference/go/systemone/v1/systemone。",
        heading: "接入",
        previousScore: 0.4,
      },
    ]);
    const withoutPrevious = samples.find(
      (sample) =>
        sample.evidence.length > 0 &&
        sample.evidence.every((item) => item.previousScore === undefined),
    )!;
    expect(withoutPrevious.evidence.every((item) => !Object.hasOwn(item, "previousScore"))).toBe(
      true,
    );
    const counts = new Map<string, number>();
    for (const sample of samples) {
      counts.set(sample.category, (counts.get(sample.category) ?? 0) + 1);
    }

    expect([...counts.entries()].sort()).toStrictEqual([
      ["background-noise", 13],
      ["necessary-fact", 13],
      ["other-passage-fact", 12],
      ["wrong-entity", 12],
    ]);
  });

  test("必要事实 gold=true，其余三类 gold=false；部分样本带证据分数说明", () => {
    const samples = buildSagSamples();
    for (const sample of samples) {
      expect(sample.gold).toBe(sample.category === "necessary-fact");
    }

    const withNote = samples.filter(
      (sample) =>
        (JSON.parse(sample.state) as Record<string, unknown>).evidence_score_note !== undefined,
    );
    const withoutNote = samples.filter(
      (sample) =>
        (JSON.parse(sample.state) as Record<string, unknown>).evidence_score_note === undefined,
    );
    expect(withNote.length).toBeGreaterThan(0);
    expect(withoutNote.length).toBeGreaterThan(0);
    expect(withNote[0]?.state).toContain(SCORE_NOTE);
  });

  test("sagStateOf 按 previousScore 决定是否带说明，并支持替换译本说明", () => {
    const evidence = [{ title: "T", passage: "P", heading: "H", previousScore: 0.25 }];
    const en = JSON.parse(sagStateOf("Q", evidence)) as Record<string, unknown>;
    expect(en.original_question).toBe("Q");
    expect(en.evidence_score_note).toBe(SCORE_NOTE);
    expect(en.previously_retrieved_evidence).toStrictEqual([
      { title: "T", passage: "P", heading: "H", previous_jev_score: 0.25 },
    ]);

    const withHeading = JSON.parse(
      sagStateOf("Q", [{ title: "T", passage: "P", heading: "H" }]),
    ) as Record<string, unknown>;
    expect(withHeading.previously_retrieved_evidence).toStrictEqual([
      { title: "T", passage: "P", heading: "H" },
    ]);
    const emptyHeading = JSON.parse(
      sagStateOf("Q", [{ title: "T", passage: "P", heading: "" }]),
    ) as Record<string, unknown>;
    expect(emptyHeading.previously_retrieved_evidence).toStrictEqual([
      { title: "T", passage: "P" },
    ]);
    const sentinelHeading = JSON.parse(
      sagStateOf("Q", [{ title: "T", passage: "P", heading: "Stryker was here!" }]),
    ) as Record<string, unknown>;
    expect(sentinelHeading.previously_retrieved_evidence).toStrictEqual([
      { title: "T", passage: "P", heading: "Stryker was here!" },
    ]);

    const zh = JSON.parse(sagStateOf("Q", evidence, SAG_SCORE_NOTE_ZH)) as Record<string, unknown>;
    expect(zh.evidence_score_note).toBe(SAG_SCORE_NOTE_ZH);

    const noScore = JSON.parse(sagStateOf("Q", [{ title: "T", passage: "P" }])) as Record<
      string,
      unknown
    >;
    expect(noScore.evidence_score_note).toBeUndefined();
    expect(noScore.previously_retrieved_evidence).toStrictEqual([{ title: "T", passage: "P" }]);
  });

  test("两侧 criteria 原文与译本齐全且不同", () => {
    expect(SAG_CRITERIA.en.criterion).toBe(CRITERION);
    expect(SAG_CRITERIA.en.scoreNote).toBe(SCORE_NOTE);
    expect(SAG_CRITERIA.en.trueCriterion).toBe(SAG_TRUE_EN);
    expect(SAG_CRITERIA.en.falseCriterion).toBe(SAG_FALSE_EN);
    expect(SAG_CRITERIA.zh.criterion).toBe(SAG_CRITERION_ZH);
    expect(SAG_CRITERIA.zh.trueCriterion).toBe(SAG_TRUE_ZH);
    expect(SAG_CRITERIA.zh.falseCriterion).toBe(SAG_FALSE_ZH);
    expect(SAG_CRITERIA.zh.scoreNote).toBe(SAG_SCORE_NOTE_ZH);
    expect(SAG_CRITERIA.zh.criterion).not.toBe(SAG_CRITERIA.en.criterion);
  });

  test("sagQuestionOf 带键、候选标题与正文，heading 为空串时省略", () => {
    const criteria = SAG_CRITERIA.en;
    const withHeading = sagQuestionOf(
      { id: "s01", title: "标题", content: "正文", heading: "小节" },
      criteria,
    );
    const question = withHeading.candidate_s01;
    expect(question?.type).toBe("noul");
    expect(question?.instructions).toStrictEqual({
      question: CRITERION,
      candidate_title: "标题",
      candidate_passage: "正文",
      candidate_heading: "小节",
    });
    expect(question?.criteria).toStrictEqual({
      true: SAG_TRUE_EN,
      false: SAG_FALSE_EN,
    });

    const noHeading = sagQuestionOf(
      { id: "s02", title: "标题", content: "正文", heading: "" },
      SAG_CRITERIA.zh,
    );
    expect(noHeading.candidate_s02?.instructions?.candidate_heading).toBeUndefined();
    expect(Object.hasOwn(noHeading.candidate_s02?.instructions ?? {}, "candidate_heading")).toBe(
      false,
    );
    const missingHeading = sagQuestionOf({ id: "s03", title: "标题", content: "正文" }, criteria);
    expect(missingHeading.candidate_s03?.instructions).toStrictEqual({
      question: CRITERION,
      candidate_title: "标题",
      candidate_passage: "正文",
    });
    expect(
      Object.hasOwn(missingHeading.candidate_s03?.instructions ?? {}, "candidate_heading"),
    ).toBe(false);
    expect(sagKeyOf("s02")).toBe("candidate_s02");
  });

  test("校验能报出重复 id、gold 不符、缺字段、state 与说明错误及计数错误", () => {
    const base = buildSagSamples();
    const broken = base.slice(0, 2).map((sample) => ({ ...sample }));
    broken[1] = {
      ...broken[1]!,
      id: broken[0]!.id,
      gold: !broken[1]!.gold,
    };
    const errors = validateSagSamples(broken);
    expect(errors.some((error) => error.includes("重复 id"))).toBe(true);
    expect(errors.some((error) => error.includes("gold"))).toBe(true);
    expect(errors.some((error) => error.includes("应为 50 条"))).toBe(true);

    const badQuery = { ...base[0]!, query: " ", candidate: { ...base[0]!.candidate, content: "" } };
    const badQueryErrors = validateSagSamples([badQuery]);
    expect(badQueryErrors.some((error) => error.includes("缺问题"))).toBe(true);
    expect(badQueryErrors.some((error) => error.includes("缺候选内容"))).toBe(true);
    expect(badQueryErrors.some((error) => error.includes("缺问题或构造理由"))).toBe(true);

    const blankReason = { ...base[0]!, reason: " " };
    expect(
      validateSagSamples([blankReason]).some((error) => error.includes("缺问题或构造理由")),
    ).toBe(true);

    const emptyCandidateId = {
      ...base[0]!,
      candidate: { ...base[0]!.candidate, id: "" },
    };
    expect(
      validateSagSamples([emptyCandidateId]).some((error) => error.includes("缺候选内容")),
    ).toBe(true);

    const blankContent = {
      ...base[0]!,
      candidate: { ...base[0]!.candidate, content: " " },
    };
    expect(validateSagSamples([blankContent]).some((error) => error.includes("缺候选内容"))).toBe(
      true,
    );

    const badState = { ...base[0]!, state: "{}" };
    expect(validateSagSamples([badState]).some((error) => error.includes("state"))).toBe(true);

    const noteSample = base.find((sample) =>
      sample.evidence.some((item) => item.previousScore !== undefined),
    )!;
    const missingNoteState = {
      ...noteSample,
      state: sagStateOf(noteSample.query, noteSample.evidence, "other"),
    };
    // state 与默认英文说明不一致会被报出；同时改掉 evidence 让 note 判定不一致
    expect(validateSagSamples([missingNoteState]).some((error) => error.includes("state"))).toBe(
      true,
    );

    const unbumpNote = {
      ...noteSample,
      state: JSON.stringify({
        original_question: noteSample.query,
        previously_retrieved_evidence: noteSample.evidence.map((item) => ({
          title: item.title,
          passage: item.passage,
          ...(item.heading === undefined ? {} : { heading: item.heading }),
          ...(item.previousScore === undefined ? {} : { previous_jev_score: item.previousScore }),
        })),
      }),
    };
    expect(
      validateSagSamples([unbumpNote]).some((error) =>
        error.includes("evidence_score_note 与 previousScore 不一致"),
      ),
    ).toBe(true);
  });

  test("缺任意类别都会给出数量错误", () => {
    const base = buildSagSamples();
    const withoutNecessary = base.filter((sample) => sample.category !== "necessary-fact");
    const errors = validateSagSamples(withoutNecessary);
    expect(errors.some((error) => error.includes("necessary-fact"))).toBe(true);
    const noiseIdx = base.findIndex((sample) => sample.category === "background-noise");
    const shortNoise = validateSagSamples(base.filter((_sample, index) => index !== noiseIdx));
    expect(shortNoise).toContain("SAG 类别 background-noise 应为 13 条，实际 12");

    for (const [category, count] of [
      ["background-noise", 13],
      ["wrong-entity", 12],
      ["other-passage-fact", 12],
    ] as const) {
      const missing = validateSagSamples(base.filter((sample) => sample.category !== category));
      expect(missing).toContain(`SAG 类别 ${category} 应为 ${String(count)} 条，实际 0`);
    }
  });
});
