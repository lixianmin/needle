import { describe, expect, test } from "bun:test";

import { SearchUnavailableError } from "../src/agent-tools/sag/errors.js";
import { EvidenceJudge, type Judge, type JudgeResult } from "../src/agent-tools/sag/judge.js";
import { SiliconflowClient } from "../src/providers/index.js";
import { retrieve, retrieveShallow2 } from "../src/agent-tools/sag/retrieve.js";
import { FtsStore, type IndexProgress } from "../src/agent-tools/sag/store.js";
import { SearchTrace } from "../src/agent-tools/sag/search-trace.js";
import { pageOf, retrievalTraceOf } from "../src/agent-tools/sag/trace.js";
import type { Candidate, DocumentInput } from "../src/agent-tools/sag/types.js";
import type { RewriteLlm, RewriteLlmRequest } from "../src/agent-tools/sag/rewrite.js";
import { logo, type LogRecord } from "@needle/logo";

const PROGRESS: IndexProgress = {
  bookKey: "book-1",
  signature: "sig-1",
  totalUnits: 1,
  doneUnits: 1,
  status: "done",
  updatedAt: "2026-12-07T20:00:00.000+08:00",
};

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
    ): Promise<JudgeResult> {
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

describe("retrieve", () => {
  test("多条 query：各自召回、合并后每轮只判一次", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, {
      docKey: "a",
      title: "A",
      chunks: [{ body: "needle alpha" }],
    });
    write(store, {
      docKey: "b",
      title: "B",
      chunks: [{ body: "budget beta" }],
    });
    const calls: { query: string; count: number }[] = [];
    const judge: Judge = {
      judge(query, candidates) {
        calls.push({ query, count: candidates.length });

        return Promise.resolve({
          candidates: candidates.map((item) => ({ ...item, score: 0.9 })),
          skipped: [],
        });
      },
    };

    const result = await retrieve({
      store,
      judge,
      queries: ["needle", "budget"],
      rounds: 1,
      candidateK: 10,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.query).toBe("needle\nbudget");
    expect(result.hits).toHaveLength(2);
    expect(result.trace.queries).toStrictEqual(["needle", "budget"]);
    expect(result.trace.rounds.map((round) => round.round)).toStrictEqual([1]);
    expect(result.trace.rounds[0]?.candidates.length).toBe(2);
    expect(result.truncated).toBe(false);
  });

  test("rounds 缺省跑两轮，to 1 只跑首轮", async () => {
    const twoStore = new FtsStore({ path: ":memory:", language: "en" });
    seed(twoStore);
    const deep = fakeJudge();
    const two = await retrieve({
      store: twoStore,
      judge: deep,
      queries: ["needle"],
      candidateK: 10,
    });

    expect(two.trace.rounds.map((round) => round.round)).toStrictEqual([1, 2]);
    expect(deep.calls).toBe(2);
    expect(deep.evidence[0]).toStrictEqual([]);
    expect(two.trace.rounds[1]?.seeds.length).toBeGreaterThan(0);

    const oneStore = new FtsStore({ path: ":memory:", language: "en" });
    seed(oneStore);
    const shallow = fakeJudge();
    const one = await retrieve({
      store: oneStore,
      judge: shallow,
      queries: ["needle"],
      rounds: 1,
      candidateK: 10,
    });

    expect(one.trace.rounds.map((round) => round.round)).toStrictEqual([1]);
    expect(shallow.calls).toBe(1);
  });

  test("allowedIds 与 excludeIds 过滤命中；queryTerms 为空时回退索引口径", async () => {
    const store = new FtsStore({ path: ":memory:", language: "zh" });
    write(store, { docKey: "tax", title: "税", chunks: [{ body: "税的分类" }] });
    write(store, { docKey: "tool", title: "工具", chunks: [{ body: "工具的分类" }] });
    const taxIds = store.chunkIdsOf(["tax"]);
    const judge = fakeJudge();

    const only = await retrieve({
      store,
      judge,
      queries: ["税"],
      rounds: 1,
      allowedIds: taxIds,
      candidateK: 10,
    });

    expect(only.trace.rounds[0]?.queryTokens).toStrictEqual(["税"]);
    expect(only.hits.map((hit) => hit.documentId)).toStrictEqual(["tax"]);

    const excluded = await retrieve({
      store,
      judge,
      queries: ["税"],
      rounds: 1,
      excludeIds: taxIds,
      candidateK: 10,
    });

    expect(excluded.hits.map((hit) => hit.documentId)).not.toContain("tax");
  });

  test("parentTextOf 回填正文并按父 unit 去重，topK 在去重后截断", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, {
      docKey: "d1",
      title: "D1",
      chunks: [{ body: "needle alpha" }, { body: "needle beta" }],
    });
    const judge: Judge = {
      judge(_query, candidates) {
        return Promise.resolve({
          candidates: candidates.map((item, index) => ({
            ...item,
            score: index === 0 ? 0.9 : 0.8,
          })),
          skipped: [],
        });
      },
    };

    const result = await retrieve({
      store,
      judge,
      queries: ["needle"],
      rounds: 1,
      candidateK: 10,
      topK: 1,
      parentTextOf: (hit) => `parent:${hit.documentId}`,
    });

    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]?.documentId).toBe("d1");
    expect(result.hits[0]?.content).toBe("parent:d1");
  });

  test("deadlineAt 到点：只跑第一轮并标截断，失败轮带 reason 与 attempts", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const judge = fakeJudge();

    const result = await retrieve({
      store,
      judge,
      queries: ["needle"],
      candidateK: 10,
      deadlineAt: Date.now() - 1,
    });

    expect(judge.calls).toBe(1);
    expect(result.truncated).toBe(true);
    expect(result.trace.truncated).toBe(true);
    expect(result.trace.rounds[1]?.reason).toBe("deadline");
    expect(result.trace.rounds[1]?.attempts).toBe(0);
    expect(result.hits.length).toBeGreaterThan(0);
  });

  test("内部三段计时：注入时钟量出 judge 耗时与次数", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    let now = 0;
    const judge: Judge = {
      judge(_query, candidates) {
        now += 25;

        return Promise.resolve({
          candidates: candidates.map((item) => ({ ...item, score: 0.9 })),
          skipped: [],
        });
      },
    };

    const result = await retrieve({
      store,
      judge,
      queries: ["needle"],
      rounds: 1,
      candidateK: 10,
      now: () => now,
    });

    expect(result.timing).toStrictEqual({
      beforeJudgeMs: 0,
      judgeMs: 25,
      afterJudgeMs: 0,
      judgeCalls: 1,
    });
  });

  test("评判抛错：折成 SearchUnavailableError 并保留 cause", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const judge: Judge = {
      judge(): Promise<JudgeResult> {
        return Promise.reject(new Error("systemone 请求失败"));
      },
    };

    await expect(
      retrieve({ store, judge, queries: ["needle"], rounds: 1, candidateK: 10 }),
    ).rejects.toBeInstanceOf(SearchUnavailableError);
    await retrieve({ store, judge, queries: ["needle"], rounds: 1, candidateK: 10 }).catch(
      (cause: unknown) => {
        expect((cause as SearchUnavailableError).message).toBe("检索不可用，请稍后重试");
        expect(((cause as SearchUnavailableError).cause as Error).message).toBe(
          "systemone 请求失败",
        );
      },
    );
  });

  test("真实 EvidenceJudge + 假 fetch：检索可用，证据门槛与 trace 对上", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, {
      docKey: "a",
      title: "A",
      chunks: [{ body: "needle alpha" }],
    });
    let calls = 0;
    const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> };
      const answers: Record<string, unknown> = {};
      for (const key of Object.keys(body.questions)) {
        answers[key] = { type: "noul", noul: 0.9 };
      }

      return new Response(JSON.stringify({ answers }), { status: 200 });
    }) as unknown as typeof fetch;
    const judge = new EvidenceJudge(
      new SiliconflowClient({
        apiKey: "key",
        endpoints: ["https://example.test/systemone"],
        fetchImpl: fakeFetch,
      }),
    );

    const result = await retrieve({
      store,
      judge,
      queries: ["needle"],
      rounds: 1,
      candidateK: 10,
      scorer: "local",
      clientKind: "opencode",
      evidenceThreshold: 0.8,
    });

    expect(calls).toBe(1);
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]?.score).toBe(0.9);
    expect(result.trace.scorer).toBe("local");
    expect(result.trace.rounds[0]?.evidenceUnitIds).toStrictEqual(["a"]);
    expect(result.trace.rounds[0]?.attempts).toBe(1);
  });
});

function recordingJudge(
  scoreOf: (query: string, candidate: Candidate, callIndex: number) => number,
): {
  readonly judge: Judge;
  readonly calls: {
    readonly query: string;
    readonly ids: readonly string[];
    readonly documents: readonly string[];
    readonly contents: readonly string[];
  }[];
} {
  const calls: {
    query: string;
    ids: readonly string[];
    documents: readonly string[];
    contents: readonly string[];
  }[] = [];
  const judge: Judge = {
    judge(query, candidates): Promise<JudgeResult> {
      const callIndex = calls.length;
      calls.push({
        query,
        ids: candidates.map((item) => item.id),
        documents: candidates.map((item) => item.documentId),
        contents: candidates.map((item) => item.content),
      });

      return Promise.resolve({
        candidates: candidates.map((item) => ({
          ...item,
          score: scoreOf(query, item, callIndex),
        })),
        skipped: [],
      });
    },
  };
  return { judge, calls };
}

function fakeRewriteLlm(query: string, requests: RewriteLlmRequest[] = []): RewriteLlm {
  return {
    model: "fake",
    complete(request) {
      requests.push(request);

      return Promise.resolve({
        json: { query },
        usage: { prompt_tokens: 10, completion_tokens: 5, reasoning_tokens: 0 },
        model: "fake",
      });
    },
  };
}

async function captureLogs<T>(
  action: () => Promise<T>,
): Promise<{ readonly result: T; readonly records: LogRecord[] }> {
  const records: LogRecord[] = [];
  const sink = (batch: readonly LogRecord[]): void => {
    records.push(...batch);
  };

  logo.flush();
  logo.addSink(sink);
  try {
    const result = await action();
    logo.flush();
    return { result, records };
  } finally {
    logo.removeSink(sink);
  }
}

describe("retrieveShallow2", () => {
  test("首轮→改写→二轮：改写 query、排除首轮片段、合并按分排序、trace 与计时", async () => {
    const store = new FtsStore({ path: ":memory:", language: "zh" });
    write(store, {
      docKey: "u1",
      title: "甲",
      chunks: [{ body: "桥接词 甲单元 上下文窗口证据一" }],
    });
    write(store, {
      docKey: "u2",
      title: "乙",
      chunks: [{ body: "桥接词 乙单元 上下文窗口证据二" }],
    });
    const recorder = recordingJudge((_query, _candidate, callIndex) =>
      callIndex === 0 ? 0.4 : 0.9,
    );
    const requests: RewriteLlmRequest[] = [];
    const result = await retrieveShallow2({
      store,
      judge: recorder.judge,
      candidateK: 1,
      queries: ["桥接词"],
      question: "桥接词是什么",
      llm: fakeRewriteLlm("桥接词 下一跳", requests),
      topK: 8,
    });

    expect(recorder.calls.map((call) => call.query)).toStrictEqual(["桥接词", "桥接词 下一跳"]);
    const firstId = recorder.calls[0]?.ids[0];
    const secondId = recorder.calls[1]?.ids[0];
    expect(secondId).not.toBe(firstId);
    const secondDoc = recorder.calls[1]?.documents[0] as string;
    const firstDoc = recorder.calls[0]?.documents[0] as string;
    expect(result.hits.map((hit) => hit.documentId)).toStrictEqual([secondDoc, firstDoc]);
    expect(result.trace.rounds.map((round) => round.round)).toStrictEqual([1, 2]);
    expect(result.trace.queries).toStrictEqual(["桥接词", "桥接词 下一跳"]);
    expect(result.timing.judgeCalls).toBe(2);
    expect(String(requests[0]?.messages[1]?.content)).toContain("桥接词是什么");
  });

  test("allowedIds 不放宽：另一作用域的片段进不了二轮候选", async () => {
    const store = new FtsStore({ path: ":memory:", language: "zh" });
    write(store, {
      docKey: "in",
      title: "甲",
      chunks: [{ body: "桥接词 甲单元" }],
    });
    write(store, {
      docKey: "in2",
      title: "甲二",
      chunks: [{ body: "桥接词 甲二单元" }],
    });
    write(store, {
      docKey: "out",
      title: "乙",
      chunks: [{ body: "桥接词 丙单元" }],
    });
    const recorder = recordingJudge(() => 0.9);

    const result = await retrieveShallow2({
      store,
      judge: recorder.judge,
      candidateK: 1,
      queries: ["桥接词"],
      question: "桥接词是什么",
      llm: fakeRewriteLlm("桥接词 下一跳"),
      allowedIds: store.chunkIdsOf(["in", "in2"]),
    });

    expect(recorder.calls).toHaveLength(2);
    expect(recorder.calls[1]?.documents).not.toContain("out");
    expect(result.hits.every((hit) => hit.documentId !== "out")).toBe(true);
  });

  test("合并去重：同一 unit 的两片只留一条，topK 限制最终段数", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, {
      docKey: "d",
      title: "D",
      chunks: [{ body: "alpha one" }, { body: "alpha two" }],
    });
    const recorder = recordingJudge(() => 0.9);

    const result = await retrieveShallow2({
      store,
      judge: recorder.judge,
      candidateK: 5,
      queries: ["alpha"],
      question: "alpha?",
      llm: fakeRewriteLlm("alpha"),
      topK: 8,
    });

    expect(result.hits.map((hit) => hit.documentId)).toStrictEqual(["d"]);
  });

  test("缺 key：回退原 query 继续第二轮并 warn", async () => {
    const store = new FtsStore({ path: ":memory:", language: "zh" });
    write(store, { docKey: "u1", title: "甲", chunks: [{ body: "降级词 甲段" }] });
    write(store, { docKey: "u2", title: "乙", chunks: [{ body: "降级词 乙段" }] });
    const recorder = recordingJudge(() => 0.9);

    const { result, records } = await captureLogs(() =>
      retrieveShallow2({
        store,
        judge: recorder.judge,
        candidateK: 1,
        queries: ["降级词"],
        question: "降级词问题",
        llm: null,
      }),
    );

    expect(recorder.calls.map((call) => call.query)).toStrictEqual(["降级词", "降级词"]);
    expect(result.trace.rounds).toHaveLength(2);
    expect(records.find((record) => record.msg === "shallow2 改写回退")).toMatchObject({
      level: "warn",
      fallback: true,
      calls: 0,
      error: "没有配置改写 LLM",
    });
    expect(records.find((record) => record.msg === "shallow2 两轮检索")).toMatchObject({
      firstHits: 1,
      rewriteFallback: true,
    });
  });

  test("改写抛错：回退原 query 继续第二轮", async () => {
    const store = new FtsStore({ path: ":memory:", language: "zh" });
    write(store, { docKey: "u1", title: "甲", chunks: [{ body: "容错词 甲段" }] });
    write(store, { docKey: "u2", title: "乙", chunks: [{ body: "容错词 乙段" }] });
    const recorder = recordingJudge(() => 0.9);
    const llm: RewriteLlm = {
      complete: () => Promise.reject(new Error("network down")),
    };

    const result = await retrieveShallow2({
      store,
      judge: recorder.judge,
      candidateK: 1,
      queries: ["容错词"],
      question: "容错词问题",
      llm,
    });

    expect(recorder.calls.map((call) => call.query)).toStrictEqual(["容错词", "容错词"]);
    expect(result.hits.length).toBeGreaterThan(0);
  });

  test("总时限已到：跳过改写并 warn，第二轮仍用原 query", async () => {
    const store = new FtsStore({ path: ":memory:", language: "zh" });
    write(store, { docKey: "u1", title: "甲", chunks: [{ body: "时限词 甲段" }] });
    write(store, { docKey: "u2", title: "乙", chunks: [{ body: "时限词 乙段" }] });
    const recorder = recordingJudge(() => 0.9);
    let calls = 0;
    const llm: RewriteLlm = {
      complete: () => {
        calls += 1;

        return Promise.resolve({
          json: { query: "不该用到" },
          usage: { prompt_tokens: 1, completion_tokens: 1, reasoning_tokens: 0 },
          model: "fake",
        });
      },
    };
    const { result, records } = await captureLogs(() =>
      retrieveShallow2({
        store,
        judge: recorder.judge,
        candidateK: 1,
        queries: ["时限词"],
        question: "时限词问题",
        llm,
        deadlineAt: Date.now() - 1,
      }),
    );

    expect(calls).toBe(0);
    expect(recorder.calls.map((call) => call.query)).toStrictEqual(["时限词", "时限词"]);
    expect(result.hits.length).toBeGreaterThan(0);
    expect(records.find((record) => record.msg === "shallow2 改写回退")).toMatchObject({
      level: "warn",
      fallback: true,
      error: "改写超时：已到检索总时限",
    });
  });

  test("首轮无命中：不调改写并记跳过日志", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    write(store, { docKey: "u1", title: "A", chunks: [{ body: "alpha" }] });
    let calls = 0;
    const llm: RewriteLlm = {
      complete: () => {
        calls += 1;

        return Promise.resolve({
          json: { query: "unused" },
          usage: { prompt_tokens: 1, completion_tokens: 1, reasoning_tokens: 0 },
          model: "fake",
        });
      },
    };

    const { result, records } = await captureLogs(() =>
      retrieveShallow2({
        store,
        judge: fakeJudge(),
        candidateK: 10,
        queries: ["zzz不存在zzz"],
        question: "不存在的问题",
        llm,
      }),
    );

    expect(calls).toBe(0);
    expect(result.hits).toStrictEqual([]);
    expect(records.find((record) => record.msg === "shallow2 改写跳过")).toBeDefined();
  });

  test("评判失败：折成 SearchUnavailableError", async () => {
    const store = new FtsStore({ path: ":memory:", language: "en" });
    seed(store);
    const judge: Judge = {
      judge(): Promise<JudgeResult> {
        return Promise.reject(new Error("平台不可用"));
      },
    };

    await expect(
      retrieveShallow2({
        store,
        judge,
        candidateK: 10,
        queries: ["needle"],
        question: "needle?",
        llm: fakeRewriteLlm("needle"),
      }),
    ).rejects.toBeInstanceOf(SearchUnavailableError);
  });
});

describe("trace helpers", () => {
  test("pageOf 与 retrievalTraceOf 可直接导出使用", () => {
    expect(pageOf("12")).toBe(12);
    expect(pageOf(undefined)).toBe(0);

    const trace = new SearchTrace(["q"], ["q"]);
    trace.record(0, [candidate("1", 0.8, 0)], [], [], [], [candidate("1", 0.8, 0)]);

    expect(retrievalTraceOf(trace, "systemone", 0.5, false).rounds[0]?.round).toBe(1);
  });
});
