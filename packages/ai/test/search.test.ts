import { describe, expect, test } from "bun:test";

import { SiliconflowClient } from "../src/providers/index.js";
import { EvidenceJudge, type Judge } from "../src/agent-tools/sag/judge.js";
import { AgenticSearch, interleave, mergeBest, rank } from "../src/agent-tools/sag/search.js";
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

function candidate(id: string, score: number, order: number): Candidate {
  return {
    id,
    documentId: "doc",
    parentUnitId: "doc",
    title: "Title",
    heading: "",
    content: "",
    bm25: 0,
    score,
    order,
    hash: "",
  };
}

function seed(store: FtsStore): void {
  write(store, {
    docKey: "d1",
    title: "Needle",
    chunks: [{ body: "needle alpha" }, { body: "needle haystack" }],
  });
  write(store, { docKey: "d2", title: "Other", chunks: [{ body: "haystack beta" }] });
}

function fakeJudge(): Judge & {
  calls: number;
  evidence: (readonly Candidate[])[];
  queries: string[];
} {
  const judge = {
    calls: 0,
    evidence: [] as (readonly Candidate[])[],
    queries: [] as string[],
    async judge(
      query: string,
      candidates: readonly Candidate[],
      evidence: readonly Candidate[],
    ): Promise<{ candidates: Candidate[]; skipped: string[] }> {
      judge.calls += 1;
      judge.evidence.push([...evidence]);
      judge.queries.push(query);

      return {
        candidates: candidates.map((item) => ({
          ...item,
          score: item.content.includes("alpha")
            ? 0.9
            : item.content.includes("needle")
              ? 0.5
              : 0.95,
        })),
        skipped: [],
      };
    },
  };

  return judge;
}

describe("AgenticSearch", () => {
  test("hop 序列 0..maxHops，第二轮 terms 非空", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const judge = fakeJudge();
    const search = new AgenticSearch({ store, judge });

    const result = await search.search(["needle"]);

    expect(result.trace.hops.map((hop) => hop.hop)).toStrictEqual([0, 1]);
    expect(result.truncated).toBe(false);
    expect(result.trace.judgeCalls).toBe(2);
    expect(result.trace.hops[1]?.terms.length).toBeGreaterThan(0);
    expect(result.trace.durationMs).toBeGreaterThanOrEqual(0);

    // 第一轮 evidence 空；第二轮 evidence = carried + 本轮前 seed_k 条，全是不带上一轮分数的
    // 克隆（sag-wiki `retrieval.rs:357-374`：仅 hop==2 才给 evidence 补分）。
    const secondEvidence = judge.evidence[1] ?? [];
    expect(judge.evidence[0]).toStrictEqual([]);
    expect(secondEvidence.length).toBeGreaterThan(0);
    expect(secondEvidence.every((item) => item.previousScore === undefined)).toBe(true);
    expect(result.trace.hops[1]?.evidence).toStrictEqual(secondEvidence.map((item) => item.id));
  });

  test("trace 带原 query 词、候选快照与每轮耗时", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const search = new AgenticSearch({ store, judge: fakeJudge() });

    const result = await search.search(["needle"]);

    expect(result.trace.queries).toStrictEqual(["needle"]);
    expect(result.trace.queryTerms).toStrictEqual(["needle"]);
    const [firstHop] = result.trace.hops;
    expect(firstHop?.details.length).toBeGreaterThan(0);
    // 快照带评判分：UI 的 trace 要靠它显示「打分」
    expect(firstHop?.details.every((item) => item.score > 0)).toBe(true);
    expect(firstHop?.details.every((item) => Number.isFinite(item.bm25))).toBe(true);
    expect(firstHop?.durationMs).toBeGreaterThanOrEqual(0);
  });

  test("多路检索：各自召回、按 id 合并去重，评判仍每轮只发一次", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    store.writeBatch(
      store.prepareBatch([
        { docKey: "a", title: "A", chunks: [{ body: "needle alpha" }] },
        { docKey: "b", title: "B", chunks: [{ body: "budget beta" }] },
      ]),
      PROGRESS,
    );
    const singleJudge = fakeJudge();
    const single = await new AgenticSearch({
      store,
      judge: singleJudge,
      retrieval: { maxHops: 0 },
    }).search(["needle"]);
    const multiJudge = fakeJudge();
    const multi = await new AgenticSearch({
      store,
      judge: multiJudge,
      retrieval: { maxHops: 0 },
    }).search(["needle", "budget"]);

    // 两路各召一条：只命中某一一路的片段也进了同一份候选池
    const ids = multi.trace.hops[0]?.candidates ?? [];
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(ids.length);
    expect(multi.trace.queries).toStrictEqual(["needle", "budget"]);
    // 词表是两路各自切词后合并去重的结果
    expect(multi.trace.queryTerms).toStrictEqual(["needle", "budget"]);
    // 评判次数只看 hop：两条子问题与一条一样都只发一次，而不是各发一次
    expect(multi.trace.judgeCalls).toBe(single.trace.judgeCalls);
    expect(multiJudge.queries[0]).toBe("needle\nbudget");
  });

  test("多路检索：同一条片段被两个 query 命中只进候选池一次、只判一次", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, { docKey: "both", title: "Both", chunks: [{ body: "needle budget" }] });
    const judge = fakeJudge();
    const search = new AgenticSearch({ store, judge, retrieval: { maxHops: 0 } });

    const result = await search.search(["needle", "budget"]);

    expect(result.trace.hops[0]?.candidates).toHaveLength(1);
    expect(judge.calls).toBe(1);
  });

  test("查询词表为空时回退索引口径：单字 CJK 查询仍能命中", async () => {
    const store = new FtsStore({ path: ":memory:", language: "zh" });
    write(store, { docKey: "tax", title: "税", chunks: [{ body: "税的分类" }] });
    write(store, { docKey: "tool", title: "工具", chunks: [{ body: "工具的分类" }] });
    const search = new AgenticSearch({ store, judge: fakeJudge() });

    // 查询口径把单字 CJK 丢干净了，词表为空 → 回退索引口径，trace 记实际送检索的那份。
    expect(store.tokenizer.tokenizeQuery("税")).toStrictEqual([]);
    const result = await search.search(["税"]);

    expect(result.trace.queryTerms).toStrictEqual(["税"]);
    expect(result.hits.length).toBeGreaterThan(0);
  });

  test("超预算候选：trace 记下跳过的 id，hits 不含它", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, { docKey: "small", title: "Small", chunks: [{ body: "needle alpha" }] });
    write(store, {
      docKey: "huge",
      title: "Huge",
      chunks: [{ body: `needle ${"x".repeat(20_000)}` }],
    });
    const hugeId = store.search(["needle"]).find((hit) => hit.documentId === "huge")?.id ?? "";

    // 假传输：只为真正发出去的键作答；超预算的键客户端根本不会发。
    const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> };
      const answers: Record<string, unknown> = {};
      for (const key of Object.keys(body.questions)) {
        answers[key] = { type: "noul", noul: 0.5 };
      }

      return new Response(JSON.stringify({ answers }), { status: 200 });
    }) as unknown as typeof fetch;
    const judge = new EvidenceJudge(
      new SiliconflowClient({
        apiKey: "key",
        endpoints: ["https://example.test/systemone"],
        contextTokens: 2000,
        fetchImpl: fakeFetch,
      }),
    );
    const search = new AgenticSearch({ store, judge, retrieval: { maxHops: 0 } });

    const result = await search.search(["needle"]);

    expect(hugeId).not.toBe("");
    expect(result.trace.hops[0]?.skipped).toStrictEqual([hugeId]);
    expect(result.trace.skippedCount).toBe(1);
    expect(result.hits.map((hit) => hit.id)).not.toContain(hugeId);
  });

  test("allowedIds 生效，结果按 rank 排序", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const ids = store.search(["needle"]).map((hit) => hit.id);
    const search = new AgenticSearch({
      store,
      judge: fakeJudge(),
      retrieval: { maxHops: 1, candidateK: 10, seedK: 10, topK: 10 },
    });

    const result = await search.search(["needle"], { allowedIds: new Set(ids) });

    expect(result.hits.every((hit) => ids.includes(hit.id))).toBe(true);
    expect(result.hits.map((hit) => hit.documentId)).toStrictEqual(["d1", "d1"]);
    const scores = result.hits.map((hit) => hit.score);
    expect(scores).toStrictEqual([...scores].sort((left, right) => right - left));
  });

  test("maxHops=0 只跑一轮", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const judge = fakeJudge();
    const search = new AgenticSearch({ store, judge, retrieval: { maxHops: 0 } });

    const result = await search.search(["needle"]);

    expect(result.trace.hops.map((hop) => hop.hop)).toStrictEqual([0]);
    expect(judge.calls).toBe(1);
  });

  test("扩展轮只搜扩展词，不额外补原 query 的下一批候选", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, { docKey: "a", title: "A", chunks: [{ body: "needle alpha" }] });
    write(store, { docKey: "b", title: "B", chunks: [{ body: "needle beta" }] });
    write(store, { docKey: "c", title: "C", chunks: [{ body: "needle unrelated" }] });
    write(store, { docKey: "d", title: "D", chunks: [{ body: "alpha gamma" }] });
    const search = new AgenticSearch({
      store,
      judge: fakeJudge(),
      retrieval: { maxHops: 1, candidateK: 2, seedK: 2, topK: 10 },
    });

    const result = await search.search(["needle"]);

    // `c` 只有原 query 能召回（top2 之外）；扩展轮不该因为重跑原 query 把它带进来。
    expect(result.trace.hops[1]?.candidates).not.toContain(
      store.search(["unrelated"]).find((hit) => hit.documentId === "c")?.id,
    );
    expect(result.trace.hops[1]?.candidates).toContain(
      store.search(["alpha"]).find((hit) => hit.documentId === "d")?.id,
    );
  });

  test("maxHops=2：上一轮非 seed 候选仍在最终 hits 里", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    const documents = [
      ["n1", "needle alpha"],
      ["n2", "needle beta"],
      ["n3", "needle n3"],
      ["n4", "needle n4"],
      ["n5", "needle n5"],
      ["n6", "needle gamma"],
      ["n7", "needle n7"],
      ["h1", "alpha one zeta"],
      ["h2", "beta two zeta"],
      ["h3", "zeta three"],
    ] as const;
    for (const [docKey, body] of documents) {
      write(store, { docKey, title: docKey, chunks: [{ body }] });
    }

    const baseScores = new Map([
      ["needle alpha", 0.9],
      ["needle beta", 0.85],
      ["needle n3", 0.8],
      ["needle n4", 0.75],
      ["needle n5", 0.7],
      ["needle gamma", 0.65],
      ["needle n7", 0.6],
    ]);
    const judge = {
      calls: 0,
      async judge(
        _query: string,
        candidates: readonly Candidate[],
        _evidence: readonly Candidate[],
      ): Promise<{ candidates: Candidate[]; skipped: string[] }> {
        judge.calls += 1;
        const call = judge.calls;

        return {
          candidates: candidates.map((item) => ({
            ...item,
            score:
              call === 2 && item.content === "alpha one zeta"
                ? 0.99
                : call === 2 && item.content === "beta two zeta"
                  ? 0.98
                  : call === 3 && item.content === "zeta three"
                    ? 1
                    : call === 3 && item.content === "alpha one zeta"
                      ? 0.5
                      : call === 3 && item.content === "beta two zeta"
                        ? 0.4
                        : (baseScores.get(item.content) ?? 0),
          })),
          skipped: [],
        };
      },
    };
    const search = new AgenticSearch({
      store,
      judge,
      retrieval: { maxHops: 2, seedK: 6, candidateK: 20, topK: 20 },
    });

    const result = await search.search(["needle"]);

    expect(judge.calls).toBe(3);
    // `needle gamma` 第一轮排第 6（进 frontier、不进 protected），
    // 第二轮被新候选挤出 frontier；第三轮仍应通过累计的 carried 回到池子里。
    expect(result.hits.map((hit) => hit.content)).toContain("needle gamma");
  });

  for (const maxHops of [2, 3] as const) {
    test(`maxHops=${maxHops}：hop2 evidence 是 retained 前 10 带分，末轮非 hop2 回 carried+seed_k`, async () => {
      const store = new FtsStore({ path: ":memory:", language: "en" });
      // 30 篇、每轮只召回 8 条：每轮都有新候选，末轮才会真的发生。
      for (let index = 0; index < 30; index += 1) {
        write(store, {
          docKey: `n${index}`,
          title: `n${index}`,
          chunks: [{ body: `needle shared item${index}` }],
        });
      }

      const judge = {
        returns: [] as Candidate[][],
        evidence: [] as (readonly Candidate[])[],
        async judge(
          _query: string,
          candidates: readonly Candidate[],
          evidence: readonly Candidate[],
        ): Promise<{ candidates: Candidate[]; skipped: string[] }> {
          judge.evidence.push([...evidence]);
          const scored = candidates.map((item, position) => ({
            ...item,
            score: (position + 1) / 100,
          }));
          judge.returns.push(scored);

          return { candidates: scored, skipped: [] };
        },
      };
      const search = new AgenticSearch({
        store,
        judge,
        retrieval: { maxHops, seedK: 3, candidateK: 8, topK: 20 },
      });

      await search.search(["needle"]);

      // hop2 的证据换成上一轮 retained 前 10 条，分数是上一轮刚评出来的（sag-wiki `retrieval.rs:376-386`）。
      expect(judge.evidence.length).toBe(maxHops + 1);
      const hop2Evidence = judge.evidence[2] ?? [];
      const previousRetained = rank(judge.returns[1] ?? []).slice(0, 10);
      expect(hop2Evidence.map((item) => item.id)).toStrictEqual(
        previousRetained.map((item) => item.id),
      );
      expect(hop2Evidence.map((item) => item.previousScore)).toStrictEqual(
        previousRetained.map((item) => item.score),
      );
      // hop1 与末轮（若非 hop2）是 carried + 本轮前 seed_k 条，全是不带上一轮分数的克隆
      // （sag-wiki `retrieval.rs:357-374`：只在对 hop==2 分支换 evidence 并补分）。
      const plainHops = maxHops === 2 ? [1] : [1, maxHops];
      for (const hop of plainHops) {
        const evidence = judge.evidence[hop] ?? [];
        expect(evidence.length).toBeGreaterThan(0);
        expect(evidence.every((item) => item.previousScore === undefined)).toBe(true);
      }
    });
  }
});

describe("mergeBest", () => {
  test("按 id 去重留最高分，位置按首次出现", () => {
    const merged = mergeBest(
      [
        [candidate("1", 0.2, 0), candidate("2", 0.9, 1)],
        [candidate("2", 0.4, 0), candidate("3", 0.7, 1)],
      ],
      10,
    );

    expect(merged.map((item) => item.id)).toStrictEqual(["1", "2", "3"]);
    expect(merged.map((item) => item.order)).toStrictEqual([0, 1, 2]);
    // 同一条只留一份：分高的那份
    expect(merged[1]?.score).toBeCloseTo(0.9);
  });

  test("超预算：各路轮流取，不让第一路吃满", () => {
    const merged = mergeBest(
      [
        [candidate("a", 0, 0), candidate("b", 0, 1)],
        [candidate("c", 0, 0), candidate("d", 0, 1)],
      ],
      2,
    );

    expect(merged.map((item) => item.id)).toStrictEqual(["a", "c"]);
  });

  test("单路：原样返回", () => {
    const list = [candidate("1", 0, 0), candidate("2", 0, 1)];

    expect(mergeBest([list], 10).map((item) => item.id)).toStrictEqual(["1", "2"]);
  });
});

describe("rank / interleave", () => {
  test("score 降序 → order 升序 → id 升序", () => {
    const sorted = rank([
      candidate("b", 0.8, 2),
      candidate("a", 0.8, 2),
      candidate("c", 0.8, 1),
      candidate("d", 0.9, 3),
    ]);

    expect(sorted.map((item) => item.id)).toStrictEqual(["d", "c", "a", "b"]);
  });

  test("数字 id 同分同时按数值排序（不是字典序）", () => {
    const sorted = rank([candidate("10", 0.8, 0), candidate("2", 0.8, 0), candidate("a", 0.8, 0)]);

    expect(sorted.map((item) => item.id)).toStrictEqual(["2", "10", "a"]);
  });

  test("交错去重并重写 order", () => {
    const merged = interleave(
      [
        [candidate("1", 0, 0), candidate("2", 0, 1)],
        [candidate("2", 0, 0), candidate("3", 0, 1)],
      ],
      3,
    );

    expect(merged.map((item) => item.id)).toStrictEqual(["1", "2", "3"]);
    expect(merged.map((item) => item.order)).toStrictEqual([0, 1, 2]);
  });
});

describe("AgenticSearch 的总时限", () => {
  /** 第一轮成功、之后抛错；`calls` 记评判次数。 */
  function failingAfterFirst(): Judge & { calls: number } {
    const judge = {
      calls: 0,
      async judge(
        _query: string,
        candidates: readonly Candidate[],
      ): Promise<{ candidates: Candidate[]; skipped: string[] }> {
        judge.calls += 1;
        if (judge.calls > 1) {
          throw new Error("systemone 请求失败：<no response> 请求超过 5000ms 未响应");
        }

        return { candidates: candidates.map((item) => ({ ...item, score: 0.7 })), skipped: [] };
      },
    };

    return judge;
  }

  /** 永远抛同一个错的假 judge。 */
  function throwingJudge(message: string): Judge & { calls: number } {
    const judge = {
      calls: 0,
      judge(): Promise<{ candidates: Candidate[]; skipped: string[] }> {
        judge.calls += 1;

        return Promise.reject(new Error(message));
      },
    };

    return judge;
  }

  test("到点不再开新 hop：只跑第一轮，标成部分结果", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const search = new AgenticSearch({
      store,
      judge: fakeJudge(),
      deadlineAt: Date.now() - 1,
    });

    const result = await search.search(["needle"]);

    // 第 0 轮不拦（不拦就没有任何结果），第二轮起不再开；没开的那一轮也留一条失败记录
    expect(result.trace.hops.map((hop) => hop.hop)).toStrictEqual([0, 1]);
    expect(result.trace.hops[1]?.reason).toBe("deadline");
    // 到点一次没发也是真实次数：写 0，不省这个键
    expect(result.trace.hops[1]?.attempts).toBe(0);
    expect(result.truncated).toBe(true);
    // 第一轮已经拿到的结果照常交出去
    expect(result.hits.length).toBeGreaterThan(0);
  });

  test("没到点的评判失败：原样上抛，不假称「到点」（已有结果也不静默收尾）", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const judge = failingAfterFirst();
    const search = new AgenticSearch({ store, judge, deadlineAt: Date.now() + 60_000 });

    await expect(search.search(["needle"])).rejects.toThrow(/5000ms 未响应/u);
    // 第 0 轮已经拿到结果，但失败不是到点引起的：既不能当部分结果，也不能吞掉
    expect(judge.calls).toBe(2);
  });

  test("4xx：上抛，400 这个真原因带出来", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const judge = throwingJudge(
      'systemone 请求失败：[POST] "https://opencode.ai/x": 400 Bad Request',
    );
    const search = new AgenticSearch({ store, judge, deadlineAt: Date.now() + 60_000 });

    await expect(search.search(["needle"])).rejects.toThrow(/400 Bad Request/u);
    expect(judge.calls).toBe(1);
  });

  test("响应解析失败：上抛，不被折成「到点」", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const search = new AgenticSearch({
      store,
      judge: throwingJudge("systemone 响应缺少 answers"),
      deadlineAt: Date.now() + 60_000,
    });

    await expect(search.search(["needle"])).rejects.toThrow(/缺少 answers/u);
  });

  test("到了点且评判失败：按部分结果收尾（此处一条都没有）", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const search = new AgenticSearch({
      store,
      judge: throwingJudge("systemone 请求失败：超时"),
      deadlineAt: Date.now() - 1,
    });

    const result = await search.search(["needle"]);

    expect(result.truncated).toBe(true);
    expect(result.hits).toStrictEqual([]);
    // 被掐的那一轮也有记录：原因、耗时、次数三样都读得出来
    expect(result.trace.hops.map((hop) => hop.hop)).toStrictEqual([0]);
    expect(result.trace.hops[0]?.reason).toBe("timeout");
    expect(result.trace.hops[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  test("评判失败且一条都没拿到：整轮抛错（调用方判检索不可用）", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const judge: Judge = {
      judge: () => Promise.reject(new Error("systemone 请求失败：超时")),
    };
    const search = new AgenticSearch({ store, judge });

    await expect(search.search(["needle"])).rejects.toThrow(/超时/u);
  });

  test("重试后才成功：本轮记录带 attempts（真实客户端数出来的次数）", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    let calls = 0;
    const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      if (calls <= 3) {
        throw new DOMException("请求超过 5ms 未响应", "TimeoutError");
      }

      const body = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> };
      const answers: Record<string, unknown> = {};
      for (const key of Object.keys(body.questions)) {
        answers[key] = { type: "noul", noul: 0.5 };
      }

      return new Response(JSON.stringify({ answers }), { status: 200 });
    }) as unknown as typeof fetch;
    const judge = new EvidenceJudge(
      new SiliconflowClient({
        apiKey: "key",
        endpoints: ["https://example.test/systemone"],
        retries: 3,
        retryDelayMs: 0,
        fetchImpl: fakeFetch,
      }),
    );
    const search = new AgenticSearch({ store, judge, retrieval: { maxHops: 0 } });

    const result = await search.search(["needle"]);

    // 前 3 次超时、第 4 次成功：trace 里的 attempts 要与实际尝试次数一致
    expect(calls).toBe(4);
    expect(result.trace.hops[0]?.attempts).toBe(4);
    expect(result.truncated).toBe(false);
  });

  test("评判到点被掐：失败轮记录带 reason 与错误里带的 attempts", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const judge: Judge = {
      async judge(): Promise<never> {
        // 模拟「试了 4 次都超时，到 15s 封顶」：枚举超过截止时刻后才抛
        await Bun.sleep(30);
        throw Object.assign(new Error("systemone 请求失败：<no response> 请求超过 5ms 未响应"), {
          attempts: 4,
        });
      },
    };
    const search = new AgenticSearch({
      store,
      judge,
      deadlineAt: Date.now() + 5,
      retrieval: { maxHops: 0 },
    });

    const result = await search.search(["needle"]);

    expect(result.truncated).toBe(true);
    expect(result.trace.hops).toHaveLength(1);
    expect(result.trace.hops[0]?.reason).toBe("timeout");
    expect(result.trace.hops[0]?.attempts).toBe(4);
  });

  test("截止时刻原样交给评判器（单次请求的超时由它夹）", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const seen: (number | undefined)[] = [];
    const judge: Judge = {
      async judge(
        _query: string,
        candidates: readonly Candidate[],
        _evidence: readonly Candidate[],
        options?: { readonly deadlineAt?: number },
      ) {
        seen.push(options?.deadlineAt);

        return { candidates: [...candidates], skipped: [] };
      },
    };
    const deadlineAt = Date.now() + 5_000;

    await new AgenticSearch({ store, judge, deadlineAt }).search(["needle"]);

    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((at) => at === deadlineAt)).toBe(true);
  });

  test("requestId 原样交给评判器；没传时 options 整个省掉（老管道行为不变）", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const seen: ({ readonly requestId?: string } | undefined)[] = [];
    const judge: Judge = {
      async judge(
        _query: string,
        candidates: readonly Candidate[],
        _evidence: readonly Candidate[],
        options?: { readonly requestId?: string },
      ) {
        seen.push(options);

        return { candidates: [...candidates], skipped: [] };
      },
    };

    await new AgenticSearch({ store, judge, requestId: "c-sag-1" }).search(["needle"]);
    await new AgenticSearch({ store, judge }).search(["needle"]);

    expect(seen[0]?.requestId).toBe("c-sag-1");
    expect(seen.at(-1)).toBeUndefined();
  });
});
