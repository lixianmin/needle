import { describe, expect, test } from "bun:test";

import { Expander } from "../src/agent-tools/sag/expander.js";
import { FtsStore, type IndexProgress } from "../src/agent-tools/sag/store.js";
import type { Candidate, DocumentInput } from "../src/agent-tools/sag/types.js";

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

function candidate(id: string, content: string, score: number): Candidate {
  return {
    id,
    documentId: "doc",
    parentUnitId: "doc",
    title: "Doc",
    heading: "",
    content,
    bm25: 0,
    score,
    order: 0,
    hash: "",
  };
}

describe("Expander", () => {
  test("公式数值、df=0 与全在 query 的 term 被丢", () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, { docKey: "a", title: "A", chunks: [{ body: "typhoon rescue" }] });
    write(store, { docKey: "b", title: "B", chunks: [{ body: "rescue team" }] });
    write(store, { docKey: "c", title: "C", chunks: [{ body: "unrelated" }] });
    const expander = new Expander(store);

    const terms = expander.expand("typhoon", [candidate("1", "typhoon rescue ghost", 2)], 10);

    expect(terms.map((term) => term.term)).not.toContain("typhoon");
    expect(terms.map((term) => term.term)).not.toContain("ghost");
    const rescue = terms.find((term) => term.term === "rescue");
    expect(rescue?.kind).toBe("word");
    expect(rescue?.score).toBeCloseTo(0.931, 3);
  });

  test("实体名短语整段成 name_phrase", () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, { docKey: "a", title: "A", chunks: [{ body: "new york rescue" }] });
    write(store, { docKey: "b", title: "B", chunks: [{ body: "rescue team" }] });
    const expander = new Expander(store);

    const terms = expander.expand("typhoon", [candidate("1", "New York rescue", 1)], 10);

    expect(terms.find((term) => term.term === "new york")?.kind).toBe("name_phrase");
    expect(terms.find((term) => term.term === "rescue")?.kind).toBe("word");
  });

  test("种子句走查询口径：第八章 不产 第八 / 八章", () => {
    const store = new FtsStore({ path: ":memory:", language: "zh" });
    write(store, { docKey: "a", title: "A", chunks: [{ body: "第八章的工具分类" }] });
    const expander = new Expander(store);

    const terms = expander.expand("工具分类的方法", [candidate("1", "第八章的工具分类", 1)], 10);
    const words = terms.map((term) => term.term);

    expect(words).toContain("第八章");
    expect(words).not.toContain("第八");
    expect(words).not.toContain("八章");
  });

  test("limit 截断", () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, { docKey: "a", title: "A", chunks: [{ body: "alpha beta gamma" }] });
    const expander = new Expander(store);

    expect(expander.expand("query", [candidate("1", "alpha beta gamma", 1)], 1)).toHaveLength(1);
  });
});
