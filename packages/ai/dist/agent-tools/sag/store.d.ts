import { type IndexProgressRow } from "./store-query.js";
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
export type FtsStoreOptions = {
    readonly path?: string;
    readonly language?: string;
};
export declare class FtsStore {
    private readonly _tokenizer;
    private readonly _db;
    constructor(options?: FtsStoreOptions);
    get tokenizer(): Tokenizer;
    prepareBatch(documents: readonly DocumentInput[]): PreparedDocument[];
    writeBatch(prepared: readonly PreparedDocument[], progress: IndexProgress): void;
    saveProgress(progress: IndexProgress): void;
    progressOf(bookKey: string): IndexProgress | null;
    clearProgress(bookKey: string): void;
    removeStale(docKeys: Iterable<string>): number;
    removeDocuments(docKeys: Iterable<string>): number;
    documentHash(docKey: string): string | null;
    chunkIdsOf(docKeys: Iterable<string>): Set<string>;
    documentIdsOf(docKeys: Iterable<string>): Set<string>;
    search(terms: readonly string[], options?: SearchOptions): Candidate[];
    documentFrequency(terms: readonly string[]): Map<string, number>;
    chunkCount(): number;
    documentCount(): number;
    averageChunkLength(): number;
    close(): void;
    private _scalar;
    private _removeWhere;
    private _prepareOne;
    private _writePrepared;
    private _writeProgress;
    private _transaction;
    private _deleteChunksOf;
    private _insertChunk;
    private _indexText;
    private _lastInsertId;
}
//# sourceMappingURL=store.d.ts.map