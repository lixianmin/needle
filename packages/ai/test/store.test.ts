import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { FtsStore, type IndexProgress } from "../src/agent-tools/sag/store.js";
import type { DocumentInput } from "../src/agent-tools/sag/types.js";

/** 测试自造的进度行：写批用例不关心进度，只为 `writeBatch` 收一个。 */
const PROGRESS: IndexProgress = {
  bookKey: "book-1",
  signature: "sig-1",
  totalUnits: 1,
  doneUnits: 1,
  status: "done",
  updatedAt: "2026-12-07T20:00:00.000+08:00",
};

/** 单篇写入：`upsertDocument` 已删，测试里用「一批一篇」的等价写法。 */
function write(store: FtsStore, document: DocumentInput): void {
  store.writeBatch(store.prepareBatch([document]), PROGRESS);
}

function createStore(): FtsStore {
  return new FtsStore({ path: ":memory:", language: "en" });
}

function seed(store: FtsStore): void {
  write(store, {
    docKey: "one",
    title: "Needle Guide",
    meta: { source: "one.md" },
    chunks: [{ body: "needle alpha", position: "p1" }],
  });
  write(store, {
    docKey: "two",
    title: "Needle Story",
    chunks: [{ body: "needle needle beta" }],
  });
  write(store, {
    docKey: "three",
    title: "Haystack",
    chunks: [{ body: "haystack gamma" }],
  });
}

describe("FtsStore", () => {
  test("按词命中并按 bm25 排序，allowedIds 生效", () => {
    const store = createStore();
    seed(store);

    const hits = store.search(["needle"]);
    expect(hits.map((hit) => hit.documentId)).toStrictEqual(["two", "one"]);
    expect(hits[0]?.bm25).toBeLessThan(hits[1]?.bm25 ?? 0);
    expect(hits[0]?.source).toBeUndefined();
    expect(hits[1]?.source).toBe("one.md");
    expect(hits[1]?.position).toBe("p1");

    const only = store.search(["needle"], {
      allowedIds: store.documentIdsOf([hits[0]?.documentId ?? ""]),
    });
    expect(only.map((hit) => hit.documentId)).toStrictEqual(["two"]);
    expect(store.search(["needle"], { allowedIds: new Set() })).toStrictEqual([]);
    expect(store.search([])).toStrictEqual([]);
  });

  test("allowedIds 里的非数字 id 不参与过滤", () => {
    const store = createStore();
    seed(store);

    const hits = store.search(["needle"], { allowedIds: new Set(["not-a-number"]) });
    expect(hits).toStrictEqual([]);
  });

  test("同 docKey 重写替换旧 chunks，df 跟着变", () => {
    const store = createStore();
    seed(store);
    expect(store.documentFrequency(["needle"]).get("needle")).toBe(2);
    expect(store.chunkCount()).toBe(3);

    write(store, {
      docKey: "one",
      // 标题也要换掉：`needle` 还在标题里的话它仍是一个含该词的片段。
      title: "Haystack Guide",
      chunks: [{ body: "haystack delta" }],
    });

    expect(store.chunkCount()).toBe(3);
    expect(store.documentCount()).toBe(3);
    expect(store.documentFrequency(["needle"]).get("needle")).toBe(1);
    expect(store.documentFrequency(["missing"]).get("missing")).toBeUndefined();
    expect(store.search(["alpha"])).toStrictEqual([]);
  });

  test("df 是「含该 term 的 chunk 数」：term 分散在 title 与 body 两列也算进去", () => {
    const store = createStore();
    // `a` 的 title 出现两次（计数 2）、`b` 的 body 出现一次（计数 1）：
    // 按列取计数只能拿到 1，含该 term 的 chunk 数其实是 2。
    write(store, {
      docKey: "a",
      title: "needle needle",
      chunks: [{ body: "haystack only" }],
    });
    write(store, { docKey: "b", title: "other", chunks: [{ body: "needle" }] });

    expect(store.documentFrequency(["needle"]).get("needle")).toBe(2);
    expect(store.documentFrequency(["haystack"]).get("haystack")).toBe(1);
  });

  test("search requiredTerm 只留含该词的片段，分数仍按整组词算", () => {
    const store = createStore();
    write(store, { docKey: "a", title: "A", chunks: [{ body: "needle alpha" }] });
    write(store, { docKey: "b", title: "B", chunks: [{ body: "needle beta" }] });

    const required = store.search(["needle", "beta"], { requiredTerm: "beta" });
    expect(required.map((hit) => hit.documentId)).toStrictEqual(["b"]);
    expect(store.search(["needle"], { requiredTerm: "missing" })).toStrictEqual([]);
  });

  test("removeStale 只留给定 docKey", () => {
    const store = createStore();
    seed(store);

    expect(store.removeStale(["one"])).toBe(2);
    expect(store.documentCount()).toBe(1);
    expect(store.chunkCount()).toBe(1);
    expect(store.search(["haystack"])).toStrictEqual([]);
  });

  test("counts 与平均长度", () => {
    const store = createStore();
    seed(store);

    expect(store.documentCount()).toBe(3);
    expect(store.chunkCount()).toBe(3);
    expect(store.averageChunkLength()).toBeGreaterThan(0);
  });

  test("documentHash 给文档指纹，没有这篇文档回 null", () => {
    const store = createStore();
    write(store, { docKey: "a", title: "A", hash: "sig-1", chunks: [{ body: "one" }] });

    expect(store.documentHash("a")).toBe("sig-1");
    expect(store.documentHash("missing")).toBeNull();
  });

  test("allowedIds 超过 sqlite 变量上限一半也能查", () => {
    const store = createStore();
    seed(store);

    const allowed = new Set<string>(store.documentIdsOf(["one"]));
    // 16400 个 id 是形状闸：防占位符随书大小线性增长。旧实现把它们全拼成 `IN (?,?,…)`，
    // SQL 文本随书线性变长；本机 sqlite 的上限不可达（bun 3.54.0 实测 50 万个占位符仍成功），
    // 所以这条用例不证明撞过上限，只证明这个大集合能查、且走的是不随规模变长的路径。
    let id = 1000;
    while (allowed.size < 16_400) {
      allowed.add(String(id));
      id += 1;
    }

    expect(allowed.size).toBe(16_400);
    expect(
      store.search(["needle"], { allowedIds: allowed }).map((hit) => hit.documentId),
    ).toStrictEqual(["one"]);
    const excluded = new Set<string>(store.chunkIdsOf(["one"]));
    while (excluded.size < 16_400) {
      excluded.add(String(id));
      id += 1;
    }

    // 排除路径单独断言：不排除时是 ["two","one"]，被写成 IN 时是 ["one"]，
    // 只有真的 `NOT IN` 才剩 ["two"]。
    expect(
      store.search(["needle", "beta"], { excludeIds: excluded }).map((hit) => hit.documentId),
    ).toStrictEqual(["two"]);
  });

  test("chunkIdsOf 把文档 id 翻成片段 id，别的文档不带上", () => {
    const store = createStore();
    seed(store);

    const ids = store.chunkIdsOf(["one", "three"]);
    const hits = store.search(["gamma"]);

    expect(ids.size).toBe(2);
    expect(hits.map((hit) => hit.documentId)).toStrictEqual(["three"]);
    expect(hits.every((hit) => ids.has(hit.id))).toBe(true);
    // 不在允许集合里的文档：按集合过滤后一条都没有
    expect(store.search(["needle"], { allowedIds: store.documentIdsOf(["three"]) })).toStrictEqual([]);
    expect(store.chunkIdsOf([]).size).toBe(0);
    expect(store.documentIdsOf([]).size).toBe(0);
  });
});

describe("FtsStore 写批与删陈旧", () => {
  test("写一批再删陈旧：不在 keep 里的文档被删", () => {
    const store = createStore();

    store.writeBatch(
      store.prepareBatch([
        { docKey: "one", title: "Needle", chunks: [{ body: "needle alpha" }] },
        { docKey: "two", title: "Haystack", chunks: [{ body: "haystack" }] },
      ]),
      PROGRESS,
    );
    store.removeStale(["one"]);

    expect(store.documentCount()).toBe(1);
    expect(store.search(["needle"]).map((hit) => hit.documentId)).toStrictEqual(["one"]);
  });

  test("写批灌多片段文档：统计、检索与清旧", () => {
    // 原 `corpus.test.ts` 的断言搬到这里：`Corpus` 只是 `upsertDocument` / `removeStale` 的包装，
    // 它钉的行为（多片段文档的片段计数、检索、按 key 清旧）直接对 `FtsStore` 断言。
    const store = createStore();

    store.writeBatch(
      store.prepareBatch([
        { docKey: "a", title: "Alpha", chunks: [{ body: "needle one" }, { body: "beta" }] },
        { docKey: "b", title: "Beta", chunks: [{ body: "gamma" }] },
      ]),
      PROGRESS,
    );

    expect(store.documentCount()).toBe(2);
    expect(store.chunkCount()).toBe(3);
    expect(store.averageChunkLength()).toBeGreaterThan(0);
    expect(store.search(["needle"]).map((hit) => hit.documentId)).toStrictEqual(["a"]);
    expect(store.removeStale(["b"])).toBe(1);
    expect(store.search(["needle"])).toStrictEqual([]);
  });

  test("removeStale 后不在 keep 里的文档被删、keep 里的原样保留", () => {
    const store = createStore();
    seed(store);

    store.removeStale(["one", "three"]);

    expect(store.documentCount()).toBe(2);
    expect(store.search(["needle"]).map((hit) => hit.documentId)).toStrictEqual(["one"]);
    expect(store.search(["gamma"]).map((hit) => hit.documentId)).toStrictEqual(["three"]);
  });

  test("写批中途抛错整批回滚：新文档不生效，陈旧删除也就没跑", () => {
    const store = createStore();
    seed(store);
    // 第 2 篇的 `doc_key` 是 NOT NULL 列，空值让它在写库时抛错：第 1 篇已经写进去，正好能看出整批回滚。
    // 陈旧删除挪到了 `writeBatch` 之后，抛错时那一步根本到不了。
    expect(() =>
      store.writeBatch(
        store.prepareBatch([
          { docKey: "one", title: "Changed", chunks: [{ body: "changed text" }] },
          { docKey: null as unknown as string, title: "Four", chunks: [{ body: "four" }] },
        ]),
        PROGRESS,
      ),
    ).toThrow();

    expect(store.documentCount()).toBe(3);
    expect(store.search(["needle"]).map((hit) => hit.documentId)).toStrictEqual(["two", "one"]);
    expect(store.search(["alpha"]).map((hit) => hit.documentId)).toStrictEqual(["one"]);
    expect(store.search(["changed"])).toStrictEqual([]);
    expect(store.search(["four"])).toStrictEqual([]);
    // 回滚后连接还能用：没有漏下的 OPEN 事务把后续写入卡住。
    write(store, { docKey: "later", title: "Later", chunks: [{ body: "later" }] });
    expect(store.documentCount()).toBe(4);
  });
});

describe("FtsStore 分批写与进度", () => {
  test("prepareBatch 在事务外切词，writeBatch 一批一个事务并推进度", () => {
    const store = createStore();

    const prepared = store.prepareBatch([
      { docKey: "one", title: "Needle Guide", chunks: [{ body: "needle alpha" }] },
      { docKey: "two", title: "Haystack", chunks: [{ body: "haystack", position: "p2" }] },
    ]);
    // 切词阶段一行都没写
    expect(store.documentCount()).toBe(0);

    store.writeBatch(prepared, {
      bookKey: "book-1",
      signature: "sig-1",
      totalUnits: 3,
      doneUnits: 2,
      status: "building",
      updatedAt: "2026-12-07T20:00:00.000+08:00",
    });

    expect(store.documentCount()).toBe(2);
    expect(store.search(["needle"]).map((hit) => hit.documentId)).toStrictEqual(["one"]);
    expect(store.progressOf("book-1")).toStrictEqual({
      bookKey: "book-1",
      signature: "sig-1",
      totalUnits: 3,
      doneUnits: 2,
      status: "building",
      updatedAt: "2026-12-07T20:00:00.000+08:00",
    });
    expect(store.progressOf("missing")).toBeNull();
  });

  test("同一批重写两遍幂等：文档、片段、进度行都只有一份", () => {
    const store = createStore();
    const progress = {
      bookKey: "book-1",
      signature: "sig-1",
      totalUnits: 1,
      doneUnits: 1,
      status: "done" as const,
      updatedAt: "2026-12-07T20:00:00.000+08:00",
    };
    const prepared = () =>
      store.prepareBatch([{ docKey: "one", title: "Needle", chunks: [{ body: "needle" }] }]);

    store.writeBatch(prepared(), progress);
    store.writeBatch(prepared(), progress);

    expect(store.documentCount()).toBe(1);
    expect(store.chunkCount()).toBe(1);
    expect(store.progressOf("book-1")?.doneUnits).toBe(1);
  });

  test("writeBatch 中途抛错：这一批的文档与进度行都不生效", () => {
    const store = createStore();
    write(store, { docKey: "one", title: "Needle", chunks: [{ body: "needle" }] });
    const prepared = store.prepareBatch([
      { docKey: "two", title: "Two", chunks: [{ body: "two" }] },
      { docKey: "three", title: "Three", chunks: [{ body: "three" }] },
    ]);
    // `status` 是 NOT NULL：故意给个空值，让写进度行那一步报错（文档已经写完），看同一事务里
    // 已经写进去的文档与片段会不会一起回滚（内层写不再开事务，全靠外层这一个）。
    // `bookKey` 用 `book-2`：seed 那一批已经写了 `book-1` 的进度行，这里要看的是「这一批」没写进去。
    const badProgress = {
      bookKey: "book-2",
      signature: "sig-1",
      totalUnits: 3,
      doneUnits: 3,
      status: null as unknown as "building",
      updatedAt: "2026-12-07T20:00:00.000+08:00",
    };

    expect(() => store.writeBatch(prepared, badProgress)).toThrow();

    expect(store.documentCount()).toBe(1);
    expect(store.chunkCount()).toBe(1);
    expect(store.search(["three"])).toStrictEqual([]);
    expect(store.progressOf("book-2")).toBeNull();
  });

  test("saveProgress 只写进度：done / failed 两档不碰文档", () => {
    const store = createStore();
    store.saveProgress({
      bookKey: "book-1",
      signature: "sig-1",
      totalUnits: 5,
      doneUnits: 2,
      status: "failed",
      updatedAt: "2026-12-07T20:00:00.000+08:00",
    });

    expect(store.progressOf("book-1")?.status).toBe("failed");
    expect(store.progressOf("book-1")?.doneUnits).toBe(2);
    expect(store.documentCount()).toBe(0);
  });
});

/** 老版本建过的库：`chunk_vocab` 是 `'col'`，`user_version` 停在 0。 */
const OLD_SCHEMA = `
CREATE TABLE IF NOT EXISTS documents(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_key TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  hash TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS chunks(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  heading TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  ord INTEGER NOT NULL DEFAULT 0,
  position TEXT NOT NULL DEFAULT ''
);
CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(
  title, heading, body, content='', contentless_delete=1
);
CREATE VIRTUAL TABLE IF NOT EXISTS chunk_vocab USING fts5vocab(chunk_fts,'col');
`;

async function withTempDir(run: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "rag-store-"));

  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 直接读库里的 `user_version`（绕开 `FtsStore` 的校验）。 */
function versionOf(path: string): number {
  const db = new Database(path, { create: true });
  const row = db.query("PRAGMA user_version").get() as { user_version: number };

  db.close();

  return row.user_version;
}

describe("FtsStore 开库", () => {
  test("文件库用 WAL：journal_mode 是 wal", async () => {
    await withTempDir((dir) => {
      const path = join(dir, "wal.db");
      const store = new FtsStore({ path, language: "en" });
      write(store, { docKey: "a", title: "Needle", chunks: [{ body: "needle" }] });
      store.close();

      // 另开一个连接读：journal_mode 落在库头，重启后仍然是 wal。
      const db = new Database(path, { create: true });
      const mode = db.query("PRAGMA journal_mode").get() as { journal_mode: string };

      db.close();

      expect(mode.journal_mode).toBe("wal");
    });
  });

  test("内存库跳过 WAL：打开不抛错，写入照常", () => {
    // 内存库不支持 WAL，设了只会退回 `memory`：这条只钉「不能因此报错」。
    const store = createStore();

    expect(() => {
      write(store, { docKey: "a", title: "Needle", chunks: [{ body: "needle" }] });
    }).not.toThrow();
    expect(store.documentCount()).toBe(1);
    store.close();
  });
});

describe("FtsStore schema 版本", () => {
  test("版本相同：不动已有数据，df 仍按 'row' 算", async () => {
    await withTempDir((dir) => {
      const path = join(dir, "rag.db");
      const first = new FtsStore({ path, language: "en" });
      write(first, {
        docKey: "a",
        title: "needle needle",
        chunks: [{ body: "haystack only" }],
      });
      write(first, { docKey: "b", title: "other", chunks: [{ body: "needle" }] });
      first.close();

      const reopened = new FtsStore({ path, language: "en" });
      expect(reopened.documentCount()).toBe(2);
      expect(reopened.documentFrequency(["needle"]).get("needle")).toBe(2);
      reopened.close();

      expect(versionOf(path)).toBe(3);
    });
  });

  test("空库：建出全部表并写 user_version", async () => {
    await withTempDir((dir) => {
      const path = join(dir, "empty.db");
      new FtsStore({ path, language: "en" }).close();

      const db = new Database(path, { create: true });
      const version = db.query("PRAGMA user_version").get() as { user_version: number };
      const tables = db
        .query(
          "SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('documents','chunks','chunk_fts','chunk_vocab','index_progress')",
        )
        .get() as { n: number };

      db.close();

      expect(version.user_version).toBe(3);
      expect(tables.n).toBe(5);
    });
  });

  test("版本 0 且是 'col' 老库：清表重建，旧数据不保留，重建后能写能查", async () => {
    await withTempDir((dir) => {
      const path = join(dir, "old.db");
      const old = new Database(path, { create: true });
      old.exec(OLD_SCHEMA);
      old.run("INSERT INTO documents(doc_key, title) VALUES('old', 'Old')");
      old.close();

      const store = new FtsStore({ path, language: "en" });
      expect(store.documentCount()).toBe(0);
      write(store, {
        docKey: "a",
        title: "Needle Guide",
        chunks: [{ body: "needle alpha" }],
      });
      expect(store.search(["needle"]).map((hit) => hit.documentId)).toStrictEqual(["a"]);
      store.close();

      expect(versionOf(path)).toBe(3);
    });
  });

  test("版本 0 且是 'row' 库：清表重建，旧数据不保留", async () => {
    await withTempDir((dir) => {
      const path = join(dir, "row-zero.db");
      const first = new FtsStore({ path, language: "en" });
      write(first, { docKey: "old", title: "Old", chunks: [{ body: "needle" }] });
      first.close();

      const db = new Database(path, { create: true });
      db.exec("PRAGMA user_version = 0");
      db.close();

      const store = new FtsStore({ path, language: "en" });
      expect(store.documentCount()).toBe(0);
      expect(store.search(["needle"])).toStrictEqual([]);
      store.close();

      expect(versionOf(path)).toBe(3);
    });
  });

  test("版本 2 的库（没有进度表）：清表重建，进度表建出来", async () => {
    await withTempDir((dir) => {
      const path = join(dir, "v2.db");
      const first = new FtsStore({ path, language: "en" });
      write(first, { docKey: "old", title: "Old", chunks: [{ body: "needle" }] });
      first.close();

      const db = new Database(path, { create: true });
      db.exec("PRAGMA user_version = 2");
      db.run("DROP TABLE index_progress");
      db.close();

      const store = new FtsStore({ path, language: "en" });
      // 版本偏小是破坏性重置：旧文档不留，进度表与其它表一起重建
      expect(store.documentCount()).toBe(0);
      expect(store.progressOf("any")).toBeNull();
      store.close();

      expect(versionOf(path)).toBe(3);
    });
  });

  test("只有残留表（旧形态 chunk_fts）、没有 documents：清残留后建齐，删除路径可用", async () => {
    await withTempDir((dir) => {
      const path = join(dir, "residue.db");
      const db = new Database(path, { create: true });
      db.exec(
        "CREATE VIRTUAL TABLE chunk_fts USING fts5(title,heading,body,content='');" +
          "CREATE VIRTUAL TABLE chunk_vocab USING fts5vocab(chunk_fts,'row');",
      );
      db.close();

      const store = new FtsStore({ path, language: "en" });
      write(store, { docKey: "a", title: "Needle", chunks: [{ body: "needle" }] });
      expect(store.search(["needle"]).map((hit) => hit.documentId)).toStrictEqual(["a"]);
      expect(store.removeStale([])).toBe(1);
      expect(store.documentCount()).toBe(0);
      store.close();

      expect(versionOf(path)).toBe(3);
    });
  });

  test("残留旧 chunks（多一列）与旧 chunk_fts、没有 documents：整体重建", async () => {
    await withTempDir((dir) => {
      const path = join(dir, "residue-old.db");
      const db = new Database(path, { create: true });
      db.exec(
        "CREATE TABLE chunks(id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL," +
          "heading TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, ord INTEGER NOT NULL DEFAULT 0," +
          "position TEXT NOT NULL DEFAULT '', legacy TEXT);" +
          "CREATE VIRTUAL TABLE chunk_fts USING fts5(title,heading,body,content='');",
      );
      db.close();

      const store = new FtsStore({ path, language: "en" });
      write(store, { docKey: "a", title: "Needle", chunks: [{ body: "needle" }] });
      expect(store.search(["needle"]).map((hit) => hit.documentId)).toStrictEqual(["a"]);
      expect(store.removeStale([])).toBe(1);
      store.close();

      const check = new Database(path, { create: true });
      const columns = check.query("PRAGMA table_info(chunks)").all() as { name: string }[];

      check.close();

      expect(columns.map((column) => column.name)).not.toContain("legacy");
      expect(versionOf(path)).toBe(3);
    });
  });

  test("版本更大：抛错且不清表", async () => {
    await withTempDir((dir) => {
      const path = join(dir, "new.db");
      const first = new FtsStore({ path, language: "en" });
      write(first, { docKey: "keep", title: "Keep", chunks: [{ body: "keep" }] });
      first.close();

      const db = new Database(path, { create: true });
      db.exec("PRAGMA user_version = 4");
      db.close();

      expect(() => new FtsStore({ path, language: "en" })).toThrow(/库比代码新，先升级代码/);

      const check = new Database(path, { create: true });
      const docs = check.query("SELECT COUNT(*) AS n FROM documents").get() as { n: number };
      const version = check.query("PRAGMA user_version").get() as { user_version: number };

      check.close();

      expect(docs.n).toBe(1);
      expect(version.user_version).toBe(4);
    });
  });
});
