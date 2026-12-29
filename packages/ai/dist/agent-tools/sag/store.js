import { Database } from "bun:sqlite";
import { candidateOf, matchExpression, numericIds, progressOfRow, quote, } from "./store-query.js";
import { openSchema } from "./store-schema.js";
import { Tokenizer } from "./tokenizer.js";
export class FtsStore {
    _tokenizer;
    _db;
    constructor(options = {}) {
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
        }
        catch (error) {
            this._db.close();
            throw error;
        }
    }
    get tokenizer() {
        return this._tokenizer;
    }
    prepareBatch(documents) {
        return documents.map((document) => this._prepareOne(document));
    }
    writeBatch(prepared, progress) {
        this._transaction(() => {
            for (const document of prepared) {
                this._writePrepared(document);
            }
            this._writeProgress(progress);
        });
    }
    saveProgress(progress) {
        this._transaction(() => this._writeProgress(progress));
    }
    progressOf(bookKey) {
        const row = this._db
            .query("SELECT * FROM index_progress WHERE book_key = ?")
            .get(bookKey);
        return row === null ? null : progressOfRow(row);
    }
    clearProgress(bookKey) {
        this._db.run("DELETE FROM index_progress WHERE book_key = ?", [bookKey]);
    }
    removeStale(docKeys) {
        const keep = new Set(docKeys);
        return this._removeWhere((key) => !keep.has(key));
    }
    removeDocuments(docKeys) {
        const wanted = new Set(docKeys);
        return wanted.size === 0 ? 0 : this._removeWhere((key) => wanted.has(key));
    }
    documentHash(docKey) {
        const row = this._db.query("SELECT hash FROM documents WHERE doc_key = ?").get(docKey);
        return row?.hash ?? null;
    }
    chunkIdsOf(docKeys) {
        const wanted = new Set(docKeys);
        const rows = this._db
            .query("SELECT c.id AS id, d.doc_key AS doc_key FROM chunks c JOIN documents d ON d.id = c.document_id")
            .all();
        const ids = new Set();
        for (const row of rows) {
            if (wanted.has(row.doc_key)) {
                ids.add(String(row.id));
            }
        }
        return ids;
    }
    documentIdsOf(docKeys) {
        const wanted = new Set(docKeys);
        const rows = this._db.query("SELECT id, doc_key FROM documents").all();
        const ids = new Set();
        for (const row of rows) {
            if (wanted.has(row.doc_key)) {
                ids.add(String(row.id));
            }
        }
        return ids;
    }
    search(terms, options = {}) {
        const baseExpression = matchExpression(terms);
        if (baseExpression === "") {
            return [];
        }
        const expression = options.requiredTerm === undefined || options.requiredTerm === ""
            ? baseExpression
            : `(${baseExpression}) AND ${quote(options.requiredTerm)}`;
        const allowed = numericIds(options.allowedIds);
        if (options.allowedIds !== undefined && allowed.length === 0) {
            return [];
        }
        const excluded = numericIds(options.excludeIds);
        const filters = [];
        if (allowed.length > 0) {
            filters.push("c.document_id IN (SELECT value FROM json_each(?))");
        }
        if (excluded.length > 0) {
            filters.push("chunk_fts.rowid NOT IN (SELECT value FROM json_each(?))");
        }
        const where = filters.length === 0 ? "" : ` AND ${filters.join(" AND ")}`;
        const sql = `SELECT c.id AS id, c.document_id AS document_id, d.doc_key AS doc_key, d.title AS title, d.hash AS hash, d.meta AS meta, c.heading AS heading, c.body AS body, c.position AS position, bm25(chunk_fts,2,2,1) AS score FROM chunk_fts JOIN chunks c ON c.id = chunk_fts.rowid JOIN documents d ON d.id = c.document_id WHERE chunk_fts MATCH ?${where} ORDER BY score, c.id LIMIT ?`;
        const params = [expression];
        if (allowed.length > 0) {
            params.push(JSON.stringify(allowed));
        }
        if (excluded.length > 0) {
            params.push(JSON.stringify(excluded));
        }
        params.push(Math.max(0, options.limit ?? 50));
        const rows = this._db.query(sql).all(...params);
        return rows.map((row, index) => candidateOf(row, index));
    }
    documentFrequency(terms) {
        const unique = [...new Set(terms.filter((term) => term !== ""))];
        const frequencies = new Map();
        const words = unique.filter((term) => !term.includes(" "));
        const phrases = unique.filter((term) => term.includes(" "));
        if (words.length > 0) {
            const placeholders = words.map(() => "?").join(",");
            const rows = this._db
                .query(`SELECT term, doc FROM chunk_vocab WHERE term IN (${placeholders})`)
                .all(...words);
            for (const row of rows) {
                frequencies.set(row.term, row.doc);
            }
        }
        for (const phrase of phrases) {
            const row = this._db
                .query("SELECT COUNT(*) AS n FROM chunk_fts WHERE chunk_fts MATCH ?")
                .get(quote(phrase));
            frequencies.set(phrase, row.n);
        }
        return frequencies;
    }
    chunkCount() {
        return this._scalar("SELECT COUNT(*) AS n FROM chunks").n;
    }
    documentCount() {
        return this._scalar("SELECT COUNT(*) AS n FROM documents").n;
    }
    averageChunkLength() {
        const row = this._db.query("SELECT AVG(LENGTH(body)) AS n FROM chunks").get();
        return row.n ?? 0;
    }
    close() {
        this._db.close();
    }
    _scalar(sql) {
        return this._db.query(sql).get();
    }
    _removeWhere(predicate) {
        const rows = this._db.query("SELECT id, doc_key FROM documents").all();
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
    _prepareOne(document) {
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
    _writePrepared(document) {
        const existing = this._db
            .query("SELECT id FROM documents WHERE doc_key = ?")
            .get(document.docKey);
        let documentId;
        if (existing === null) {
            this._db.run("INSERT INTO documents(doc_key, title, hash, meta) VALUES(?,?,?,?)", [
                document.docKey,
                document.title,
                document.hash,
                document.meta,
            ]);
            documentId = this._lastInsertId();
        }
        else {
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
    _writeProgress(progress) {
        this._db.run(`INSERT INTO index_progress(book_key, signature, total_units, done_units, status, updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(book_key) DO UPDATE SET signature = excluded.signature, total_units = excluded.total_units, done_units = excluded.done_units, status = excluded.status, updated_at = excluded.updated_at`, [
            progress.bookKey,
            progress.signature,
            progress.totalUnits,
            progress.doneUnits,
            progress.status,
            progress.updatedAt,
        ]);
    }
    _transaction(fn) {
        return this._db.transaction(fn)();
    }
    _deleteChunksOf(documentId) {
        const rows = this._db.query("SELECT id FROM chunks WHERE document_id = ?").all(documentId);
        for (const row of rows) {
            this._db.run("DELETE FROM chunk_fts WHERE rowid = ?", [row.id]);
        }
        this._db.run("DELETE FROM chunks WHERE document_id = ?", [documentId]);
    }
    _insertChunk(documentId, document, chunk) {
        this._db.run("INSERT INTO chunks(document_id, heading, body, ord, position) VALUES(?,?,?,?,?)", [documentId, chunk.heading, chunk.body, chunk.ord, chunk.position]);
        this._db.run("INSERT INTO chunk_fts(rowid, title, heading, body) VALUES(?,?,?,?)", [
            this._lastInsertId(),
            document.titleIndex,
            chunk.headingIndex,
            chunk.bodyIndex,
        ]);
    }
    _indexText(text) {
        return this._tokenizer.tokenize(text).join(" ");
    }
    _lastInsertId() {
        return this._db.query("SELECT last_insert_rowid() AS id").get().id;
    }
}
