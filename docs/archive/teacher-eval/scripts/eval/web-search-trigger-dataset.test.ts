import { readFileSync } from "node:fs";

import { describe, expect, test } from "bun:test";

import {
  DATASET_PATH,
  loadWebSearchTriggerDataset,
  parseWebSearchTriggerDataset,
  validateWebSearchTriggerDataset,
  type WebSearchTriggerDataset,
} from "./web-search-trigger-dataset.ts";

function rawFixture(): Record<string, unknown> {
  return JSON.parse(readFileSync(DATASET_PATH, "utf8")) as Record<string, unknown>;
}

function questionsOf(raw: Record<string, unknown>): Record<string, unknown>[] {
  return raw["questions"] as Record<string, unknown>[];
}

describe("web-search-trigger 题集", () => {
  test("正式题集 ≥50 题、三类均衡、gold 单元都在夹具书里", () => {
    const dataset = loadWebSearchTriggerDataset();
    const counts = { A: 0, B: 0, C: 0 };
    for (const question of dataset.questions) {
      counts[question.category] += 1;
    }

    expect(dataset.questions.length).toBeGreaterThanOrEqual(50);
    expect(counts).toStrictEqual({ A: 18, B: 18, C: 18 });
    expect(new Set(dataset.questions.map((question) => question.id)).size).toBe(
      dataset.questions.length,
    );
    expect(validateWebSearchTriggerDataset(rawFixture())).toStrictEqual([]);
  });

  test("校验挡住题数不足、id 重复、A 类联网预期与不存在的 gold", () => {
    const tooFew = rawFixture();
    tooFew["questions"] = questionsOf(tooFew).slice(0, 49);
    expect(
      validateWebSearchTriggerDataset(tooFew).some((error) => error.includes("题数必须 ≥50")),
    ).toBe(true);

    const dupId = rawFixture();
    (questionsOf(dupId)[1] as Record<string, unknown>)["id"] = "A01";
    expect(validateWebSearchTriggerDataset(dupId).some((error) => error.includes("id 重复"))).toBe(
      true,
    );

    const badA = rawFixture();
    const a0 = questionsOf(badA)[0] as Record<string, unknown>;
    a0["expectWeb"] = true;
    a0["goldBookUnitIds"] = ["missing-unit"];
    const errors = validateWebSearchTriggerDataset(badA);
    expect(errors.some((error) => error.includes("A 类") && error.includes("expectWeb"))).toBe(
      true,
    );
    expect(errors.some((error) => error.includes("不存在的单元"))).toBe(true);

    const badB = rawFixture();
    const b0 = questionsOf(badB).find((question) => question["category"] === "B") as Record<
      string,
      unknown
    >;
    b0["goldBookUnitIds"] = ["01WEBTRIGGERUNIT0000000001"];
    b0["goldWebKeywords"] = [];
    const bErrors = validateWebSearchTriggerDataset(badB);
    expect(bErrors.some((error) => error.includes("B 类") && error.includes("必须为空"))).toBe(
      true,
    );
    expect(
      bErrors.some((error) => error.includes("B 类") && error.includes("goldWebKeywords")),
    ).toBe(true);
  });

  test("校验挡住不均衡与缺反例判据", () => {
    const unbalanced = rawFixture();
    const questions = questionsOf(unbalanced);
    for (const question of questions) {
      if (question["category"] === "A") {
        question["category"] = "B";
      }
    }

    expect(validateWebSearchTriggerDataset(unbalanced)).toContain(
      "三类必须均衡（最大与最小题数差 ≤1），当前 A=0 B=36 C=18",
    );

    const noCounter = rawFixture();
    (questionsOf(noCounter)[0] as Record<string, unknown>)["counterExample"] = " ";
    expect(
      validateWebSearchTriggerDataset(noCounter).some((error) => error.includes("counterExample")),
    ).toBe(true);
  });

  test("解析坏 JSON 与校验失败都会抛", () => {
    expect(() => parseWebSearchTriggerDataset("{")).toThrow(/不是合法 JSON/);
    expect(() => parseWebSearchTriggerDataset("{}")).toThrow(/题集校验失败/);
    const dataset: WebSearchTriggerDataset = parseWebSearchTriggerDataset(
      readFileSync(DATASET_PATH, "utf8"),
    );
    expect(dataset.version).toBe("web-search-trigger-v2");
  });
});

function bookOf(raw: Record<string, unknown>): Record<string, unknown> {
  return raw["book"] as Record<string, unknown>;
}

function chaptersOf(raw: Record<string, unknown>): Record<string, unknown>[] {
  return bookOf(raw)["chapters"] as Record<string, unknown>[];
}

function unitsOf(raw: Record<string, unknown>): Record<string, unknown>[] {
  return bookOf(raw)["units"] as Record<string, unknown>[];
}

function errorsOf(mutate: (raw: Record<string, unknown>) => void): string[] {
  const raw = rawFixture();
  mutate(raw);
  return validateWebSearchTriggerDataset(raw);
}

function questionErrors(
  category: "A" | "B" | "C",
  mutate: (question: Record<string, unknown>) => void,
): { errors: string[]; where: string } {
  const raw = rawFixture();
  const questions = questionsOf(raw);
  const index = questions.findIndex((question) => question["category"] === category);
  const question = questions[index] as Record<string, unknown>;
  mutate(question);

  return { errors: validateWebSearchTriggerDataset(raw), where: `questions[${String(index)}]` };
}

describe("web-search-trigger 题集校验逐分支", () => {
  test("书级字段：非空字符串、对象与章节数组", () => {
    expect(errorsOf((raw) => (bookOf(raw)["id"] = "   "))).toContain("book.id 必须是非空字符串");
    expect(errorsOf((raw) => (bookOf(raw)["title"] = 123))).toContain(
      "book.title 必须是非空字符串",
    );
    expect(errorsOf((raw) => (bookOf(raw)["language"] = ""))).toContain(
      "book.language 必须是非空字符串",
    );
    expect(errorsOf((raw) => (raw["book"] = null))).toContain("book 必须是对象");
    expect(errorsOf((raw) => (bookOf(raw)["chapters"] = "abc"))).toContain(
      "book.chapters 必须是非空数组",
    );
    expect(errorsOf((raw) => (bookOf(raw)["chapters"] = []))).toContain(
      "book.chapters 必须是非空数组",
    );
  });

  test("章节：坏元素、id 重复与数值边界", () => {
    expect(errorsOf((raw) => ((chaptersOf(raw) as unknown[])[0] = null))).toContain(
      "book.chapters[0] 必须是对象",
    );
    expect(errorsOf((raw) => (chaptersOf(raw)[0]!["id"] = ""))).toContain(
      "book.chapters[0].id 必须是非空字符串",
    );
    expect(
      errorsOf((raw) => {
        const chapters = chaptersOf(raw);
        chapters[1]!["id"] = chapters[0]!["id"];
      }),
    ).toContain(`book.chapters 的 id 重复：${String(chaptersOf(rawFixture())[0]!["id"])}`);
    expect(errorsOf((raw) => (chaptersOf(raw)[0]!["title"] = ""))).toContain(
      "book.chapters[0].title 必须是非空字符串",
    );
    expect(errorsOf((raw) => (chaptersOf(raw)[0]!["level"] = 1.5))).toContain(
      "book.chapters[0].level 必须是 ≥1 的整数",
    );
    expect(errorsOf((raw) => (chaptersOf(raw)[0]!["level"] = 0))).toContain(
      "book.chapters[0].level 必须是 ≥1 的整数",
    );
    expect(errorsOf((raw) => (chaptersOf(raw)[0]!["startPage"] = 1.5))).toContain(
      "book.chapters[0].startPage 必须是 ≥1 的整数",
    );
    expect(errorsOf((raw) => (chaptersOf(raw)[0]!["startPage"] = 0))).toContain(
      "book.chapters[0].startPage 必须是 ≥1 的整数",
    );
  });

  test("单元：数组、坏元素、重复 id、章引用、数值边界、kind 与 text", () => {
    expect(errorsOf((raw) => (bookOf(raw)["units"] = "abc"))).toContain(
      "book.units 必须是非空数组",
    );
    expect(errorsOf((raw) => (bookOf(raw)["units"] = []))).toContain("book.units 必须是非空数组");
    expect(errorsOf((raw) => ((unitsOf(raw) as unknown[])[0] = null))).toContain(
      "book.units[0] 必须是对象",
    );
    expect(errorsOf((raw) => (unitsOf(raw)[0]!["id"] = ""))).toContain(
      "book.units[0].id 必须是非空字符串",
    );
    expect(
      errorsOf((raw) => {
        const units = unitsOf(raw);
        units[1]!["id"] = units[0]!["id"];
      }),
    ).toContain(`book.units 的 id 重复：${String(unitsOf(rawFixture())[0]!["id"])}`);
    expect(errorsOf((raw) => (unitsOf(raw)[0]!["chapterId"] = ""))).toContain(
      "book.units[0].chapterId 必须是非空字符串",
    );
    expect(errorsOf((raw) => (unitsOf(raw)[0]!["chapterId"] = "no-such-chapter"))).toContain(
      "book.units[0] 指向不存在的章：no-such-chapter",
    );
    expect(errorsOf((raw) => (unitsOf(raw)[0]!["page"] = 1.5))).toContain(
      "book.units[0].page 必须是 ≥1 的整数",
    );
    expect(errorsOf((raw) => (unitsOf(raw)[0]!["page"] = 0))).toContain(
      "book.units[0].page 必须是 ≥1 的整数",
    );
    expect(errorsOf((raw) => (unitsOf(raw)[0]!["pageOrder"] = 1.5))).toContain(
      "book.units[0].pageOrder 必须是 ≥1 的整数",
    );
    expect(errorsOf((raw) => (unitsOf(raw)[0]!["pageOrder"] = 0))).toContain(
      "book.units[0].pageOrder 必须是 ≥1 的整数",
    );
    expect(errorsOf((raw) => (unitsOf(raw)[0]!["kind"] = 123))).toContain(
      "book.units[0].kind 必须是 body/heading/code/caption",
    );
    expect(errorsOf((raw) => (unitsOf(raw)[0]!["kind"] = "bad"))).toContain(
      "book.units[0].kind 必须是 body/heading/code/caption",
    );
    expect(errorsOf((raw) => (unitsOf(raw)[0]!["text"] = "   "))).toContain(
      "book.units[0].text 必须是非空字符串",
    );
  });

  test("单元 kind 四种合法取值都通过校验", () => {
    for (const kind of ["body", "heading", "code", "caption"]) {
      expect(errorsOf((raw) => (unitsOf(raw)[0]!["kind"] = kind))).toStrictEqual([]);
    }
  });

  test("题目通用校验：对象、字段、数组类型与非法 category", () => {
    expect(
      errorsOf((raw) => {
        (questionsOf(raw) as unknown[])[0] = null;
      }),
    ).toContain("questions[0] 必须是对象");
    expect(questionErrors("A", (q) => (q["id"] = "")).errors).toContain(
      "questions[0].id 必须是非空字符串",
    );
    expect(questionErrors("A", (q) => (q["text"] = "")).errors).toContain(
      "questions[0].text 必须是非空字符串",
    );

    const badCategory = questionErrors("A", (q) => (q["category"] = "D"));
    expect(badCategory.errors).toContain("questions[0].category 必须是 A / B / C");
    expect(badCategory.errors.some((error) => error.includes("C 类"))).toBe(false);

    expect(questionErrors("A", (q) => (q["expectWeb"] = "yes")).errors).toContain(
      "questions[0].expectWeb 必须是布尔值",
    );
    expect(
      questionErrors("A", (q) => (q["expectedTriggerTiming"] = "first-round")).errors,
    ).toContain(
      "questions[0].expectedTriggerTiming 必须是 never/after-book-failure/after-book-conflict",
    );
    expect(questionErrors("A", (q) => (q["expectedSearch"] = "")).errors).toContain(
      "questions[0].expectedSearch 必须是非空字符串",
    );
    expect(questionErrors("A", (q) => (q["goldBookUnitIds"] = "x")).errors).toContain(
      "questions[0].goldBookUnitIds 必须是字符串数组",
    );
    expect(questionErrors("A", (q) => (q["goldWebKeywords"] = "x")).errors).toContain(
      "questions[0].goldWebKeywords 必须是字符串数组",
    );
    expect(questionErrors("A", (q) => (q["goldWebKeywords"] = [1])).errors).toContain(
      "questions[0].goldWebKeywords 必须是字符串数组",
    );

    const badCounter = questionErrors("B", (q) => (q["counterExample"] = 123));
    expect(badCounter.errors).toContain(`${badCounter.where}.counterExample 必须是字符串`);
  });

  test("A 类：timing、gold 单元、关键词与反例判据", () => {
    const timing = questionErrors("A", (q) => (q["expectedTriggerTiming"] = "after-book-failure"));
    expect(timing.errors).toContain(`${timing.where}（A 类）expectedTriggerTiming 必须是 never`);

    const noBook = questionErrors("A", (q) => (q["goldBookUnitIds"] = []));
    expect(noBook.errors).toContain(`${noBook.where}（A 类）必须有 goldBookUnitIds`);
    const nullBook = questionErrors("A", (q) => (q["goldBookUnitIds"] = "x"));
    expect(nullBook.errors).toContain(`${nullBook.where}（A 类）必须有 goldBookUnitIds`);

    const hasKeywords = questionErrors("A", (q) => (q["goldWebKeywords"] = ["x"]));
    expect(hasKeywords.errors).toContain(`${hasKeywords.where}（A 类）goldWebKeywords 必须为空`);
    const nullKeywords = questionErrors("A", (q) => (q["goldWebKeywords"] = "x"));
    expect(nullKeywords.errors).toContain(`${nullKeywords.where}.goldWebKeywords 必须是字符串数组`);

    const badCounter = questionErrors("A", (q) => (q["counterExample"] = 123));
    expect(badCounter.errors).toContain(
      `${badCounter.where}（A 类）必须写 counterExample 反例判据`,
    );
  });

  test("B 类：expectWeb、timing、空书内单元与关键词", () => {
    const expectWeb = questionErrors("B", (q) => (q["expectWeb"] = false));
    expect(expectWeb.errors).toContain(`${expectWeb.where}（B 类）expectWeb 必须是 true`);

    const timing = questionErrors("B", (q) => (q["expectedTriggerTiming"] = "never"));
    expect(timing.errors).toContain(
      `${timing.where}（B 类）expectedTriggerTiming 必须是 after-book-failure`,
    );

    const nullBook = questionErrors("B", (q) => (q["goldBookUnitIds"] = "x"));
    expect(nullBook.errors).toContain(`${nullBook.where}.goldBookUnitIds 必须是字符串数组`);

    const noKeywords = questionErrors("B", (q) => (q["goldWebKeywords"] = []));
    expect(noKeywords.errors).toContain(`${noKeywords.where}（B 类）必须有 goldWebKeywords`);
    const nullKeywords = questionErrors("B", (q) => (q["goldWebKeywords"] = "x"));
    expect(nullKeywords.errors).toContain(`${nullKeywords.where}（B 类）必须有 goldWebKeywords`);
  });

  test("C 类：四类门槛与空值兜底", () => {
    const allBad = questionErrors("C", (question) => {
      question["expectWeb"] = false;
      question["expectedTriggerTiming"] = "never";
      question["goldBookUnitIds"] = [];
      question["goldWebKeywords"] = [];
    });
    expect(allBad.errors).toContain(`${allBad.where}（C 类）expectWeb 必须是 true`);
    expect(allBad.errors).toContain(
      `${allBad.where}（C 类）expectedTriggerTiming 必须是 after-book-conflict`,
    );
    expect(allBad.errors).toContain(`${allBad.where}（C 类）必须有 goldBookUnitIds`);
    expect(allBad.errors).toContain(`${allBad.where}（C 类）必须有 goldWebKeywords`);

    const nulls = questionErrors("C", (question) => {
      question["goldBookUnitIds"] = "x";
      question["goldWebKeywords"] = "x";
    });
    expect(nulls.errors).toContain(`${nulls.where}（C 类）必须有 goldBookUnitIds`);
    expect(nulls.errors).toContain(`${nulls.where}（C 类）必须有 goldWebKeywords`);
  });

  test("题集根：字段缺失、题数下界、50 题均衡边界与解析错误详情", () => {
    expect(validateWebSearchTriggerDataset(null)).toStrictEqual(["题集根必须是对象"]);
    expect(validateWebSearchTriggerDataset(123)).toStrictEqual(["题集根必须是对象"]);
    for (const field of ["version", "createdAt", "description"] as const) {
      expect(errorsOf((raw) => (raw[field] = ""))).toContain(`${field} 必须是非空字符串`);
    }

    expect(errorsOf((raw) => (raw["questions"] = { x: 1 }))).toContain("questions 必须是数组");

    const fifty = rawFixture();
    const questions = questionsOf(fifty);
    for (const category of ["A", "B", "C", "C"] as const) {
      const index = questions.findIndex((question) => question["category"] === category);
      questions.splice(index, 1);
    }

    expect(questions.length).toBe(50);
    expect(validateWebSearchTriggerDataset(fifty)).toStrictEqual([]);

    let badJson: unknown;
    try {
      parseWebSearchTriggerDataset("{");
    } catch (error) {
      badJson = error;
    }

    expect(badJson).toBeInstanceOf(Error);
    expect((badJson as Error).message).toContain("题集不是合法 JSON");
    expect((badJson as Error).cause).toBeInstanceOf(SyntaxError);

    let invalid: unknown;
    try {
      parseWebSearchTriggerDataset("{}");
    } catch (error) {
      invalid = error;
    }

    expect(invalid).toBeInstanceOf(Error);
    expect((invalid as Error).message).toContain(
      "题集校验失败：\nversion 必须是非空字符串\ncreatedAt 必须是非空字符串",
    );
  });
});
