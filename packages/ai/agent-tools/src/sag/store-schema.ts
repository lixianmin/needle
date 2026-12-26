import type { Database } from "bun:sqlite";

const SCHEMA = `CREATE TABLE IF NOT EXISTS documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_key TEXT UNIQUE NOT NULL, title TEXT NOT NULL, hash TEXT NOT NULL DEFAULT '', meta TEXT NOT NULL DEFAULT '{}'); CREATE TABLE IF NOT EXISTS chunks(id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, heading TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, ord INTEGER NOT NULL DEFAULT 0, position TEXT NOT NULL DEFAULT ''); CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(document_id); CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(title, heading, body, content='', contentless_delete=1); CREATE VIRTUAL TABLE IF NOT EXISTS chunk_vocab USING fts5vocab(chunk_fts,'row'); CREATE TABLE IF NOT EXISTS index_progress(book_key TEXT PRIMARY KEY, signature TEXT NOT NULL, total_units INTEGER NOT NULL, done_units INTEGER NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL);`;
const SCHEMA_VERSION = 3;
const DROP_TABLES =
  "DROP TABLE IF EXISTS chunk_vocab; DROP TABLE IF EXISTS chunk_fts; DROP TABLE IF EXISTS chunks; DROP TABLE IF EXISTS documents; DROP TABLE IF EXISTS index_progress;";

function hasDocuments(db: Database): boolean {
  return (
    (
      db.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'documents'").get() as {
        n: number;
      }
    ).n > 0
  );
}

/** 库比代码新：那是旧代码在打开新库，清表会毁掉较新版本的数据，只抛错。 */
export function openSchema(db: Database, path: string): void {
  const version = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (version > SCHEMA_VERSION) {
    throw new Error(
      `rag 库（${path}）的 schema 版本是 ${version}，比代码认识的 ${SCHEMA_VERSION} 新：库比代码新，先升级代码。`,
    );
  }

  if (hasDocuments(db) && version === SCHEMA_VERSION) {
    return;
  }

  db.run(DROP_TABLES);
  db.run(SCHEMA);
  db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}
