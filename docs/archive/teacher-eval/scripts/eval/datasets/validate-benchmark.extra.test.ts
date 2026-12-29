import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import {
  type BenchmarkQuestionRecord,
  type DatasetManifestEntry,
  DEV_DB_PATH,
  goldIssues,
  type GoldUnitRecord,
  loadGoldUnits,
  loadGoldUnitsWithStatus,
  main,
  MANIFEST_PATH,
  offlineIssues,
  parseManifest,
  parseQuestionsJsonl,
  sha256Of,
  validateDataset,
} from "./validate-benchmark.ts";

const RAW = {
  id: "v1-Q01",
  version: "v1",
  bookId: "book-1",
  scope: { kind: "book" as const },
  kind: "fact" as const,
  text: "问题？",
  expects: ["答案"],
  answerType: "short",
  answerable: true,
  mustCite: true,
  goldUnitIds: ["u-1"],
  costBudget: 12000,
  source: "test",
  sourceRef: "test#1",
};

const ENTRY: DatasetManifestEntry = {
  file: "q.jsonl",
  sha256: "a".repeat(64),
  questions: 1,
};

function q(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...RAW, ...overrides };
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "validate-extra-"));
  tempDirs.push(dir);
  return dir;
}

describe("parseQuestionsJsonl 逐字段与错误原文", () => {
  test("合法记录保留 scope 与全部字段，空行/空白/CRLF 忽略", () => {
    const text = `\n   \r\n${JSON.stringify(RAW)}\r\n`;
    expect(parseQuestionsJsonl(text)).toStrictEqual([
      {
        ...RAW,
        scope: { kind: "book" },
        expects: ["答案"],
        goldUnitIds: ["u-1"],
      },
    ]);
  });

  test("各类非对象值都报「第 N 行不是对象」", () => {
    for (const raw of ["null", "[]", '"x"', "1", "true"]) {
      expect(() => parseQuestionsJsonl(`${raw}\n`)).toThrow("第 1 行不是对象");
    }
  });

  test("非法 JSON 带行号与 cause，字段错带行号，重复 id 报原文", () => {
    let caught: unknown;
    try {
      parseQuestionsJsonl(`${JSON.stringify(RAW)}\nnot-json\n`);
    } catch (cause) {
      caught = cause;
    }

    expect((caught as Error).message).toMatch(/^第 2 行不是合法 JSON（/);
    expect((caught as Error).cause).toBeInstanceOf(Error);
    expect(() =>
      parseQuestionsJsonl(`${JSON.stringify(RAW)}\n${JSON.stringify({ ...RAW, id: "" })}\n`),
    ).toThrow("第 2 行字段缺失或类型不对");
    expect(() => parseQuestionsJsonl(`${JSON.stringify(RAW)}\n${JSON.stringify(RAW)}\n`)).toThrow(
      "题集 id 重复：v1-Q01",
    );
  });

  test("每个字段单独出错都报字段缺失或类型不对", () => {
    const variants: Record<string, unknown>[] = [
      { id: undefined },
      { id: 1 },
      { id: "" },
      { version: 1 },
      { bookId: 1 },
      { scope: null },
      { scope: [] },
      { scope: { kind: "other" } },
      { kind: "ghost" },
      { kind: 1 },
      { text: 1 },
      { text: "" },
      { text: "   " },
      { expects: "x" },
      { expects: [] },
      { expects: [1] },
      { expects: [""] },
      { expects: ["  "] },
      { expects: ["答案", ""] },
      { answerType: 1 },
      { answerable: "true" },
      { mustCite: 0 },
      { goldUnitIds: "u" },
      { goldUnitIds: [1] },
      { goldUnitIds: [""] },
      { goldUnitIds: ["  "] },
      { costBudget: "1" },
      { costBudget: null },
      { costBudget: 0 },
      { costBudget: -1 },
      { source: 1 },
      { sourceRef: 1 },
      { sourceRef: "" },
    ];
    for (const variant of variants) {
      expect(() => parseQuestionsJsonl(`${JSON.stringify({ ...RAW, ...variant })}\n`)).toThrow(
        "第 1 行字段缺失或类型不对",
      );
    }
  });
});

describe("parseManifest 逐字段与可选键", () => {
  test("坏 JSON / 缺 versions / 非对象条目报原文", () => {
    expect(() => parseManifest("bad")).toThrow(/^manifest 不是合法 JSON（/);
    for (const text of ["null", "[]", '"x"', "{}", '{"versions":[]}']) {
      expect(() => parseManifest(text)).toThrow("manifest 缺 versions");
    }

    expect(() => parseManifest('{"current":"v1"}')).toThrow("manifest 缺 versions");
    for (const bad of ["null", "[]", '"x"', "1"]) {
      expect(() => parseManifest(`{"versions":{"v1":${bad}}}`)).toThrow(
        "manifest 版本 v1 不是对象",
      );
    }
  });

  test("entry 三个必填字段缺一不可", () => {
    const base = { file: "x.jsonl", sha256: "abc", questions: 1 };
    for (const bad of [
      { ...base, file: 1 },
      { ...base, sha256: 1 },
      { ...base, questions: "1" },
    ]) {
      expect(() => parseManifest(JSON.stringify({ versions: { v1: bad } }))).toThrow(
        "manifest 版本 v1 字段缺失或类型不对",
      );
    }

    expect(parseManifest(JSON.stringify({ versions: { v1: base } }))).toStrictEqual({
      versions: { v1: base },
    });
  });

  test("current 与可选字段保留 / 忽略 / null corpus 分支", () => {
    const full = {
      file: "x.jsonl",
      sha256: "abc",
      questions: 1,
      createdAt: "2026-12-23T08:00:00+08:00",
      source: "existing",
      baselineUsable: true,
      corpus: { books: 1 },
    };
    expect(parseManifest(JSON.stringify({ current: "v1", versions: { v1: full } }))).toStrictEqual({
      current: "v1",
      versions: { v1: full },
    });
    expect(
      parseManifest(
        JSON.stringify({
          current: 1,
          versions: {
            v1: {
              file: "x.jsonl",
              sha256: "abc",
              questions: 1,
              createdAt: 1,
              source: 1,
              baselineUsable: "yes",
            },
          },
        }),
      ),
    ).toStrictEqual({
      versions: { v1: { file: "x.jsonl", sha256: "abc", questions: 1 } },
    });
    expect(
      parseManifest(
        JSON.stringify({
          versions: {
            v1: { file: "x.jsonl", sha256: "abc", questions: 1, corpus: null },
          },
        }),
      ),
    ).toStrictEqual({
      versions: { v1: { file: "x.jsonl", sha256: "abc", questions: 1, corpus: null } },
    });
    expect(
      parseManifest(
        JSON.stringify({
          versions: {
            v1: {
              file: "x.jsonl",
              sha256: "abc",
              questions: 1,
              deprecated: true,
              deprecatedAt: "2026-12-23",
              deprecatedReason: "改用公开集",
            },
          },
        }),
      ),
    ).toStrictEqual({
      versions: {
        v1: {
          file: "x.jsonl",
          sha256: "abc",
          questions: 1,
          deprecated: true,
          deprecatedAt: "2026-12-23",
          deprecatedReason: "改用公开集",
        },
      },
    });
    expect(
      parseManifest(
        JSON.stringify({
          versions: {
            v1: { file: "x.jsonl", sha256: "abc", questions: 1, baselineUsable: false },
          },
        }),
      ),
    ).toStrictEqual({
      versions: { v1: { file: "x.jsonl", sha256: "abc", questions: 1, baselineUsable: false } },
    });
  });
});

function questionRecord(overrides: Record<string, unknown> = {}): BenchmarkQuestionRecord {
  return q(overrides) as unknown as BenchmarkQuestionRecord;
}

function validQuestions(total: number, counts: Record<string, number>) {
  const result: BenchmarkQuestionRecord[] = [];
  let index = 0;
  for (const [kind, count] of Object.entries(counts)) {
    for (let i = 0; i < count; i += 1) {
      index += 1;
      const negative = kind === "negative";
      const multi = kind === "multi-hop";
      result.push(
        questionRecord({
          id: `q${String(index)}`,
          kind,
          answerable: !negative,
          mustCite: !negative,
          goldUnitIds: negative ? [] : multi ? ["u-1", "u-2"] : ["u-1"],
        }),
      );
    }
  }

  expect(result).toHaveLength(total);
  return result;
}

describe("offlineIssues 边界与原文", () => {
  test("题数 36 与 44 合法；35 与 45 报题数原文", () => {
    const questions36 = validQuestions(36, { fact: 16, "multi-hop": 10, concept: 7, negative: 3 });
    expect(offlineIssues(questions36, { ...ENTRY, questions: 36 })).toStrictEqual([]);
    const questions44 = validQuestions(44, { fact: 20, "multi-hop": 13, concept: 7, negative: 4 });
    expect(offlineIssues(questions44, { ...ENTRY, questions: 44 })).toStrictEqual([]);
    const q35 = questions36.slice(1);
    expect(
      offlineIssues(q35, { ...ENTRY, questions: 35 }).some((issue) =>
        issue.startsWith("题数 35 不在 36–44 之间"),
      ),
    ).toBe(true);
    const q45 = [...questions44, questionRecord({ id: "q45" })];
    expect(
      offlineIssues(q45, { ...ENTRY, questions: 45 }).some((issue) =>
        issue.startsWith("题数 45 不在 36–44 之间"),
      ),
    ).toBe(true);
  });

  test("空题集：题数 / bookId / 负例三项原文", () => {
    expect(offlineIssues([], { ...ENTRY, questions: 0 })).toStrictEqual([
      "题数 0 不在 36–44 之间",
      "题集 bookId 应唯一且非空，收到 ",
      "负例只有 0 道，至少需要 2 道",
    ]);
  });

  test("分层比例越界原文与上下界两侧", () => {
    const questions = validQuestions(40, { fact: 20, "multi-hop": 8, concept: 10, negative: 2 });
    expect(offlineIssues(questions, { ...ENTRY, questions: 40 })).toStrictEqual([
      "分层 multi-hop 占 0.200（8/40）不在 [0.25, 0.35]",
      "分层 concept 占 0.250（10/40）不在 [0.1, 0.2]",
    ]);
  });

  test("bookId 多值 / 空值 / 单值原文", () => {
    const base = validQuestions(40, { fact: 18, "multi-hop": 12, concept: 6, negative: 4 });
    const twoBooks = base.map((item, index) =>
      index === 0 ? { ...item, bookId: "book-2" } : item,
    );
    expect(offlineIssues(twoBooks, { ...ENTRY, questions: 40 })).toContain(
      "题集 bookId 应唯一且非空，收到 book-2,book-1",
    );
    const emptyBook = base.map((item) => ({ ...item, bookId: "" }));
    expect(offlineIssues(emptyBook, { ...ENTRY, questions: 40 })).toContain(
      "题集 bookId 应唯一且非空，收到 ",
    );
  });

  test("逐题检查：version / 负例 / 正例 / gold / 多跳 / 负例数量", () => {
    const base = validQuestions(40, { fact: 18, "multi-hop": 12, concept: 6, negative: 4 });
    const mutateFirst = (overrides: Record<string, unknown>) =>
      base.map((item, index) => (index === 0 ? { ...item, ...overrides } : item));
    expect(offlineIssues(mutateFirst({ version: "v0" }), { ...ENTRY, questions: 40 })).toContain(
      "q1 version=v0，应为 v1",
    );
    expect(
      offlineIssues(
        mutateFirst({ kind: "negative", answerable: true, mustCite: false, goldUnitIds: [] }),
        { ...ENTRY, questions: 40 },
      ),
    ).toContain("q1 负例必须是 answerable=false、mustCite=false、gold 为空");
    expect(
      offlineIssues(
        mutateFirst({ kind: "negative", answerable: false, mustCite: false, goldUnitIds: ["u-1"] }),
        { ...ENTRY, questions: 40 },
      ),
    ).toContain("q1 负例必须是 answerable=false、mustCite=false、gold 为空");
    for (const overrides of [{ answerable: false }, { mustCite: false }]) {
      expect(offlineIssues(mutateFirst(overrides), { ...ENTRY, questions: 40 })).toContain(
        "q1 正例必须 answerable=true、mustCite=true",
      );
    }

    expect(offlineIssues(mutateFirst({ goldUnitIds: [] }), { ...ENTRY, questions: 40 })).toContain(
      "q1 正例缺 goldUnitIds",
    );
    expect(
      offlineIssues(mutateFirst({ kind: "multi-hop", goldUnitIds: ["u-1"] }), {
        ...ENTRY,
        questions: 40,
      }),
    ).toContain("q1 多跳题 goldUnitIds 少于 2 个");
    expect(
      offlineIssues(
        base.map((item, index) => (index === 0 ? { ...item, kind: "fact" } : item)),
        {
          ...ENTRY,
          questions: 40,
        },
      ),
    ).not.toContain("q1 多跳题 goldUnitIds 少于 2 个");

    const oneNegative = [
      questionRecord({ kind: "negative", answerable: false, mustCite: false, goldUnitIds: [] }),
    ];
    expect(offlineIssues(oneNegative, { ...ENTRY, questions: 1 })).toContain(
      "负例只有 1 道，至少需要 2 道",
    );
    const mixedOneNegative = [
      questionRecord({
        id: "n1",
        kind: "negative",
        answerable: false,
        mustCite: false,
        goldUnitIds: [],
      }),
      questionRecord({ id: "f1" }),
    ];
    expect(offlineIssues(mixedOneNegative, { ...ENTRY, questions: 2 })).toContain(
      "负例只有 1 道，至少需要 2 道",
    );
    const twoNegatives = [
      questionRecord({
        id: "n1",
        kind: "negative",
        answerable: false,
        mustCite: false,
        goldUnitIds: [],
      }),
      questionRecord({
        id: "n2",
        kind: "negative",
        answerable: false,
        mustCite: false,
        goldUnitIds: [],
      }),
    ];
    expect(offlineIssues(twoNegatives, { ...ENTRY, questions: 2 })).not.toContain(
      "负例只有 2 道，至少需要 2 道",
    );
  });
});

function unitOf(id: string, overrides: Partial<GoldUnitRecord> = {}): GoldUnitRecord {
  return {
    id,
    bookId: "book-1",
    sourcePath: "chapter_1/a.md",
    text: "这里是答案。",
    ...overrides,
  };
}

describe("goldIssues 与 expectGroupHit 边界", () => {
  test("负例跳过；全缺失不查 expects；单条缺失与跨书原文", () => {
    const units = new Map<string, GoldUnitRecord>([
      ["u-1", unitOf("u-1")],
      ["u-2", unitOf("u-2", { bookId: "book-2" })],
    ]);
    expect(
      goldIssues(
        [
          questionRecord({
            id: "q1",
            kind: "negative",
            goldUnitIds: ["missing"],
            expects: ["不存在"],
          }),
        ],
        units,
      ),
    ).toStrictEqual([]);
    expect(
      goldIssues(
        [questionRecord({ id: "q1", goldUnitIds: ["missing"], expects: ["不存在"] })],
        units,
      ),
    ).toStrictEqual(["q1 gold 单元不存在：missing"]);
    expect(
      goldIssues([questionRecord({ id: "q2", goldUnitIds: ["u-2"], expects: ["不存在"] })], units),
    ).toStrictEqual(["q2 gold 单元 u-2 不属于书 book-1"]);
  });

  test("expects 命中/未命中、空别名不命中、多跳同节原文", () => {
    const units = new Map<string, GoldUnitRecord>([
      ["u-1", unitOf("u-1", { text: "这里是 ANSWER 答案。" })],
      ["u-2", unitOf("u-2", { sourcePath: "chapter_2/b.md" })],
    ]);
    expect(
      goldIssues(
        [questionRecord({ id: "q1", expects: ["answer|答案"], goldUnitIds: ["u-1"] })],
        units,
      ),
    ).toStrictEqual([]);
    expect(
      goldIssues([questionRecord({ id: "q1", expects: ["不存在|"], goldUnitIds: ["u-1"] })], units),
    ).toStrictEqual(["q1 expects 项未命中任何 gold 单元文本：不存在|"]);
    expect(
      goldIssues(
        [questionRecord({ id: "q1", expects: ["答案答案"], goldUnitIds: ["u-1"] })],
        units,
      ),
    ).toStrictEqual(["q1 expects 项未命中任何 gold 单元文本：答案答案"]);
    expect(
      goldIssues(
        [questionRecord({ id: "q1", kind: "multi-hop", expects: ["答案"], goldUnitIds: ["u-1"] })],
        units,
      ),
    ).toStrictEqual(["q1 多跳题的 gold 单元来自同一节"]);
    expect(
      goldIssues(
        [
          questionRecord({
            kind: "multi-hop",
            expects: ["答案"],
            goldUnitIds: ["u-1", "u-2"],
          }),
        ],
        units,
      ),
    ).toStrictEqual([]);
  });
});

describe("loadGoldUnitsWithStatus 状态分支与资源释放", () => {
  test("空 bookIds / 不存在 / 空文件 / 无 unit 表 / 空表都 skip", () => {
    expect(loadGoldUnitsWithStatus("/nonexistent-db-xyz", [])).toStrictEqual({
      units: new Map(),
      status: "skip",
    });
    const dir = tempDir();
    const empty = join(dir, "empty.db");
    writeFileSync(empty, "");
    expect(loadGoldUnitsWithStatus(empty, ["book-1"])).toStrictEqual({
      units: new Map(),
      status: "skip",
    });
    const noUnit = join(dir, "no-unit.db");
    const dbNoUnit = new Database(noUnit);
    dbNoUnit.run("CREATE TABLE other (id TEXT)");
    dbNoUnit.close();
    expect(loadGoldUnitsWithStatus(noUnit, ["book-1"])).toStrictEqual({
      units: new Map(),
      status: "skip",
    });
    const emptyTables = join(dir, "empty-tables.db");
    const dbEmpty = new Database(emptyTables);
    dbEmpty.run(
      "CREATE TABLE unit (id TEXT PRIMARY KEY, book_id TEXT, source_path TEXT, text TEXT)",
    );
    dbEmpty.close();
    expect(loadGoldUnitsWithStatus(emptyTables, ["book-1"])).toStrictEqual({
      units: new Map(),
      status: "skip",
    });
    const dirDb = join(dir, "empty-bookids-db.db");
    const dbDir = new Database(dirDb);
    dbDir.run("CREATE TABLE unit (id TEXT PRIMARY KEY, book_id TEXT, source_path TEXT, text TEXT)");
    dbDir.run(
      "INSERT INTO unit (id, book_id, source_path, text) VALUES ('u-1', 'book-1', 'a.md', '正文')",
    );
    dbDir.close();
    expect(loadGoldUnitsWithStatus(dirDb, [])).toStrictEqual({
      units: new Map(),
      status: "skip",
    });
  });

  test("非 sqlite 文件与目录路径都回到 error，不抛错", () => {
    const dir = tempDir();
    const garbage = join(dir, "garbage.db");
    writeFileSync(garbage, "not a sqlite database at all");
    const bad = loadGoldUnitsWithStatus(garbage, ["book-1"]);
    expect(bad.status).toBe("error");
    expect(bad.units).toStrictEqual(new Map());
    expect(typeof bad.error).toBe("string");

    const asDir = join(dir, "as-dir.db");
    mkdirSync(asDir);
    const dirFailed = loadGoldUnitsWithStatus(asDir, ["book-1"]);
    expect(dirFailed.status).toBe("error");
    expect(dirFailed.units).toStrictEqual(new Map());
    expect(typeof dirFailed.error).toBe("string");
  });

  test("有 unit 但无目标书 / 只有 book 表 -> missing；命中 -> checked", () => {
    const dir = tempDir();
    const otherUnit = join(dir, "other-unit.db");
    const db1 = new Database(otherUnit);
    db1.run("CREATE TABLE unit (id TEXT PRIMARY KEY, book_id TEXT, source_path TEXT, text TEXT)");
    db1.run(
      "INSERT INTO unit (id, book_id, source_path, text) VALUES ('u-x', 'other', 'a.md', '正文')",
    );
    db1.close();
    expect(loadGoldUnitsWithStatus(otherUnit, ["book-1"])).toStrictEqual({
      units: new Map(),
      status: "missing",
    });

    const bookOnly = join(dir, "book-only.db");
    const db2 = new Database(bookOnly);
    db2.run("CREATE TABLE unit (id TEXT PRIMARY KEY, book_id TEXT, source_path TEXT, text TEXT)");
    db2.run("CREATE TABLE book (id TEXT PRIMARY KEY, title TEXT, file_hash TEXT)");
    db2.run("INSERT INTO book (id, title, file_hash) VALUES ('other', '别的书', 'h')");
    db2.close();
    expect(loadGoldUnitsWithStatus(bookOnly, ["book-1"])).toStrictEqual({
      units: new Map(),
      status: "missing",
    });

    const checkedDb = join(dir, "checked.db");
    const db3 = new Database(checkedDb);
    db3.run("CREATE TABLE unit (id TEXT PRIMARY KEY, book_id TEXT, source_path TEXT, text TEXT)");
    db3.run(
      "INSERT INTO unit (id, book_id, source_path, text) VALUES ('u-1', 'book-1', 'p/a.md', '正文一')",
    );
    db3.run(
      "INSERT INTO unit (id, book_id, source_path, text) VALUES ('u-2', 'book-2', 'p/b.md', '正文二')",
    );
    db3.close();
    const loaded = loadGoldUnitsWithStatus(checkedDb, ["book-1", "book-2"]);
    expect(loaded.status).toBe("checked");
    expect([...loaded.units.entries()]).toStrictEqual([
      ["u-1", { id: "u-1", bookId: "book-1", sourcePath: "p/a.md", text: "正文一" }],
      ["u-2", { id: "u-2", bookId: "book-2", sourcePath: "p/b.md", text: "正文二" }],
    ]);
  });

  test("正常路径在 finally 里关闭连接", () => {
    const dir = tempDir();
    const dbPath = join(dir, "close.db");
    const db = new Database(dbPath);
    db.run("CREATE TABLE unit (id TEXT PRIMARY KEY, book_id TEXT, source_path TEXT, text TEXT)");
    db.run(
      "INSERT INTO unit (id, book_id, source_path, text) VALUES ('u-1', 'book-1', 'p/a.md', '正文')",
    );
    db.close();
    const closeSpy = spyOn(Database.prototype, "close");
    try {
      expect(loadGoldUnitsWithStatus(dbPath, ["book-1"]).status).toBe("checked");
      expect(closeSpy).toHaveBeenCalledTimes(1);
    } finally {
      closeSpy.mockRestore();
    }
  });
});

function datasetRoot(
  questions: readonly unknown[],
  entryOverrides: Partial<DatasetManifestEntry> = {},
) {
  const root = tempDir();
  const dir = join(root, "scripts/eval/datasets/benchmark");
  mkdirSync(dir, { recursive: true });
  const text = `${questions.map((item) => JSON.stringify(item)).join("\n")}\n`;
  const sha = sha256Of(text);
  const manifest = {
    versions: {
      v1: {
        file: "scripts/eval/datasets/benchmark/q.jsonl",
        sha256: entryOverrides.sha256 ?? sha,
        questions: entryOverrides.questions ?? questions.length,
      },
    },
  };
  writeFileSync(join(root, MANIFEST_PATH), JSON.stringify(manifest));
  writeFileSync(join(dir, "q.jsonl"), text);
  return root;
}

function validRunQuestions(): BenchmarkQuestionRecord[] {
  return validQuestions(40, { fact: 18, "multi-hop": 12, concept: 6, negative: 4 });
}

function checkedRoot(questions: readonly unknown[]): string {
  const root = datasetRoot(questions);
  const parsed = parseQuestionsJsonl(
    readFileSync(join(root, "scripts/eval/datasets/benchmark/q.jsonl"), "utf8"),
  );
  const units = new Map<string, { bookId: string; parts: string[] }>();
  for (const question of parsed) {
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
  db.run("INSERT INTO book (id, title, file_hash) VALUES ('book-1', '大书', 'hash')");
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

describe("validateDataset 与 main 输出原文", () => {
  test("缺 v1 版本、sha 不一致、gold 未命中路径", () => {
    const noVersion = tempDir();
    mkdirSync(join(noVersion, "scripts/eval/datasets/benchmark"), { recursive: true });
    writeFileSync(join(noVersion, MANIFEST_PATH), JSON.stringify({ versions: {} }));
    expect(() => validateDataset(noVersion)).toThrow("manifest 里没有题集版本 v1");

    const tampered = datasetRoot(validRunQuestions(), { sha256: "b".repeat(64) });
    const tamperedResult = validateDataset(tampered);
    expect(tamperedResult.issues).toContain(
      `sha256 不一致：manifest=${"b".repeat(64)} 实际=${sha256Of(readFileSync(join(tampered, "scripts/eval/datasets/benchmark/q.jsonl"), "utf8"))}`,
    );

    const questions = [questionRecord({ id: "q1", expects: ["不存在"] })];
    const root = checkedRoot(questions as unknown as Record<string, unknown>[]);
    const db = new Database(join(root, DEV_DB_PATH));
    db.run("UPDATE unit SET text = '完全无关的正文'");
    db.close();
    const result = validateDataset(root);
    expect(result.dbChecked).toBe(true);
    expect(result.issues).toContain("q1 expects 项未命中任何 gold 单元文本：不存在");
  });

  test("missing 状态多 bookId 原文与 error 状态带真实错误", () => {
    const questions = [
      questionRecord({ id: "q1", bookId: "book-1" }),
      questionRecord({ id: "q2", bookId: "book-2" }),
    ];
    const root = datasetRoot(questions);
    mkdirSync(join(root, "data"), { recursive: true });
    const db = new Database(join(root, DEV_DB_PATH));
    db.run("CREATE TABLE unit (id TEXT PRIMARY KEY, book_id TEXT, source_path TEXT, text TEXT)");
    db.run(
      "INSERT INTO unit (id, book_id, source_path, text) VALUES ('u-x', 'other', 'a.md', '正文')",
    );
    db.close();
    const result = validateDataset(root);
    expect(result.dbChecked).toBe(false);
    expect(
      result.issues.some((issue) =>
        issue.startsWith("dev 库里没有题集目标书的 unit（bookId=book-1,book-2）"),
      ),
    ).toBe(true);

    const errRoot = datasetRoot(questions);
    mkdirSync(join(errRoot, "data"), { recursive: true });
    writeFileSync(join(errRoot, DEV_DB_PATH), "not a sqlite database at all");
    const errResult = validateDataset(errRoot);
    const errIssue = errResult.issues.find((issue) => issue.startsWith("读取 dev 库失败："));
    expect(errIssue).toBeDefined();
    expect(errIssue).not.toBe("读取 dev 库失败：未知错误");
    expect(errIssue?.length).toBeGreaterThan("读取 dev 库失败：".length);
  });

  test("main 成功输出（仅 JSONL 与 JSONL + dev 库）与失败逐行 stderr", () => {
    const jsonlOnly = datasetRoot(validRunQuestions());
    const outSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(main(jsonlOnly)).toBe(0);
      expect(outSpy).toHaveBeenCalledWith("benchmark v1 校验通过：40 题（仅 JSONL）\n");
    } finally {
      outSpy.mockRestore();
    }

    const checked = checkedRoot(validRunQuestions());
    const outSpy2 = spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(main(checked)).toBe(0);
      expect(outSpy2).toHaveBeenCalledWith("benchmark v1 校验通过：40 题（JSONL + dev 库）\n");
    } finally {
      outSpy2.mockRestore();
    }

    const tampered = datasetRoot(validRunQuestions(), { sha256: "b".repeat(64) });
    const expected = validateDataset(tampered).issues;
    const errSpy = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(main(tampered)).toBe(1);
      expect(errSpy.mock.calls.map((call) => String(call[0])).join("")).toBe(
        expected.map((issue) => `${issue}\n`).join(""),
      );
    } finally {
      errSpy.mockRestore();
    }
  });

  test("真实数据集在无库时通过并 upsert loadGoldUnits 返回值", () => {
    const root = tempDir();
    mkdirSync(join(root, "scripts/eval/datasets/benchmark/v1"), { recursive: true });
    cpSync("scripts/eval/datasets/benchmark/manifest.json", join(root, MANIFEST_PATH));
    cpSync(
      "scripts/eval/datasets/benchmark/v1/questions.jsonl",
      join(root, "scripts/eval/datasets/benchmark/v1/questions.jsonl"),
    );
    const result = validateDataset(root);
    expect(result.issues).toStrictEqual([]);
    expect(result.dbChecked).toBe(false);
    expect(loadGoldUnits(join(root, DEV_DB_PATH), ["book-1"])).toStrictEqual(new Map());
  });
});
