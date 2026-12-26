import type { Candidate } from "./types.js";
export declare const MAX_QUERY_TERMS = 80;
export type HitRow = {
    id: number;
    document_id: number;
    doc_key: string;
    title: string;
    hash: string;
    meta: string;
    heading: string;
    body: string;
    position: string;
    score: number;
};
export type DocumentRow = {
    id: number;
    doc_key: string;
};
export type ProgressDbRow = {
    book_key: string;
    signature: string;
    total_units: number;
    done_units: number;
    status: string;
    updated_at: string;
};
export type CountRow = {
    n: number;
};
export type VocabRow = {
    term: string;
    doc: number;
};
export type IndexProgressRow = {
    readonly bookKey: string;
    readonly signature: string;
    readonly totalUnits: number;
    readonly doneUnits: number;
    readonly status: "building" | "done" | "failed";
    readonly updatedAt: string;
};
export declare const quote: (term: string) => string;
/** 反引号/引号内词的 FTS5 匹配式：各词 OR，最多 MAX_QUERY_TERMS 条。 */
export declare function matchExpression(terms: readonly string[]): string;
/** id 集合转成数字数组（只保留整数值）：走 `json_each` 时每个集合只占一个占位符。 */
export declare function numericIds(ids: ReadonlySet<string> | undefined): number[];
/** DB 行 → 对外进度：未知状态按 building（保守）。 */
export declare function progressOfRow(row: ProgressDbRow): IndexProgressRow;
/** 一条命中行 → 候选；parentUnitId 与 documentId 同值（一个 unit 一篇文档）。 */
export declare function candidateOf(row: HitRow, order: number): Candidate;
//# sourceMappingURL=store-query.d.ts.map