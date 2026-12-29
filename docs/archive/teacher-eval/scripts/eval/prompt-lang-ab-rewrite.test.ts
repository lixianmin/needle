import { describe, expect, test } from "bun:test";

import {
  buildRewriteSamples,
  fitLength,
  REWRITE_CRITERIA,
  rewriteQuestionOf,
  rewriteStateOf,
  validateRewriteSamples,
} from "./prompt-lang-ab-rewrite.ts";

describe("rewrite 样本", () => {
  test("构造 50 条、五类各 10 条并通过校验", () => {
    const samples = buildRewriteSamples();

    expect(samples).toHaveLength(50);
    expect(validateRewriteSamples(samples)).toStrictEqual([]);
    const counts = new Map<string, number>();
    for (const sample of samples) {
      counts.set(sample.category, (counts.get(sample.category) ?? 0) + 1);
    }

    expect([...counts.entries()].sort()).toStrictEqual([
      ["coreference", 10],
      ["empty-history", 10],
      ["long-input", 10],
      ["self-contained", 10],
      ["temporal", 10],
    ]);
  });

  test("覆盖生产反例与 120 字边界两侧", () => {
    const samples = buildRewriteSamples();
    const questions = samples.map((sample) => sample.question).join("\n");
    expect(questions).toContain("刚刚提到的那些方法");
    expect(questions).toContain("咱们这里面");

    const lengths = samples
      .filter((sample) => sample.category === "long-input")
      .map((sample) => Array.from(sample.question).length);
    expect(lengths.some((length) => length <= 120)).toBe(true);
    expect(lengths.some((length) => length > 120)).toBe(true);
  });

  test("空历史样本的 state 带无历史占位", () => {
    const sample = buildRewriteSamples().find((item) => item.category === "empty-history");
    expect(sample?.history).toStrictEqual([]);
    expect(sample?.state).toBe(rewriteStateOf([]));
    expect(sample?.state).toContain("（没有历史。）");
  });

  test("rewriteStateOf 按角色渲染用户与助手行", () => {
    expect(
      rewriteStateOf([
        { role: "user", text: "问" },
        { role: "assistant", text: "答" },
      ]),
    ).toBe("对话历史（从早到晚）：\n用户：问\n助手：答");
  });

  test("样本 id、历史、state 与构造理由精确", () => {
    const samples = buildRewriteSamples();
    expect(samples.map((sample) => sample.id)).toStrictEqual(
      Array.from({ length: 50 }, (_, index) => `rw-${String(index + 1).padStart(2, "0")}`),
    );
    expect(samples[0]?.id).toBe("rw-01");
    expect(samples[0]?.history).toStrictEqual([
      { role: "user", text: "上下文窗口是什么" },
      { role: "assistant", text: "窗口限制一次能放多少内容。" },
    ]);
    expect(samples[0]?.state).toBe(
      "对话历史（从早到晚）：\n用户：上下文窗口是什么\n助手：窗口限制一次能放多少内容。",
    );
    expect(samples[0]?.reason).toBe("独立问句，历史不参与语义");
    expect(samples[10]?.reason).toBe(
      "时间指代，需靠历史确定所指（生产实测反例：带「刚刚提到的那些方法」）",
    );
    expect(samples[20]?.reason).toBe(
      "指代消解，需靠历史确定对象（生产实测反例：带「咱们这里面」）",
    );

    const longSamples = samples.filter((sample) => sample.category === "long-input");
    expect(longSamples[0]?.id).toBe("rw-41");
    expect(longSamples[0]?.state).toBe(
      "对话历史（从早到晚）：\n用户：检索配置怎么调？\n助手：先看 timeout 和候选条数。",
    );
    const at120 = longSamples.find((sample) => Array.from(sample.question).length === 120);
    const over120 = longSamples.find((sample) => Array.from(sample.question).length === 121);
    expect(at120?.reason).toBe("长输入边界：120 字（≤120，LONG_INPUT_CHARS=120）");
    expect(over120?.reason).toBe("长输入边界：121 字（>120，LONG_INPUT_CHARS=120）");
  });

  test("fitLength 精确补齐码点长度并处理末尾逗号", () => {
    for (const target of [10, 12, 40, 120]) {
      const fitted = fitLength("测试问题", target);
      expect(Array.from(fitted)).toHaveLength(target);
      expect(fitted.endsWith("。")).toBe(true);
    }

    expect(fitLength("已经刚好十四个字。", 8)).toBe("已经刚好十四个。");
    expect(fitLength("甲。", 10)).toBe("甲，并说明原理、适。");
    expect(fitLength("甲", 10)).toBe("甲，并说明原理、适。");
    expect(fitLength("甲，，", 4)).toBe("甲，，。");
    expect(fitLength("甲乙丙，丁", 5)).toBe("甲乙丙。");
  });

  test("两侧 criteria 不同、question 由 criteria 与问题组成", () => {
    const zh = REWRITE_CRITERIA.zh;
    const en = REWRITE_CRITERIA.en;
    expect(zh.true).not.toBe(en.true);
    expect(zh.false).not.toBe(en.false);
    expect(zh.true).toContain("对话历史");
    expect(en.true).toContain("conversation history");

    const zhQuestion = rewriteQuestionOf("问题", zh);
    const enQuestion = rewriteQuestionOf("问题", en);
    expect(zhQuestion.self_contained?.type).toBe("noul");
    expect(zhQuestion.self_contained?.instructions?.question).toBe("问题");
    expect(enQuestion.self_contained?.instructions?.question).toBe("问题");
    expect(zhQuestion.self_contained?.criteria).toStrictEqual({ true: zh.true, false: zh.false });
    expect(enQuestion.self_contained?.criteria).toStrictEqual({ true: en.true, false: en.false });
  });

  test("校验能报出重复 id、gold 不符、缺字段与计数错误", () => {
    const base = buildRewriteSamples();
    const broken = base.slice(0, 2).map((sample) => ({ ...sample }));
    broken[1] = { ...broken[1]!, id: broken[0]!.id, gold: !broken[1]!.gold };
    const errors = validateRewriteSamples(broken);
    expect(errors.some((error) => error.includes("重复 id"))).toBe(true);
    expect(errors.some((error) => error.includes("gold"))).toBe(true);
    expect(errors.some((error) => error.includes("应为 50 条"))).toBe(true);

    const noReason = { ...base[0]!, reason: " " };
    expect(validateRewriteSamples([noReason]).some((error) => error.includes("构造理由"))).toBe(
      true,
    );

    const badState = { ...base[0]!, state: "bad" };
    expect(validateRewriteSamples([badState]).some((error) => error.includes("state"))).toBe(true);

    const emptyWithHistory = {
      ...base.find((sample) => sample.category === "empty-history")!,
      history: [{ role: "user" as const, text: "hi" }],
    };
    expect(
      validateRewriteSamples([emptyWithHistory]).some((error) => error.includes("空历史")),
    ).toBe(true);

    const missingHistory = {
      ...base.find((sample) => sample.category === "self-contained")!,
      history: [],
    };
    expect(validateRewriteSamples([missingHistory]).some((error) => error.includes("缺历史"))).toBe(
      true,
    );

    const blankQuestion = { ...base[0]!, question: " " };
    expect(validateRewriteSamples([blankQuestion]).some((error) => error.includes("缺问题"))).toBe(
      true,
    );

    expect(errors).toContain("rewrite 类别 self-contained 应为 10 条，实际 2");
  });

  test("缺反例与边界不足都会报错", () => {
    const base = buildRewriteSamples();
    const withoutTemporal = base.map((sample) =>
      sample.category === "temporal" ? { ...sample, question: "独立问题" } : sample,
    );
    expect(
      validateRewriteSamples(withoutTemporal).some((error) => error.includes("刚刚提到")),
    ).toBe(true);

    const shortLong = base.map((sample) =>
      sample.category === "long-input" ? { ...sample, question: "短问题" } : sample,
    );
    expect(validateRewriteSamples(shortLong).some((error) => error.includes(">120"))).toBe(true);

    const longOnly = base.map((sample) =>
      sample.category === "long-input" ? { ...sample, question: fitLength("问题", 130) } : sample,
    );
    expect(validateRewriteSamples(longOnly).some((error) => error.includes("≤120"))).toBe(true);

    const withoutCoreferencePhrase = base.map((sample) =>
      sample.category === "coreference" ? { ...sample, question: "独立问题" } : sample,
    );
    expect(
      validateRewriteSamples(withoutCoreferencePhrase).some((error) =>
        error.includes("咱们这里面"),
      ),
    ).toBe(true);

    const splitPhrase = base.map((sample, index) => {
      if (index === 10) {
        return { ...sample, question: "刚刚提到" };
      }

      if (index === 11) {
        return { ...sample, question: "的那些方法" };
      }

      return sample.category === "temporal" ? { ...sample, question: "独立问题" } : sample;
    });
    expect(validateRewriteSamples(splitPhrase).some((error) => error.includes("刚刚提到"))).toBe(
      true,
    );

    const exactly120 = base.map((sample) =>
      sample.category === "long-input" ? { ...sample, question: fitLength("问题", 120) } : sample,
    );
    expect(validateRewriteSamples(exactly120)).toStrictEqual(["长输入边界未覆盖 >120 字一侧"]);
  });
});
