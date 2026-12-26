import type { Candidate } from "./types.js";

export const MAX_QUERY_TERMS = 80;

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

export type DocumentRow = { id: number; doc_key: string };

export type ProgressDbRow = {
  book_key: string;
  signature: string;
  total_units: number;
  done_units: number;
  status: string;
  updated_at: string;
};

export type CountRow = { n: number };
export type VocabRow = { term: string; doc: number };

export type IndexProgressRow = {
  readonly bookKey: string;
  readonly signature: string;
  readonly totalUnits: number;
  readonly doneUnits: number;
  readonly status: "building" | "done" | "failed";
  readonly updatedAt: string;
};

export const quote = (term: string): string => `"${term.replaceAll('"', '""')}"`;

/** 反引号/引号内词的 FTS5 匹配式：各词 OR，最多 MAX_QUERY_TERMS 条。 */
export function matchExpression(terms: readonly string[]): string {
  return [...new Set(terms.filter((term) => term !== ""))]
    .slice(0, MAX_QUERY_TERMS)
    .map(quote)
    .join(" OR ");
}

/** id 集合转成数字数组（只保留整数值）：走 `json_each` 时每个集合只占一个占位符。 */
export function numericIds(ids: ReadonlySet<string> | undefined): number[] {
  if (ids === undefined) {
    return [];
  }

  const numbers: number[] = [];
  for (const id of ids) {
    const number = Number(id);
    if (Number.isInteger(number)) {
      numbers.push(number);
    }
  }

  return numbers;
}

function sourceOf(meta: string): string | undefined {
  try {
    const value: unknown = JSON.parse(meta);
    if (value !== null && typeof value === "object" && "source" in value) {
      const source = (value as Record<string, unknown>).source;
      return typeof source === "string" ? source : undefined;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

/** DB 行 → 对外进度：未知状态按 building（保守）。 */
export function progressOfRow(row: ProgressDbRow): IndexProgressRow {
  return {
    bookKey: row.book_key,
    signature: row.signature,
    totalUnits: row.total_units,
    doneUnits: row.done_units,
    status: row.status === "done" ? "done" : row.status === "failed" ? "failed" : "building",
    updatedAt: row.updated_at,
  };
}

/** 一条命中行 → 候选；parentUnitId 与 documentId 同值（一个 unit 一篇文档）。 */
export function candidateOf(row: HitRow, order: number): Candidate {
  return {
    id: String(row.id),
    documentId: row.doc_key,
    parentUnitId: row.doc_key,
    title: row.title,
    heading: row.heading,
    content: row.body,
    source: sourceOf(row.meta),
    position: row.position === "" ? undefined : row.position,
    bm25: row.score,
    score: 0,
    order,
    hash: row.hash,
  };
}
