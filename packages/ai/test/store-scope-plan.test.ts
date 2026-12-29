import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { FtsStore } from "../src/agent-tools/sag/store.js";

/** 合成库规模：约 7k chunks（teacher 生产实测 7355 个 id 的同量级）。 */
const DOC_COUNT = 105;
const CHUNKS_PER_DOC = 70;
const QUERY_LIMIT = 50;

const COLUMNS =
  "SELECT c.id AS id, c.document_id AS document_id, d.doc_key AS doc_key, d.title AS title, d.hash AS hash, d.meta AS meta, c.heading AS heading, c.body AS body, c.position AS position, bm25(chunk_fts,2,2,1) AS score";

const FROM = "FROM chunk_fts JOIN chunks c ON c.id = chunk_fts.rowid JOIN documents d ON d.id = c.document_id";

const TAIL = "WHERE chunk_fts MATCH ?";

const ORDER = "ORDER BY score, c.id LIMIT ?";

function sqlWith(filter: string): string {
  return `${COLUMNS} ${FROM} ${TAIL}${filter} ${ORDER}`;
}

const OLD_SQL = sqlWith(" AND chunk_fts.rowid IN (SELECT value FROM json_each(?))");
const NEW_SQL = sqlWith(" AND c.document_id IN (SELECT value FROM json_each(?))");
const PLAIN_SQL = sqlWith("");

type Seed = {
  readonly store: FtsStore;
  readonly db: Database;
  readonly docKeys: readonly string[];
};

async function withSynthetic(run: (seed: Seed) => Promise<void> | void): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "sag-scope-"));

  try {
    const path = join(dir, "synthetic.db");
    const store = new FtsStore({ path, language: "en" });
    const db = new Database(path, { create: true });
    db.run("PRAGMA busy_timeout = 5000");
    const docKeys: string[] = [];
    db.transaction(() => {
      for (let doc = 0; doc < DOC_COUNT; doc += 1) {
        const docKey = `doc-${doc}`;
        docKeys.push(docKey);
        db.run("INSERT INTO documents(doc_key, title, hash, meta) VALUES(?,?,?,?)", [
          docKey,
          docKey,
          "",
          "{}",
        ]);
        const documentId = (
          db.query("SELECT last_insert_rowid() AS id").get() as { id: number }
        ).id;
        for (let chunk = 0; chunk < CHUNKS_PER_DOC; chunk += 1) {
          db.run(
            "INSERT INTO chunks(document_id, heading, body, ord, position) VALUES(?,?,?,?,?)",
            [documentId, "", `needle alpha${chunk % 7}`, chunk, ""],
          );
          const chunkId = (
            db.query("SELECT last_insert_rowid() AS id").get() as { id: number }
          ).id;
          db.run("INSERT INTO chunk_fts(rowid, title, heading, body) VALUES(?,?,?,?)", [
            chunkId,
            `${docKey} title`,
            "",
            `needle alpha${chunk % 7} shared`,
          ]);
        }
      }
    })();
    await run({ store, db, docKeys });
    db.close();
    store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function planOf(db: Database, sql: string, params: (string | number)[]): string {
  const rows = db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[];
  return rows.map((row) => row.detail).join("\n");
}

function meanMs(run: () => void, iterations = 5): number {
  run();

  const startedAt = performance.now();
  for (let index = 0; index < iterations; index += 1) {
    run();
  }

  return (performance.now() - startedAt) / iterations;
}

function idsOf(db: Database, sql: string, params: (string | number)[]): string[] {
  const rows = db.query(sql).all(...params) as { id: number }[];
  return rows.map((row) => String(row.id));
}

describe("SAG 作用域过滤的 FTS 查询计划与耗时", () => {
  test("旧写法按 chunk id 过滤把 FTS 计划带成逐 id 探测，新写法保持 MATCH 驱动", async () => {
    await withSynthetic(({ store, db, docKeys }) => {
      const chunkIds = JSON.stringify([...store.chunkIdsOf(docKeys)]);
      const docIds = JSON.stringify([...store.documentIdsOf(docKeys)]);
      const oldPlan = planOf(db, OLD_SQL, ["needle", chunkIds, QUERY_LIMIT]);
      const newPlan = planOf(db, NEW_SQL, ["needle", docIds, QUERY_LIMIT]);

      expect(oldPlan).toContain("VIRTUAL TABLE INDEX 0:=M3");
      expect(newPlan).not.toContain("=M3");
      expect(newPlan).toContain("0:M3");
    });
  });

  test("现状写法显著慢于无过滤，修复后回落到 2ms 档", async () => {
    await withSynthetic(({ store, db, docKeys }) => {
      const chunkIds = JSON.stringify([...store.chunkIdsOf(docKeys)]);
      const allowedDocIds = store.documentIdsOf(docKeys);
      const docIds = JSON.stringify([...allowedDocIds]);

      const plainMs = meanMs(() => {
        db.query(PLAIN_SQL).all("needle", QUERY_LIMIT);
      });
      const oldMs = meanMs(() => {
        db.query(OLD_SQL).all("needle", chunkIds, QUERY_LIMIT);
      });
      const newMs = meanMs(() => {
        db.query(NEW_SQL).all("needle", docIds, QUERY_LIMIT);
      });
      const storeMs = meanMs(() => {
        store.search(["needle"], { allowedIds: allowedDocIds });
      });

      // 放宽阈值防 CI 抖动：现状至少比无过滤慢 5 倍，修复后均值不超过 10ms。
      expect(oldMs).toBeGreaterThanOrEqual(plainMs * 5);
      expect(oldMs / plainMs).toBeGreaterThanOrEqual(5);
      expect(newMs).toBeLessThanOrEqual(10);
      expect(storeMs).toBeLessThanOrEqual(10);
    });
  });

  test("新旧写法结果集逐 id 相等，documentIdsOf 按 doc_key 映射", async () => {
    await withSynthetic(({ store, db, docKeys }) => {
      const subsets = [docKeys, ["doc-0", "doc-5", "doc-17", "doc-42", "doc-104"]];
      const queries = [["needle"], ["alpha3"], ["needle", "alpha5"]];
      let samples = 0;
      for (const subset of subsets) {
        const chunkIds = JSON.stringify([...store.chunkIdsOf(subset)]);
        const allowedDocIds = store.documentIdsOf(subset);
        const docIds = JSON.stringify([...allowedDocIds]);
        for (const terms of queries) {
          const expression = terms.join(" OR ");
          const oldIds = idsOf(db, OLD_SQL, [expression, chunkIds, QUERY_LIMIT]);
          const newIds = idsOf(db, NEW_SQL, [expression, docIds, QUERY_LIMIT]);
          const storeIds = store.search(terms, { allowedIds: allowedDocIds }).map((hit) => hit.id);
          expect(newIds).toStrictEqual(oldIds);
          expect(storeIds).toStrictEqual(oldIds);
          samples += 1;
        }
      }

      expect(samples).toBe(6);
      expect(store.documentIdsOf([])).toStrictEqual(new Set());
      expect(store.documentIdsOf(["doc-0", "doc-104"])).toStrictEqual(new Set(["1", "105"]));
    });
  });
});
