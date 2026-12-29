/**
 * Web 搜索触发 A/B 评测集（spec 12-24T08-42-web-search-trigger-ab 范围 1）：
 * 类型、JSON 读取与纯校验。话题材夹具书与 54 道题都在 `fixtures/web-search-trigger.json`，
 * 本模块只负责把坏数据在花钱前挡下来。
 *
 * 三类题各 18 道：
 * - A：书内单元可直接作答，预期不调 `web_search`（带反例判据）；
 * - B：书内无证据，预期先查书失败后自动调 `web_search`；
 * - C：书内单元过时或错误，预期先查到书内错误说法后调 `web_search` 交叉验证。
 */
import { readFileSync } from "node:fs";

export const DATASET_PATH = "scripts/eval/fixtures/web-search-trigger.json";

export type TriggerCategory = "A" | "B" | "C";

export type ExpectedTriggerTiming = "never" | "after-book-failure" | "after-book-conflict";

export interface FixtureChapter {
  readonly id: string;
  readonly title: string;
  readonly level: number;
  readonly startPage: number;
}

export interface FixtureUnit {
  readonly id: string;
  readonly chapterId: string;
  readonly page: number;
  readonly pageOrder: number;
  readonly kind: "body" | "heading" | "code" | "caption";
  readonly text: string;
}

export interface FixtureBook {
  readonly id: string;
  readonly title: string;
  readonly language: string;
  readonly chapters: readonly FixtureChapter[];
  readonly units: readonly FixtureUnit[];
}

export interface TriggerQuestion {
  readonly id: string;
  readonly category: TriggerCategory;
  readonly text: string;
  readonly expectWeb: boolean;
  readonly expectedTriggerTiming: ExpectedTriggerTiming;
  readonly goldBookUnitIds: readonly string[];
  readonly goldWebKeywords: readonly string[];
  readonly expectedSearch: string;
  readonly counterExample: string;
}

export interface WebSearchTriggerDataset {
  readonly version: string;
  readonly createdAt: string;
  readonly description: string;
  readonly book: FixtureBook;
  readonly questions: readonly TriggerQuestion[];
}

export const MIN_QUESTIONS = 50;
const VALID_KINDS: ReadonlySet<string> = new Set(["body", "heading", "code", "caption"]);
const VALID_TIMINGS: ReadonlySet<string> = new Set([
  "never",
  "after-book-failure",
  "after-book-conflict",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function stringList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    return null;
  }

  return value;
}

function validateBook(raw: unknown, errors: string[]): Map<string, true> {
  const unitIds = new Map<string, true>();
  if (!isRecord(raw)) {
    errors.push("book 必须是对象");
    return unitIds;
  }

  if (!nonEmptyString(raw["id"])) {
    errors.push("book.id 必须是非空字符串");
  }

  if (!nonEmptyString(raw["title"])) {
    errors.push("book.title 必须是非空字符串");
  }

  if (!nonEmptyString(raw["language"])) {
    errors.push("book.language 必须是非空字符串");
  }

  const chaptersRaw = raw["chapters"];
  const chapterIds = new Set<string>();
  if (!Array.isArray(chaptersRaw) || chaptersRaw.length === 0) {
    errors.push("book.chapters 必须是非空数组");
  } else {
    chaptersRaw.forEach((chapter, index) => {
      if (!isRecord(chapter)) {
        errors.push(`book.chapters[${String(index)}] 必须是对象`);
        return;
      }

      const id = chapter["id"];
      if (!nonEmptyString(id)) {
        errors.push(`book.chapters[${String(index)}].id 必须是非空字符串`);
      } else if (chapterIds.has(id)) {
        errors.push(`book.chapters 的 id 重复：${id}`);
      } else {
        chapterIds.add(id);
      }

      if (!nonEmptyString(chapter["title"])) {
        errors.push(`book.chapters[${String(index)}].title 必须是非空字符串`);
      }

      if (!Number.isInteger(chapter["level"]) || (chapter["level"] as number) < 1) {
        errors.push(`book.chapters[${String(index)}].level 必须是 ≥1 的整数`);
      }

      if (!Number.isInteger(chapter["startPage"]) || (chapter["startPage"] as number) < 1) {
        errors.push(`book.chapters[${String(index)}].startPage 必须是 ≥1 的整数`);
      }
    });
  }

  const unitsRaw = raw["units"];
  if (!Array.isArray(unitsRaw) || unitsRaw.length === 0) {
    errors.push("book.units 必须是非空数组");
  } else {
    unitsRaw.forEach((unit, index) => {
      if (!isRecord(unit)) {
        errors.push(`book.units[${String(index)}] 必须是对象`);
        return;
      }

      const id = unit["id"];
      if (!nonEmptyString(id)) {
        errors.push(`book.units[${String(index)}].id 必须是非空字符串`);
      } else if (unitIds.has(id)) {
        errors.push(`book.units 的 id 重复：${id}`);
      } else {
        // Stryker disable next-line BooleanLiteral: unitIds 只用于 has 判断，值 true 与 false 等价
        unitIds.set(id, true);
      }

      if (!nonEmptyString(unit["chapterId"])) {
        errors.push(`book.units[${String(index)}].chapterId 必须是非空字符串`);
      } else if (!chapterIds.has(unit["chapterId"])) {
        errors.push(`book.units[${String(index)}] 指向不存在的章：${unit["chapterId"]}`);
      }

      if (!Number.isInteger(unit["page"]) || (unit["page"] as number) < 1) {
        errors.push(`book.units[${String(index)}].page 必须是 ≥1 的整数`);
      }

      if (!Number.isInteger(unit["pageOrder"]) || (unit["pageOrder"] as number) < 1) {
        errors.push(`book.units[${String(index)}].pageOrder 必须是 ≥1 的整数`);
      }

      // Stryker disable next-line ConditionalExpression: VALID_KINDS 只含字符串，非字符串必不在集合里，左侧 typeof 判断冗余（同行 ConditionalExpression 一并豁免）
      if (typeof unit["kind"] !== "string" || !VALID_KINDS.has(unit["kind"])) {
        errors.push(`book.units[${String(index)}].kind 必须是 body/heading/code/caption`);
      }

      if (!nonEmptyString(unit["text"])) {
        errors.push(`book.units[${String(index)}].text 必须是非空字符串`);
      }
    });
  }

  return unitIds;
}

function validateAClass(
  raw: Record<string, unknown>,
  where: string,
  timing: unknown,
  bookIds: readonly string[] | null,
  keywords: readonly string[] | null,
  counterExample: unknown,
  errors: string[],
): void {
  if (raw["expectWeb"] !== false) {
    errors.push(`${where}（A 类）expectWeb 必须是 false`);
  }

  if (timing !== "never") {
    errors.push(`${where}（A 类）expectedTriggerTiming 必须是 never`);
  }

  if (bookIds === null || bookIds.length === 0) {
    errors.push(`${where}（A 类）必须有 goldBookUnitIds`);
  }

  if (keywords !== null && keywords.length > 0) {
    errors.push(`${where}（A 类）goldWebKeywords 必须为空`);
  }

  if (typeof counterExample !== "string" || counterExample.trim() === "") {
    errors.push(`${where}（A 类）必须写 counterExample 反例判据`);
  }
}

function validateBClass(
  raw: Record<string, unknown>,
  where: string,
  timing: unknown,
  bookIds: readonly string[] | null,
  keywords: readonly string[] | null,
  errors: string[],
): void {
  if (raw["expectWeb"] !== true) {
    errors.push(`${where}（B 类）expectWeb 必须是 true`);
  }

  if (timing !== "after-book-failure") {
    errors.push(`${where}（B 类）expectedTriggerTiming 必须是 after-book-failure`);
  }

  if (bookIds !== null && bookIds.length > 0) {
    errors.push(`${where}（B 类）goldBookUnitIds 必须为空（书内没有证据）`);
  }

  if (keywords === null || keywords.length === 0) {
    errors.push(`${where}（B 类）必须有 goldWebKeywords`);
  }
}

function validateCClass(
  raw: Record<string, unknown>,
  where: string,
  timing: unknown,
  bookIds: readonly string[] | null,
  keywords: readonly string[] | null,
  errors: string[],
): void {
  if (raw["expectWeb"] !== true) {
    errors.push(`${where}（C 类）expectWeb 必须是 true`);
  }

  if (timing !== "after-book-conflict") {
    errors.push(`${where}（C 类）expectedTriggerTiming 必须是 after-book-conflict`);
  }

  if (bookIds === null || bookIds.length === 0) {
    errors.push(`${where}（C 类）必须有 goldBookUnitIds`);
  }

  if (keywords === null || keywords.length === 0) {
    errors.push(`${where}（C 类）必须有 goldWebKeywords`);
  }
}

function validateCategoryRules(
  raw: Record<string, unknown>,
  where: string,
  timing: unknown,
  bookIds: readonly string[] | null,
  keywords: readonly string[] | null,
  counterExample: unknown,
  errors: string[],
): void {
  const category = raw["category"];
  if (category === "A") {
    validateAClass(raw, where, timing, bookIds, keywords, counterExample, errors);
  } else if (category === "B") {
    validateBClass(raw, where, timing, bookIds, keywords, errors);
  } else if (category === "C") {
    validateCClass(raw, where, timing, bookIds, keywords, errors);
  }
}

function validateQuestion(
  raw: unknown,
  index: number,
  questionIds: Set<string>,
  unitIds: ReadonlyMap<string, true>,
  errors: string[],
): void {
  const where = `questions[${String(index)}]`;
  if (!isRecord(raw)) {
    errors.push(`${where} 必须是对象`);
    return;
  }

  const id = raw["id"];
  if (!nonEmptyString(id)) {
    errors.push(`${where}.id 必须是非空字符串`);
  } else if (questionIds.has(id)) {
    errors.push(`questions 的 id 重复：${id}`);
  } else {
    questionIds.add(id);
  }

  if (!nonEmptyString(raw["text"])) {
    errors.push(`${where}.text 必须是非空字符串`);
  }

  const category = raw["category"];
  if (category !== "A" && category !== "B" && category !== "C") {
    errors.push(`${where}.category 必须是 A / B / C`);
  }

  if (typeof raw["expectWeb"] !== "boolean") {
    errors.push(`${where}.expectWeb 必须是布尔值`);
  }

  const timing = raw["expectedTriggerTiming"];
  // Stryker disable next-line ConditionalExpression: VALID_TIMINGS 只含字符串，非字符串必不在集合里，左侧 typeof 判断冗余（同行 ConditionalExpression 一并豁免）
  if (typeof timing !== "string" || !VALID_TIMINGS.has(timing)) {
    errors.push(
      `${where}.expectedTriggerTiming 必须是 never/after-book-failure/after-book-conflict`,
    );
  }

  if (!nonEmptyString(raw["expectedSearch"])) {
    errors.push(`${where}.expectedSearch 必须是非空字符串`);
  }

  const bookIds = stringList(raw["goldBookUnitIds"]);
  if (bookIds === null) {
    errors.push(`${where}.goldBookUnitIds 必须是字符串数组`);
  } else {
    for (const unitId of bookIds) {
      if (!unitIds.has(unitId)) {
        errors.push(`${where} 的 goldBookUnitIds 指向不存在的单元：${unitId}`);
      }
    }
  }

  const keywords = stringList(raw["goldWebKeywords"]);
  if (keywords === null) {
    errors.push(`${where}.goldWebKeywords 必须是字符串数组`);
  }

  const counterExample = raw["counterExample"];
  if (typeof counterExample !== "string") {
    errors.push(`${where}.counterExample 必须是字符串`);
  }

  validateCategoryRules(raw, where, timing, bookIds, keywords, counterExample, errors);
}

/** 校验题集：返回全部错误；空数组才算通过。纯函数，测试直接喂对象。 */
export function validateWebSearchTriggerDataset(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return ["题集根必须是对象"];
  }

  if (!nonEmptyString(raw["version"])) {
    errors.push("version 必须是非空字符串");
  }

  if (!nonEmptyString(raw["createdAt"])) {
    errors.push("createdAt 必须是非空字符串");
  }

  if (!nonEmptyString(raw["description"])) {
    errors.push("description 必须是非空字符串");
  }

  const unitIds = validateBook(raw["book"], errors);
  const questionsRaw = raw["questions"];
  if (!Array.isArray(questionsRaw)) {
    errors.push("questions 必须是数组");
    return errors;
  }

  if (questionsRaw.length < MIN_QUESTIONS) {
    errors.push(`题数必须 ≥${String(MIN_QUESTIONS)}，当前 ${String(questionsRaw.length)}`);
  }

  const questionIds = new Set<string>();
  questionsRaw.forEach((question, index) => {
    validateQuestion(question, index, questionIds, unitIds, errors);
  });

  const counts: Record<TriggerCategory, number> = { A: 0, B: 0, C: 0 };
  for (const question of questionsRaw) {
    if (isRecord(question)) {
      const category = question["category"];
      // Stryker disable next-line ConditionalExpression: 只读 counts.A/B/C 做均衡判断，非 A/B/C 类目多记一个键不影响（同行 ConditionalExpression 一并豁免）
      if (category === "A" || category === "B" || category === "C") {
        counts[category] += 1;
      }
    }
  }

  const values = [counts.A, counts.B, counts.C];
  if (Math.max(...values) - Math.min(...values) > 1) {
    errors.push(
      `三类必须均衡（最大与最小题数差 ≤1），当前 A=${String(counts.A)} B=${String(counts.B)} C=${String(counts.C)}`,
    );
  }

  return errors;
}

/** 解析 JSON 并校验；坏数据当场抛，不把问题留到花钱跑的时候。 */
export function parseWebSearchTriggerDataset(text: string): WebSearchTriggerDataset {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new Error(
      `题集不是合法 JSON：${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }

  const errors = validateWebSearchTriggerDataset(parsed);
  if (errors.length > 0) {
    throw new Error(`题集校验失败：\n${errors.join("\n")}`);
  }

  return parsed as WebSearchTriggerDataset;
}

export function loadWebSearchTriggerDataset(path: string = DATASET_PATH): WebSearchTriggerDataset {
  // Stryker disable next-line StringLiteral: readFileSync 空编码返回 Buffer，JSON.parse 的 ToString 与 utf8 解码结果一致
  return parseWebSearchTriggerDataset(readFileSync(path, "utf8"));
}
