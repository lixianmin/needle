import { Database } from "bun:sqlite";

import {
  candidateOf,
  type CountRow,
  type DocumentRow,
  type HitRow,
  type IndexProgressRow,
  matchExpression,
  numericIds,
  type ProgressDbRow,
  progressOfRow,
  quote,
  type VocabRow,
} from "./store-query.js";
import { openSchema } from "./store-schema.js";
import { Tokenizer } from "./tokenizer.js";
import type { Candidate, DocumentInput } from "./types.js";

export type IndexStatus = "building" | "done" | "failed";
export type IndexProgress = IndexProgressRow;

export type PreparedChunk = {
  readonly heading: string;
  readonly body: string;
  readonly ord: number;
  readonly position: string;
  readonly headingIndex: string;
  readonly bodyIndex: string;
};

export type PreparedDocument = {
  readonly docKey: string;
  readonly title: string;
  readonly hash: string;
  readonly meta: string;
  readonly titleIndex: string;
  readonly chunks: readonly PreparedChunk[];
};

export type SearchOptions = {
  /** 允许命中的 document id 集合（由 `documentIdsOf(docKeys)` 得到，按 document_id 过滤）。 */
  readonly allowedIds?: ReadonlySet<string>;
  /** 排除命中的 chunk id 集合（按 rowid 过滤）。 */
  readonly excludeIds?: ReadonlySet<string>;
  readonly requiredTerm?: string;
  readonly limit?: number;
};

export type FtsStoreOptions = { readonly path?: string; readonly language?: string };

export class FtsStore {
  private readonly _tokenizer: Tokenizer;
  private readonly _db: Database;

  public constructor(options: FtsStoreOptions = {}) {
    const path = options.path ?? ":memory:";
    this._tokenizer = new Tokenizer({ language: options.language });
    this._db = new Database(path, { create: true });
    this._db.run("PRAGMA foreign_keys = ON");
    this._db.run("PRAGMA busy_timeout = 5000");
    if (path !== ":memory:") {
      this._db.run("PRAGMA journal_mode = WAL");
      this._db.run("PRAGMA synchronous = NORMAL");
    }

    try {
      openSchema(this._db, path);
    } catch (error) {
      this._db.close();
      throw error;
    }
  }

  public get tokenizer(): Tokenizer {
    return this._tokenizer;
  }

  public prepareBatch(documents: readonly DocumentInput[]): PreparedDocument[] {
    return documents.map((document) => this._prepareOne(document));
  }

  public writeBatch(prepared: readonly PreparedDocument[], progress: IndexProgress): void {
    this._transaction(() => {
      for (const document of prepared) {
        this._writePrepared(document);
      }

      this._writeProgress(progress);
    });
  }

  public saveProgress(progress: IndexProgress): void {
    this._transaction(() => this._writeProgress(progress));
  }

  public progressOf(bookKey: string): IndexProgress | null {
    const row = this._db
      .query("SELECT * FROM index_progress WHERE book_key = ?")
      .get(bookKey) as ProgressDbRow | null;
    return row === null ? null : progressOfRow(row);
  }

  public clearProgress(bookKey: string): void {
    this._db.run("DELETE FROM index_progress WHERE book_key = ?", [bookKey]);
  }

  public removeStale(docKeys: Iterable<string>): number {
    const keep = new Set(docKeys);
    return this._removeWhere((key) => !keep.has(key));
  }

  public removeDocuments(docKeys: Iterable<string>): number {
    const wanted = new Set(docKeys);
    return wanted.size === 0 ? 0 : this._removeWhere((key) => wanted.has(key));
  }

  public documentHash(docKey: string): string | null {
    const row = this._db.query("SELECT hash FROM documents WHERE doc_key = ?").get(docKey) as {
      hash: string;
    } | null;
    return row?.hash ?? null;
  }

  public chunkIdsOf(docKeys: Iterable<string>): Set<string> {
    const wanted = new Set(docKeys);
    const rows = this._db
      .query(
        "SELECT c.id AS id, d.doc_key AS doc_key FROM chunks c JOIN documents d ON d.id = c.document_id",
      )
      .all() as { id: number; doc_key: string }[];
    const ids = new Set<string>();
    for (const row of rows) {
      if (wanted.has(row.doc_key)) {
        ids.add(String(row.id));
      }
    }

    return ids;
  }

  public documentIdsOf(docKeys: Iterable<string>): Set<string> {
    const wanted = new Set(docKeys);
    const rows = this._db.query("SELECT id, doc_key FROM documents").all() as DocumentRow[];
    const ids = new Set<string>();
    for (const row of rows) {
      if (wanted.has(row.doc_key)) {
        ids.add(String(row.id));
      }
    }

    return ids;
  }

  public search(terms: readonly string[], options: SearchOptions = {}): Candidate[] {
    const baseExpression = matchExpression(terms);
    if (baseExpression === "") {
      return [];
    }

    const expression =
      options.requiredTerm === undefined || options.requiredTerm === ""
        ? baseExpression
        : `(${baseExpression}) AND ${quote(options.requiredTerm)}`;

    const allowed = numericIds(options.allowedIds);
    if (options.allowedIds !== undefined && allowed.length === 0) {
      return [];
    }

    const excluded = numericIds(options.excludeIds);
    const filters: string[] = [];
    if (allowed.length > 0) {
      filters.push("c.document_id IN (SELECT value FROM json_each(?))");
    }

    if (excluded.length > 0) {
      filters.push("chunk_fts.rowid NOT IN (SELECT value FROM json_each(?))");
    }

    const where = filters.length === 0 ? "" : ` AND ${filters.join(" AND ")}`;
    const sql = `SELECT c.id AS id, c.document_id AS document_id, d.doc_key AS doc_key, d.title AS title, d.hash AS hash, d.meta AS meta, c.heading AS heading, c.body AS body, c.position AS position, bm25(chunk_fts,2,2,1) AS score FROM chunk_fts JOIN chunks c ON c.id = chunk_fts.rowid JOIN documents d ON d.id = c.document_id WHERE chunk_fts MATCH ?${where} ORDER BY score, c.id LIMIT ?`;
    const params: (string | number)[] = [expression];
    if (allowed.length > 0) {
      params.push(JSON.stringify(allowed));
    }

    if (excluded.length > 0) {
      params.push(JSON.stringify(excluded));
    }

    params.push(Math.max(0, options.limit ?? 50));
    const rows = this._db.query(sql).all(...params) as HitRow[];
    return rows.map((row, index) => candidateOf(row, index));
  }

  public documentFrequency(terms: readonly string[]): Map<string, number> {
    const unique = [...new Set(terms.filter((term) => term !== ""))];
    const frequencies = new Map<string, number>();
    const words = unique.filter((term) => !term.includes(" "));
    const phrases = unique.filter((term) => term.includes(" "));
    if (words.length > 0) {
      const placeholders = words.map(() => "?").join(",");
      const rows = this._db
        .query(`SELECT term, doc FROM chunk_vocab WHERE term IN (${placeholders})`)
        .all(...words) as VocabRow[];
      for (const row of rows) {
        frequencies.set(row.term, row.doc);
      }
    }

    for (const phrase of phrases) {
      const row = this._db
        .query("SELECT COUNT(*) AS n FROM chunk_fts WHERE chunk_fts MATCH ?")
        .get(quote(phrase)) as CountRow;
      frequencies.set(phrase, row.n);
    }

    return frequencies;
  }

  public chunkCount(): number {
    return this._scalar("SELECT COUNT(*) AS n FROM chunks").n;
  }

  public documentCount(): number {
    return this._scalar("SELECT COUNT(*) AS n FROM documents").n;
  }

  public averageChunkLength(): number {
    const row = this._db.query("SELECT AVG(LENGTH(body)) AS n FROM chunks").get() as {
      n: number | null;
    };
    return row.n ?? 0;
  }

  public close(): void {
    this._db.close();
  }

  private _scalar(sql: string): CountRow {
    return this._db.query(sql).get() as CountRow;
  }

  private _removeWhere(predicate: (docKey: string) => boolean): number {
    const rows = this._db.query("SELECT id, doc_key FROM documents").all() as DocumentRow[];
    let removed = 0;
    this._transaction(() => {
      for (const row of rows) {
        if (predicate(row.doc_key)) {
          this._deleteChunksOf(row.id);
          this._db.run("DELETE FROM documents WHERE id = ?", [row.id]);
          removed += 1;
        }
      }
    });
    return removed;
  }

  private _prepareOne(document: DocumentInput): PreparedDocument {
    return {
      docKey: document.docKey,
      title: document.title,
      hash: document.hash ?? "",
      meta: JSON.stringify(document.meta ?? {}),
      titleIndex: this._indexText(document.title),
      chunks: document.chunks.map((chunk) => ({
        heading: chunk.heading ?? "",
        body: chunk.body,
        ord: chunk.ord ?? 0,
        position: chunk.position ?? "",
        headingIndex: this._indexText(chunk.heading ?? ""),
        bodyIndex: this._indexText(chunk.body),
      })),
    };
  }

  private _writePrepared(document: PreparedDocument): number {
    const existing = this._db
      .query("SELECT id FROM documents WHERE doc_key = ?")
      .get(document.docKey) as { id: number } | null;
    let documentId: number;
    if (existing === null) {
      this._db.run("INSERT INTO documents(doc_key, title, hash, meta) VALUES(?,?,?,?)", [
        document.docKey,
        document.title,
        document.hash,
        document.meta,
      ]);
      documentId = this._lastInsertId();
    } else {
      documentId = existing.id;
      this._deleteChunksOf(documentId);
      this._db.run("UPDATE documents SET title = ?, hash = ?, meta = ? WHERE id = ?", [
        document.title,
        document.hash,
        document.meta,
        documentId,
      ]);
    }

    for (const chunk of document.chunks) {
      this._insertChunk(documentId, document, chunk);
    }

    return documentId;
  }

  private _writeProgress(progress: IndexProgress): void {
    this._db.run(
      `INSERT INTO index_progress(book_key, signature, total_units, done_units, status, updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(book_key) DO UPDATE SET signature = excluded.signature, total_units = excluded.total_units, done_units = excluded.done_units, status = excluded.status, updated_at = excluded.updated_at`,
      [
        progress.bookKey,
        progress.signature,
        progress.totalUnits,
        progress.doneUnits,
        progress.status,
        progress.updatedAt,
      ],
    );
  }

  private _transaction<T>(fn: () => T extends Promise<unknown> ? never : T): T {
    return this._db.transaction(fn as () => T)();
  }

  private _deleteChunksOf(documentId: number): void {
    const rows = this._db.query("SELECT id FROM chunks WHERE document_id = ?").all(documentId) as {
      id: number;
    }[];
    for (const row of rows) {
      this._db.run("DELETE FROM chunk_fts WHERE rowid = ?", [row.id]);
    }

    this._db.run("DELETE FROM chunks WHERE document_id = ?", [documentId]);
  }

  private _insertChunk(documentId: number, document: PreparedDocument, chunk: PreparedChunk): void {
    this._db.run(
      "INSERT INTO chunks(document_id, heading, body, ord, position) VALUES(?,?,?,?,?)",
      [documentId, chunk.heading, chunk.body, chunk.ord, chunk.position],
    );
    this._db.run("INSERT INTO chunk_fts(rowid, title, heading, body) VALUES(?,?,?,?)", [
      this._lastInsertId(),
      document.titleIndex,
      chunk.headingIndex,
      chunk.bodyIndex,
    ]);
  }

  private _indexText(text: string): string {
    return this._tokenizer.tokenize(text).join(" ");
  }

  private _lastInsertId(): number {
    return (this._db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id;
  }
}
