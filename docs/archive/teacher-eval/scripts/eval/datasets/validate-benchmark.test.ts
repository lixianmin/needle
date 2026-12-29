/**
 * benchmark v1 校验器与题集本身的离线用例。
 * dev 库里确实有大书 unit 时顺带验 gold 存在、归属与 expects 命中；
 * 无库、空库或空库文件存在时只判 JSONL / manifest。
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";

import { migrate, openDb } from "../../../app/dao/db.ts";
import {
  type BenchmarkQuestionRecord,
  type DatasetManifestEntry,
  deprecatedNoticeOf,
  DEV_DB_PATH,
  goldIssues,
  type GoldUnitRecord,
  main,
  MANIFEST_PATH,
  offlineIssues,
  parseManifest,
  parseQuestionsJsonl,
  validateDataset,
} from "./validate-benchmark.ts";

const ENTRY: DatasetManifestEntry = { file: "x.jsonl", sha256: "a".repeat(64), questions: 1 };

function question(overrides: Partial<BenchmarkQuestionRecord> = {}): BenchmarkQuestionRecord {
  return {
    id: "v1-Q01",
    version: "v1",
    bookId: "book-1",
    scope: { kind: "book" },
    kind: "fact",
    text: "问题？",
    expects: ["答案"],
    answerType: "short",
    answerable: true,
    mustCite: true,
    goldUnitIds: ["u-1"],
    costBudget: 12000,
    source: "test",
    sourceRef: "test#1",
    ...overrides,
  };
}

function unit(id: string, overrides: Partial<GoldUnitRecord> = {}): GoldUnitRecord {
  return {
    id,
    bookId: "book-1",
    sourcePath: "chapter_1/a.md",
    text: "这里是答案。",
    ...overrides,
  };
}

function tempDatasetRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "benchmark-v1-"));
  mkdirSync(join(root, "scripts/eval/datasets/benchmark/v1"), { recursive: true });
  cpSync("scripts/eval/datasets/benchmark/manifest.json", join(root, MANIFEST_PATH));
  cpSync(
    "scripts/eval/datasets/benchmark/v1/questions.jsonl",
    join(root, "scripts/eval/datasets/benchmark/v1/questions.jsonl"),
  );
  return root;
}

/** 临时目录 + 含目标书 unit 的临时库：覆盖 dbChecked=true 的 gold / expects 校验路径，不读仓库根 data/。 */
function checkedDatasetRoot(): string {
  const root = tempDatasetRoot();
  const text = readFileSync(
    join(root, "scripts/eval/datasets/benchmark/v1/questions.jsonl"),
    "utf8",
  );
  const questions = parseQuestionsJsonl(text);
  const units = new Map<string, { readonly bookId: string; readonly parts: string[] }>();
  for (const question of questions) {
    for (const unitId of question.goldUnitIds) {
      const entry = units.get(unitId) ?? { bookId: question.bookId, parts: [] };
      for (const group of question.expects) {
        entry.parts.push(group.split("|")[0] ?? group);
      }

      units.set(unitId, entry);
    }
  }

  mkdirSync(join(root, "data"), { recursive: true });
  const db = new Database(join(root, DEV_DB_PATH));
  db.run("CREATE TABLE book (id TEXT PRIMARY KEY, title TEXT, file_hash TEXT)");
  db.run("CREATE TABLE unit (id TEXT PRIMARY KEY, book_id TEXT, source_path TEXT, text TEXT)");
  const bookId = questions[0]?.bookId ?? "book-1";
  db.run("INSERT INTO book (id, title, file_hash) VALUES (?, '大书', 'hash')", [bookId]);
  for (const [unitId, entry] of units) {
    db.run("INSERT INTO unit (id, book_id, source_path, text) VALUES (?, ?, ?, ?)", [
      unitId,
      entry.bookId,
      `path-${unitId}`,
      entry.parts.join(" "),
    ]);
  }

  db.close();
  return root;
}

describe("parseQuestionsJsonl", () => {
  test("解析合法行并拒绝缺字段与重复 id", () => {
    const line = JSON.stringify(question());
    expect(parseQuestionsJsonl(`${line}\n`)).toHaveLength(1);
    expect(() => parseQuestionsJsonl(`${line}\n${line}\n`)).toThrow(/重复/u);
    expect(() => parseQuestionsJsonl(`${JSON.stringify({ id: "x" })}\n`)).toThrow(/缺失/u);
    expect(() => parseQuestionsJsonl("not json\n")).toThrow(/JSON/u);
  });
});

describe("offlineIssues", () => {
  test("负例不自洽时报错", () => {
    const issues = offlineIssues(
      [
        question({
          kind: "negative",
          answerable: true,
          mustCite: true,
          goldUnitIds: ["u-1"],
        }),
      ],
      ENTRY,
    );
    expect(issues.some((issue) => issue.includes("负例必须"))).toBe(true);
    expect(issues.some((issue) => issue.includes("题数"))).toBe(true);
  });

  test("非 v1 版本与 manifest 题数不一致报错", () => {
    const issues = offlineIssues([question({ version: "v0" })], {
      ...ENTRY,
      questions: 2,
    });
    expect(issues.some((issue) => issue.includes("version=v0"))).toBe(true);
    expect(issues.some((issue) => issue.includes("不一致"))).toBe(true);
  });
});

describe("goldIssues", () => {
  test("存在、归属、expects 与多跳跨节全部通过", () => {
    const units = new Map<string, GoldUnitRecord>([
      ["u-1", unit("u-1")],
      ["u-2", unit("u-2", { sourcePath: "chapter_2/b.md", text: "另一个答案" })],
    ]);
    const questions = [
      question(),
      question({
        id: "v1-Q02",
        kind: "multi-hop",
        expects: ["答案", "另一个"],
        goldUnitIds: ["u-1", "u-2"],
      }),
    ];
    expect(goldIssues(questions, units)).toStrictEqual([]);
  });

  test("缺单元、跨书、expects 未命中与多跳同节都会报错", () => {
    const units = new Map<string, GoldUnitRecord>([
      ["u-1", unit("u-1")],
      ["u-2", unit("u-2", { bookId: "book-2" })],
      ["u-3", unit("u-3")],
    ]);
    const questions = [
      question({ expects: ["不存在"], goldUnitIds: ["missing"] }),
      question({ id: "v1-Q02", goldUnitIds: ["u-2"] }),
      question({ id: "v1-Q03", kind: "multi-hop", goldUnitIds: ["u-1", "u-3"] }),
    ];
    const issues = goldIssues(questions, units);
    expect(issues.some((issue) => issue.includes("不存在"))).toBe(true);
    expect(issues.some((issue) => issue.includes("不属于书"))).toBe(true);
    expect(issues.some((issue) => issue.includes("同一节"))).toBe(true);
  });
});

describe("deprecated 题集", () => {
  test("manifest v0/v1 标 deprecated、带日期原因且 current 不再指向", () => {
    const manifest = parseManifest(
      readFileSync("scripts/eval/datasets/benchmark/manifest.json", "utf8"),
    );
    expect(manifest.current).toBeUndefined();
    for (const suite of ["v0", "v1"]) {
      const entry = manifest.versions[suite];
      expect(entry?.deprecated).toBe(true);
      expect(entry?.deprecatedAt).toBe("2026-12-23");
      expect(entry?.deprecatedReason).toBe("自建数据集不再用于 benchmark，改用公开集");
    }
  });

  test("deprecatedNoticeOf 覆盖未弃用、缺省字段与完整提示", () => {
    expect(deprecatedNoticeOf(ENTRY)).toBeNull();
    expect(deprecatedNoticeOf({ ...ENTRY, deprecated: false })).toBeNull();
    expect(deprecatedNoticeOf({ ...ENTRY, deprecated: true })).toBe(
      "警告：题集 v1 已弃用；仍可校验供历史参考，评测请改用公开集。\n",
    );
    expect(
      deprecatedNoticeOf({
        ...ENTRY,
        deprecated: true,
        deprecatedAt: "2026-12-23",
        deprecatedReason: "改用公开集",
      }),
    ).toBe(
      "警告：题集 v1 已弃用（2026-12-23）：改用公开集；仍可校验供历史参考，评测请改用公开集。\n",
    );
  });
});

describe("v1 题集", () => {
  test("manifest / sha256 / 字段 / 分层 / 负例 / （有库时）gold 全部通过", () => {
    const root = checkedDatasetRoot();
    try {
      const result = validateDataset(root);
      expect(result.issues).toStrictEqual([]);
      expect(result.dbChecked).toBe(true);
      expect(result.questions).toHaveLength(40);
      expect(
        result.questions.filter((item) => item.kind === "negative").length,
      ).toBeGreaterThanOrEqual(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("main 对 deprecated 集输出提示并返回 0", () => {
    const root = checkedDatasetRoot();
    const outSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(main(root)).toBe(0);
      const output = outSpy.mock.calls.map((call) => String(call[0])).join("");
      expect(output).toContain("警告：题集 v1 已弃用（2026-12-23）");
      expect(output).toContain("benchmark v1 校验通过：40 题");
    } finally {
      outSpy.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("main 返回 0", () => {
    const root = checkedDatasetRoot();
    try {
      expect(main(root)).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("无 data 目录时跳过 gold 校验并通过离线检查", () => {
    const root = tempDatasetRoot();
    try {
      const result = validateDataset(root);
      expect(result.issues).toStrictEqual([]);
      expect(result.dbChecked).toBe(false);
      expect(main(root)).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("data 空库存在时跳过 gold 校验并通过离线检查", () => {
    for (const withTables of [false, true]) {
      const root = tempDatasetRoot();
      try {
        const dbPath = join(root, DEV_DB_PATH);
        mkdirSync(join(root, "data"), { recursive: true });
        const db = openDb(dbPath);
        if (withTables) {
          migrate(db);
        }

        db.close();

        const result = validateDataset(root);
        expect(result.issues).toStrictEqual([]);
        expect(result.dbChecked).toBe(false);
        expect(main(root)).toBe(0);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  test("库里有别的书的 unit 而没有目标书 unit 时报 issue 并退出 1", () => {
    const root = tempDatasetRoot();
    try {
      mkdirSync(join(root, "data"), { recursive: true });
      const db = new Database(join(root, DEV_DB_PATH));
      db.run("CREATE TABLE book (id TEXT PRIMARY KEY, title TEXT, file_hash TEXT)");
      db.run("CREATE TABLE unit (id TEXT PRIMARY KEY, book_id TEXT, source_path TEXT, text TEXT)");
      db.run("INSERT INTO book (id, title, file_hash) VALUES ('other-book', '别的书', 'hash')");
      db.run(
        "INSERT INTO unit (id, book_id, source_path, text) VALUES ('u-x', 'other-book', 'a.md', '正文')",
      );
      db.close();

      const result = validateDataset(root);
      expect(result.dbChecked).toBe(false);
      expect(result.issues.some((issue) => issue.includes("目标书"))).toBe(true);
      expect(main(root)).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("dev 库打不开或查询失败时报 issue，不静默跳过", () => {
    const root = tempDatasetRoot();
    try {
      mkdirSync(join(root, "data"), { recursive: true });
      const db = new Database(join(root, DEV_DB_PATH));
      db.run("CREATE TABLE unit (id TEXT PRIMARY KEY)");
      db.close();

      const result = validateDataset(root);
      expect(result.dbChecked).toBe(false);
      expect(result.issues.some((issue) => issue.includes("读取 dev 库失败"))).toBe(true);
      expect(main(root)).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
