import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, spyOn, test } from "bun:test";

import {
  CRITERION,
  type Candidate,
  FALSE_CRITERION,
  FtsStore,
  type Judge,
  SCORE_NOTE,
  TRUE_CRITERION,
} from "@needle/ai/node";
import type { LlmClient } from "../../../core/llm/client.ts";
import type { Sag2Dataset } from "./data.ts";
import { datasetFromObjects } from "./data.ts";
import {
  buildIndex,
  estimateJudgeTokens,
  mapPool,
  meteredJudge,
  REWRITE_EVIDENCE_TEXT_CHARS,
  REWRITE_MAX_QUERY_CHARS,
  REWRITE_MAX_TOKENS,
  REWRITE_SYSTEM_PROMPT,
  rewriteQueryFromLlm,
  rewriteUserMessageOf,
  runSag2Question,
  runShallow2Question,
  runShallow2RewriteQuestion,
  SAG2_PROTOCOL,
  sampleQuestionsOf,
  SHALLOW2_PROTOCOL,
  uniqueDocsOf,
  weightedTokenCount,
} from "./runner.ts";

function candidate(id: string, documentId: string, content: string, score = 0): Candidate {
  return {
    id,
    documentId,
    parentUnitId: documentId,
    title: documentId,
    heading: "",
    content,
    bm25: 0,
    score,
    order: 0,
    hash: "",
  };
}

function candidateWith(
  overrides: Partial<Candidate> & { readonly id: string; readonly documentId: string },
): Candidate {
  return {
    parentUnitId: overrides.documentId,
    title: overrides.documentId,
    heading: "",
    content: "",
    bm25: 0,
    score: 0,
    order: 0,
    hash: "",
    ...overrides,
  };
}

/** 12 篇单片段内存库：每篇都含 "needle"，d0 额外含 "gold"。 */
function sag2Store(count = 12): FtsStore {
  const store = new FtsStore({ path: ":memory:", language: "en" });
  const write = (docKey: string, body: string) =>
    store.writeBatch(store.prepareBatch([{ docKey, title: docKey, chunks: [{ body }] }]), {
      bookKey: "t",
      signature: "s",
      totalUnits: 1,
      doneUnits: 1,
      status: "done",
      updatedAt: "x",
    });
  for (let index = 0; index < count; index += 1) {
    write(`d${String(index)}`, `needle ${index === 0 ? "gold" : "other"} shared${String(index)}`);
  }

  return store;
}

function docMap(count = 12): Map<string, string> {
  return new Map(
    Array.from({ length: count }, (_, index) => [`d${String(index)}`, `D${String(index)}\nbody`]),
  );
}

interface JudgeSpy {
  readonly judge: Judge["judge"];
  readonly judged: () => number;
  readonly deadlineAts: () => (number | undefined)[];
}

/** 记每次评判的候选数与 deadlineAt，可按 content 打分、可选固定 attempts。 */
function scoredJudge(attempts?: number): JudgeSpy {
  let judged = 0;
  const deadlineAts: (number | undefined)[] = [];
  const judge = {
    async judge(
      _query: string,
      candidates: readonly Candidate[],
      _evidence: readonly Candidate[],
      options?: { readonly deadlineAt?: number },
    ) {
      judged += candidates.length;
      deadlineAts.push(options?.deadlineAt);
      return {
        candidates: candidates.map((item, index) => ({
          ...item,
          score: item.content.includes("gold") ? 0.9 : (index + 1) / 100,
        })),
        skipped: [],
        ...(attempts === undefined ? {} : { attempts }),
      };
    },
  };
  return {
    judge: judge.judge.bind(judge),
    judged: () => judged,
    deadlineAts: () => deadlineAts,
  };
}

function oneDocDataset(text: string): Sag2Dataset {
  return datasetFromObjects(
    "hotpotqa",
    [
      {
        _id: "q",
        question: "q",
        supporting_facts: [["T", 0]],
        context: [["T", ["text"]]],
      },
    ],
    [{ title: "T", text }],
  );
}

function fakeJudge(): Judge & { calls: number } {
  const judge = {
    calls: 0,
    async judge(_query: string, candidates: readonly Candidate[], _evidence: readonly Candidate[]) {
      judge.calls += 1;
      return {
        candidates: candidates.map((item, index) => ({
          ...item,
          score: item.content.includes("gold") ? 0.9 : (index + 1) / 100,
        })),
        skipped: [],
      };
    },
  };

  return judge;
}

describe("SAG2 runner", () => {
  test("weightedTokenCount：ASCII 记 1/4，非 ASCII 记 1，向上取整", () => {
    expect(weightedTokenCount("abcd")).toBe(1);
    expect(weightedTokenCount("中文")).toBe(2);
    expect(weightedTokenCount("a中")).toBe(2);
  });

  test("estimateJudgeTokens 随候选数与正文长度增长", () => {
    const small = estimateJudgeTokens("jev-1.14", "q", [candidate("1", "d", "x")], []);
    const large = estimateJudgeTokens(
      "jev-1.14",
      "q",
      [candidate("1", "d", "x"), candidate("2", "d", "y".repeat(1000))],
      [],
    );

    expect(small.input).toBeGreaterThan(0);
    expect(small.output).toBe(16);
    expect(large.input).toBeGreaterThan(small.input);
    expect(large.output).toBe(32);
  });

  test("meteredJudge 累加输入输出与尝试数，失败时也记", async () => {
    const inner: Judge = {
      async judge(_query, candidates) {
        return { candidates: [...candidates], skipped: [], attempts: 2 };
      },
    };
    const meter = meteredJudge(inner);
    await meter.judge.judge("q", [candidate("1", "d", "hello")], []);

    expect(meter.stats.calls).toBe(2);
    expect(meter.stats.candidates).toBe(1);
    expect(meter.stats.inputTokens).toBeGreaterThan(0);
    expect(meter.stats.outputTokens).toBe(16);

    const failing: Judge = {
      judge() {
        return Promise.reject(Object.assign(new Error("boom"), { attempts: 3 }));
      },
    };
    const failed = meteredJudge(failing);
    await expect(failed.judge.judge("q", [candidate("1", "d", "x")], [])).rejects.toThrow("boom");
    expect(failed.stats.calls).toBe(3);
  });

  test("uniqueDocsOf 按 docKey 去重并映射全文档", () => {
    const map = new Map([
      ["d1", "D1\none"],
      ["d2", "D2\ntwo"],
    ]);
    const docs = uniqueDocsOf(
      [candidate("1", "d1", "a"), candidate("2", "d1", "b"), candidate("3", "d2", "c")],
      map,
    );

    expect(docs).toStrictEqual(["D1\none", "D2\ntwo"]);
  });

  test("runSag2Question 与 shallow-2 都返回 top10 去重文档与估算 token", async () => {
    const store = sag2Store();
    const docByKey = docMap();
    const sag = await runSag2Question(
      store,
      fakeJudge(),
      "needle",
      "q1",
      docByKey,
      { ...SAG2_PROTOCOL, maxHops: 1, candidateK: 12, seedK: 3, topK: 12 },
      { deadlineMs: 60_000 },
    );
    expect(sag.arm).toBe("sag2");
    expect(sag.sagSearchCalls).toBe(1);
    expect(sag.retrievedDocs.length).toBe(10);
    expect(new Set(sag.retrievedDocs).size).toBe(sag.retrievedDocs.length);
    expect(sag.inputTokens).toBeGreaterThan(0);
    expect(sag.rewriteFallback).toBe(false);
    expect(sag.rewriteUsageEstimated).toBe(false);
    expect(sag.rewrittenQuery).toBe("");

    const shallowJudge = fakeJudge();
    const shallow = await runShallow2Question(
      store,
      shallowJudge,
      "needle",
      "q2",
      docByKey,
      { ...SHALLOW2_PROTOCOL, candidateK: 6, seedK: 3, topK: 6 },
      { deadlineMs: 60_000 },
    );
    expect(shallow.arm).toBe("shallow-2");
    expect(shallow.sagSearchCalls).toBe(2);
    expect(shallowJudge.calls).toBe(2);
    expect(shallow.retrievedDocs.length).toBeGreaterThan(0);
    expect(new Set(shallow.retrievedDocs).size).toBe(shallow.retrievedDocs.length);
    expect(shallow.rewriteFallback).toBe(false);
    expect(shallow.rewriteUsageEstimated).toBe(false);
    expect(shallow.rewrittenQuery).toBe("");
  });

  test("buildIndex 建库、同签名复用、chunkChars 改变后重建", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sag2-index-"));
    try {
      const dataset = datasetFromObjects(
        "hotpotqa",
        [
          {
            _id: "q",
            question: "q",
            supporting_facts: [["T", 0]],
            context: [["T", ["text"]]],
          },
        ],
        [{ title: "T", text: "some text" }],
      );
      const path = join(dir, "idx.sqlite");
      const first = await buildIndex(dataset, path, { chunkChars: 400 });
      expect(first.documentCount()).toBe(1);
      first.close();

      const second = await buildIndex(dataset, path, { chunkChars: 400 });
      expect(second.documentCount()).toBe(1);
      expect(second.chunkCount()).toBe(1);
      second.close();

      const third = await buildIndex(dataset, path, { chunkChars: 500 });
      expect(third.documentCount()).toBe(1);
      third.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("docKey 变了签名就变：同正文不同键不得复用旧索引", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sag2-index-key-"));
    try {
      const doc = { title: "T", text: "some text", fullDoc: "T\nsome text" };
      const questions = [{ id: "q", question: "q", goldDocs: ["T"] }];
      const path = join(dir, "idx.sqlite");
      const first = await buildIndex(
        { name: "hotpotqa", docs: [{ ...doc, docKey: "hotpotqa-0" }], questions },
        path,
        { chunkChars: 400 },
      );
      first.close();

      const logs: string[] = [];
      const second = await buildIndex(
        { name: "hotpotqa", docs: [{ ...doc, docKey: "hotpotqa-renamed" }], questions },
        path,
        { chunkChars: 400, log: (line) => logs.push(line) },
      );
      expect(second.documentCount()).toBe(1);
      second.close();
      expect(logs.join("\n")).not.toContain("复用已有索引");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  describe("sampleQuestionsOf", () => {
    const pool = Array.from({ length: 20 }, (_, index) => ({
      id: `q${String(index).padStart(2, "0")}`,
    }));

    test("同 seed 结果一致，是池的无重复子集", () => {
      const a = sampleQuestionsOf(pool, 5, 1);
      expect(a).toStrictEqual(sampleQuestionsOf(pool, 5, 1));
      expect(a.length).toBe(5);
      expect(new Set(a.map((item) => item.id)).size).toBe(5);
      for (const item of a) {
        expect(pool.some((p) => p.id === item.id)).toBe(true);
      }
    });

    test("抽出的子集保持原相对顺序", () => {
      const ids = sampleQuestionsOf(pool, 5, 1).map((item) => item.id);
      expect(ids).toStrictEqual([...ids].sort());
    });

    test("n 为 0 或 ≥ 池大小时返回全量；不同 seed 选样不同", () => {
      expect(sampleQuestionsOf(pool, 0, 1)).toStrictEqual(pool);
      expect(sampleQuestionsOf(pool, 20, 1)).toStrictEqual(pool);
      expect(sampleQuestionsOf(pool, 21, 1)).toStrictEqual(pool);
      const seed1 = sampleQuestionsOf(pool, 5, 1)
        .map((item) => item.id)
        .join(",");
      const seed2 = sampleQuestionsOf(pool, 5, 2)
        .map((item) => item.id)
        .join(",");
      expect(seed1).not.toBe(seed2);
    });
  });

  test("weightedTokenCount：DEL(0x7f) 仍算 ASCII 记 1/4", () => {
    expect(weightedTokenCount("a\u007f")).toBe(1);
  });

  test("estimateJudgeTokens 请求体逐字段精确（heading/previous_jev_score/评分说明按条件出现）", () => {
    const ev1 = candidateWith({
      id: "e1",
      documentId: "d1",
      title: "T1",
      heading: "H1",
      content: "C1",
      previousScore: 0.5,
    });
    const ev2 = candidateWith({ id: "e2", documentId: "d2", title: "T2", content: "C2" });
    const qa = candidateWith({
      id: "c1",
      documentId: "d1",
      title: "TA",
      heading: "HA",
      content: "CA",
    });
    const qb = candidateWith({ id: "c2", documentId: "d2", title: "TB", content: "CB" });

    const stateText = JSON.stringify({
      original_question: "q",
      previously_retrieved_evidence: [
        { title: "T1", passage: "C1", heading: "H1", previous_jev_score: 0.5 },
        { title: "T2", passage: "C2" },
      ],
      evidence_score_note: SCORE_NOTE,
    });
    const criteria = { true: TRUE_CRITERION, false: FALSE_CRITERION };
    const bodyText = JSON.stringify({
      model: "jev-1.14",
      state: stateText,
      questions: {
        candidate_c1: {
          type: "noul",
          instructions: {
            question: CRITERION,
            candidate_title: "TA",
            candidate_passage: "CA",
            candidate_heading: "HA",
          },
          criteria,
        },
        candidate_c2: {
          type: "noul",
          instructions: { question: CRITERION, candidate_title: "TB", candidate_passage: "CB" },
          criteria,
        },
      },
    });

    const result = estimateJudgeTokens("jev-1.14", "q", [qa, qb], [ev1, ev2]);
    expect(result.state).toBe(weightedTokenCount(stateText));
    expect(result.input).toBe(weightedTokenCount(bodyText));
    expect(result.output).toBe(32);

    // 证据里没有 previousScore 时不带评分说明（some 全空 → false）。
    const noPrev = estimateJudgeTokens("jev-1.14", "q", [], [ev2]);
    const stateNoPrev = JSON.stringify({
      original_question: "q",
      previously_retrieved_evidence: [{ title: "T2", passage: "C2" }],
    });
    expect(noPrev.state).toBe(weightedTokenCount(stateNoPrev));

    // heading 为空串的候选不写 candidate_heading 键：键塞了空串也会进请求体，估算必须逐字节精确。
    const qbSolo = estimateJudgeTokens("jev-1.14", "q", [qb], []);
    const qbBody = JSON.stringify({
      model: "jev-1.14",
      state: JSON.stringify({
        original_question: "q",
        previously_retrieved_evidence: [],
      }),
      questions: {
        candidate_c2: {
          type: "noul",
          instructions: { question: CRITERION, candidate_title: "TB", candidate_passage: "CB" },
          criteria,
        },
      },
    });
    expect(qbSolo.input).toBe(weightedTokenCount(qbBody));
  });

  test("meteredJudge 成功路径按 attempts 精确累计；默认模型与显式 jev-1.14 一致", async () => {
    const cands = [candidate("1", "d", "hello")];
    const estimate = estimateJudgeTokens("jev-1.14", "q", cands, []);
    const inner: Judge = {
      async judge(_query, candidates) {
        return { candidates: [...candidates], skipped: [], attempts: 2 };
      },
    };
    const meter = meteredJudge(inner);
    await meter.judge.judge("q", cands, []);

    expect(meter.stats.inputTokens).toBe(estimate.input + estimate.state);
    expect(meter.stats.outputTokens).toBe(estimate.output);
    expect(meter.stats.calls).toBe(2);
    expect(meter.stats.candidates).toBe(1);

    const explicit = meteredJudge(inner, "jev-1.14");
    await explicit.judge.judge("q", cands, []);
    expect(explicit.stats.inputTokens).toBe(meter.stats.inputTokens);
  });

  test("meteredJudge 失败路径：按 error.attempts 计数，非法值回退 1，null 错误也能兜住", async () => {
    const cands = [candidate("1", "d", "hello")];
    const estimate = estimateJudgeTokens("jev-1.14", "q", cands, []);
    const rejectingJudge = (payload: unknown): Judge => {
      return {
        judge() {
          return Promise.reject(payload);
        },
      };
    };

    const m3 = meteredJudge(rejectingJudge(Object.assign(new Error("boom"), { attempts: 3 })));
    await expect(m3.judge.judge("q", cands, [])).rejects.toThrow("boom");
    expect(m3.stats.inputTokens).toBe(estimate.input + 2 * estimate.state);
    expect(m3.stats.outputTokens).toBe(estimate.output);
    expect(m3.stats.calls).toBe(3);
    expect(m3.stats.candidates).toBe(1);

    const badAttempts = Object.assign(new Error("boom"), { attempts: "x" });
    const mb = meteredJudge(rejectingJudge(badAttempts));
    await expect(mb.judge.judge("q", cands, [])).rejects.toThrow("boom");
    expect(mb.stats.calls).toBe(1);
    expect(mb.stats.inputTokens).toBe(estimate.input);

    // NaN 是有限性守卫的唯一判别输入：typeof 是 number 但 isFinite 为假，必须回退 1。
    const nanAttempts = Object.assign(new Error("boom"), { attempts: NaN });
    const mnan = meteredJudge(rejectingJudge(nanAttempts));
    await expect(mnan.judge.judge("q", cands, [])).rejects.toThrow("boom");
    expect(mnan.stats.calls).toBe(1);
    expect(mnan.stats.inputTokens).toBe(estimate.input);

    const mn = meteredJudge(rejectingJudge(null));
    let caught: unknown;
    try {
      await mn.judge.judge("q", cands, []);
    } catch (error) {
      caught = error;
    }

    expect(mn.stats.calls).toBe(1);
    expect(caught).toBeNull();
  });

  test("uniqueDocsOf：docByKey 缺映射的候选直接跳过", () => {
    const docs = uniqueDocsOf(
      [candidate("1", "d1", "a"), candidate("2", "dX", "b")],
      new Map([["d1", "D1\none"]]),
    );
    expect(docs).toStrictEqual(["D1\none"]);
  });

  test("runSag2Question：deadline 透传给评判、负 deadline 截断、trace 统计逐项精确", async () => {
    const store = sag2Store();
    const docByKey = docMap();
    const protocol = { ...SAG2_PROTOCOL, maxHops: 1, candidateK: 12, seedK: 3, topK: 12 };

    const t0 = Date.now();
    const judge = scoredJudge(2);
    const sag = await runSag2Question(store, judge, "needle", "q1", docByKey, protocol, {
      deadlineMs: 50_000,
    });
    expect(judge.deadlineAts()[0]).toBeGreaterThan(t0);
    expect(sag.truncated).toBe(false);
    expect(sag.judgeCalls).toBe(1);
    expect(sag.hopCount).toBe(1);
    expect(sag.judgeAttempts).toBe(2);
    expect(sag.retrievedDocs[0]).toBe("D0\nbody");

    const judgeDefault = scoredJudge();
    await runSag2Question(store, judgeDefault, "needle", "q2", docByKey, protocol);
    expect(Number.isFinite(judgeDefault.deadlineAts()[0] ?? NaN)).toBe(true);
    expect(judgeDefault.deadlineAts()[0]).toBeGreaterThan(Date.now());

    const judgePast = scoredJudge();
    const expired = await runSag2Question(
      store,
      judgePast,
      "needle",
      "q3",
      docByKey,
      {
        ...protocol,
        maxHops: 2,
      },
      { deadlineMs: -2000 },
    );
    expect(expired.truncated).toBe(true);
  });

  test("runSag2Question elapsedMs 用 performance.now 差值", async () => {
    const store = sag2Store();
    let nowCalls = 0;
    const spy = spyOn(performance, "now").mockImplementation(() => {
      nowCalls += 1;
      return nowCalls === 1 ? 100 : 150;
    });
    try {
      const sag = await runSag2Question(store, scoredJudge(), "needle", "q1", docMap(), {
        ...SAG2_PROTOCOL,
        maxHops: 1,
        candidateK: 12,
        seedK: 3,
        topK: 12,
      });
      expect(sag.elapsedMs).toBe(50);
    } finally {
      spy.mockRestore();
    }
  });

  test("runShallow2Question：第二次排除首轮片段、合并取全 12 篇、统计跨两次搜索", async () => {
    const store = sag2Store();
    const docByKey = docMap();
    const protocol = { ...SHALLOW2_PROTOCOL, candidateK: 6, seedK: 3, topK: 6 };

    const t0 = Date.now();
    const judge = scoredJudge(2);
    const shallow = await runShallow2Question(store, judge, "needle", "q1", docByKey, protocol, {
      deadlineMs: 50_000,
    });
    expect(shallow.sagSearchCalls).toBe(2);
    expect(shallow.hopCount).toBe(2);
    expect(shallow.judgeCalls).toBe(2);
    expect(shallow.judgeAttempts).toBe(4);
    expect(judge.judged()).toBe(12);
    // 两次搜索各 6 个不同片段、合并去重后恰为 12 篇，取 top-10；排除失效时会退到 6 篇。
    expect(shallow.retrievedDocs.length).toBe(10);
    expect(judge.deadlineAts()[0]).toBeGreaterThan(t0);
    expect(judge.deadlineAts()[1]).toBeGreaterThan(t0);
    expect(shallow.truncated).toBe(false);

    const judgeDefault = scoredJudge();
    await runShallow2Question(store, judgeDefault, "needle", "q2", docByKey, protocol);
    expect(Number.isFinite(judgeDefault.deadlineAts()[0] ?? NaN)).toBe(true);

    let nowCalls = 0;
    const spy = spyOn(performance, "now").mockImplementation(() => {
      nowCalls += 1;
      return nowCalls === 1 ? 100 : 150;
    });
    try {
      const timed = await runShallow2Question(
        store,
        scoredJudge(),
        "needle",
        "q3",
        docByKey,
        protocol,
      );
      expect(timed.elapsedMs).toBe(50);
    } finally {
      spy.mockRestore();
    }
  });

  test("runShallow2Question 合并按分排序：第二轮高分文档排到前面", async () => {
    const store = sag2Store();
    const docByKey = docMap();
    const secondDocs = new Set<string>();
    let call = 0;
    const judge: Judge = {
      async judge(_query, candidates) {
        call += 1;
        if (call === 2) {
          for (const item of candidates) {
            secondDocs.add(docByKey.get(item.documentId) ?? "");
          }

          return { candidates: candidates.map((item) => ({ ...item, score: 0.9 })), skipped: [] };
        }

        return { candidates: candidates.map((item) => ({ ...item, score: 0.1 })), skipped: [] };
      },
    };
    const shallow = await runShallow2Question(
      store,
      judge,
      "needle",
      "q1",
      docByKey,
      { ...SHALLOW2_PROTOCOL, candidateK: 6, seedK: 3, topK: 6 },
      { deadlineMs: 50_000 },
    );

    expect(secondDocs.size).toBe(6);
    expect(shallow.retrievedDocs.length).toBeGreaterThan(0);
    expect(secondDocs.has(shallow.retrievedDocs[0] ?? "")).toBe(true);
  });

  test("runShallow2Question truncated：单轮检索不查截止（负 deadline 仍 false），首轮失败才 true", async () => {
    const store = sag2Store();
    const protocol = { ...SHALLOW2_PROTOCOL, candidateK: 6, seedK: 3, topK: 6 };

    const ok = await runShallow2Question(store, scoredJudge(), "needle", "q1", docMap(), protocol, {
      deadlineMs: -2000,
    });
    expect(ok.truncated).toBe(false);

    let calls = 0;
    const flaky: Judge = {
      judge() {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error("首轮失败"))
          : Promise.resolve({ candidates: [], skipped: [] });
      },
    };
    const failed = await runShallow2Question(store, flaky, "needle", "q2", docMap(), protocol, {
      deadlineMs: -2000,
    });
    expect(failed.truncated).toBe(true);
  });

  describe("buildIndex 日志与签名", () => {
    test("新建：默认 chunkChars 2200、英文分词、日志恰好两行", async () => {
      const dir = await mkdtemp(join(tmpdir(), "sag2-idx-"));
      try {
        const logs: string[] = [];
        const store = await buildIndex(oneDocDataset("x".repeat(600)), join(dir, "a.sqlite"), {
          log: (line) => logs.push(line),
        });
        expect(store.tokenizer.language).toBe("en");
        expect(store.chunkCount()).toBe(1);
        expect(store.documentCount()).toBe(1);
        expect(logs).toStrictEqual(["hotpotqa: 索引 1/1 篇", "hotpotqa: 索引完成，1 个片段"]);
        store.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("同参数复用：第二次只打复用日志，不重建", async () => {
      const dir = await mkdtemp(join(tmpdir(), "sag2-idx-"));
      try {
        const path = join(dir, "b.sqlite");
        const ds = oneDocDataset("body");
        const s1 = await buildIndex(ds, path, { chunkChars: 400 });
        s1.close();
        const logs: string[] = [];
        const s2 = await buildIndex(ds, path, { chunkChars: 400, log: (line) => logs.push(line) });
        expect(logs).toStrictEqual([`hotpotqa: 复用已有索引 ${path}`]);
        s2.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("progress 状态 building 或签名不同：都重建", async () => {
      const dir = await mkdtemp(join(tmpdir(), "sag2-idx-"));
      try {
        const ds = oneDocDataset("body");
        for (const stale of ["building", "stale-signature"] as const) {
          const path = join(dir, `${stale.slice(0, 7)}.sqlite`);
          const s1 = await buildIndex(ds, path, { chunkChars: 400 });
          s1.close();
          const editor = new FtsStore({ path, language: "en" });
          const progress = editor.progressOf("hotpotqa");
          if (progress === null) {
            throw new Error("progress 缺失");
          }

          editor.saveProgress(
            stale === "building"
              ? { ...progress, status: "building" }
              : { ...progress, signature: "stale" },
          );
          editor.close();
          const logs: string[] = [];
          const s2 = await buildIndex(ds, path, {
            chunkChars: 400,
            log: (line) => logs.push(line),
          });
          expect(logs.some((line) => line.includes("索引完成"))).toBe(true);
          s2.close();
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("正文内容变了：签名不同，必须重建", async () => {
      const dir = await mkdtemp(join(tmpdir(), "sag2-idx-"));
      try {
        const path = join(dir, "e.sqlite");
        const s1 = await buildIndex(oneDocDataset("old body"), path, { chunkChars: 400 });
        s1.close();
        const logs: string[] = [];
        const s2 = await buildIndex(oneDocDataset("new body"), path, {
          chunkChars: 400,
          log: (line) => logs.push(line),
        });
        expect(logs.some((line) => line.includes("索引完成"))).toBe(true);
        s2.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("哈希分隔符不可省：docKey+fullDoc 与 docKey 平移后的组合不得同签名", async () => {
      const dir = await mkdtemp(join(tmpdir(), "sag2-idx-"));
      try {
        // 两组不同的 (docKey, fullDoc) 拼接后、去掉任一 \0 分隔符都会碰撞成同一条流。
        const first: Sag2Dataset = {
          name: "hotpotqa",
          questions: [],
          docs: [{ docKey: "d1", title: "ab", text: "c", fullDoc: "ab\nc" }],
        };
        const second: Sag2Dataset = {
          name: "hotpotqa",
          questions: [],
          docs: [{ docKey: "d1ab", title: "x", text: "c", fullDoc: "\nc" }],
        };
        const path = join(dir, "f.sqlite");
        const s1 = await buildIndex(first, path, { chunkChars: 400 });
        s1.close();
        const logs: string[] = [];
        const s2 = await buildIndex(second, path, {
          chunkChars: 400,
          log: (line) => logs.push(line),
        });
        expect(logs.some((line) => line.includes("索引完成"))).toBe(true);
        s2.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("文档边界歧义：跨文档拼接相同也不得复用旧索引", async () => {
      const dir = await mkdtemp(join(tmpdir(), "sag2-idx-"));
      try {
        const first: Sag2Dataset = {
          name: "hotpotqa",
          questions: [],
          docs: [
            { docKey: "a", title: "fa", text: "b", fullDoc: "fa\nb" },
            { docKey: "c", title: "fd", text: "e", fullDoc: "fd\ne" },
          ],
        };
        const second: Sag2Dataset = {
          name: "hotpotqa",
          questions: [],
          docs: [{ docKey: "a", title: "fa", text: "bc", fullDoc: "fa\nbc\0fd\ne" }],
        };
        const path = join(dir, "g.sqlite");
        const s1 = await buildIndex(first, path, { chunkChars: 400 });
        s1.close();
        const logs: string[] = [];
        const s2 = await buildIndex(second, path, {
          chunkChars: 400,
          log: (line) => logs.push(line),
        });
        expect(logs.some((line) => line.includes("索引完成"))).toBe(true);
        s2.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("chunkChars 变了：签名不同，必须重建", async () => {
      const dir = await mkdtemp(join(tmpdir(), "sag2-idx-"));
      try {
        const path = join(dir, "h.sqlite");
        const ds = oneDocDataset("body");
        const s1 = await buildIndex(ds, path, { chunkChars: 400 });
        s1.close();
        const logs: string[] = [];
        const s2 = await buildIndex(ds, path, { chunkChars: 500, log: (line) => logs.push(line) });
        expect(logs.some((line) => line.includes("索引完成"))).toBe(true);
        s2.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("4200 篇跨 21 批：频控日志只在整 20 批与收尾时打", async () => {
      const dir = await mkdtemp(join(tmpdir(), "sag2-idx-"));
      try {
        const big = datasetFromObjects(
          "hotpotqa",
          [
            {
              _id: "q",
              question: "q",
              supporting_facts: [["T", 0]],
              context: [["T", ["text"]]],
            },
          ],
          Array.from({ length: 4200 }, (_, index) => ({
            title: `T${String(index)}`,
            text: `body ${String(index)}`,
          })),
        );
        const logs: string[] = [];
        const store = await buildIndex(big, join(dir, "big.sqlite"), {
          chunkChars: 2200,
          log: (line) => logs.push(line),
        });
        expect(store.chunkCount()).toBe(4200);
        expect(logs).toStrictEqual([
          "hotpotqa: 索引 4000/4200 篇",
          "hotpotqa: 索引 4200/4200 篇",
          "hotpotqa: 索引完成，4200 个片段",
        ]);
        store.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("sampleQuestionsOf 抽样", () => {
    const pool = Array.from({ length: 20 }, (_, index) => `q${String(index).padStart(2, "0")}`);

    test("mulberry32 序列固定：seed=1/2 各取前 5 题的金样本", () => {
      expect(sampleQuestionsOf(pool, 5, 1)).toStrictEqual(["q03", "q06", "q11", "q13", "q18"]);
      expect(sampleQuestionsOf(pool, 5, 2)).toStrictEqual(["q00", "q02", "q08", "q12", "q13"]);
    });

    test("n 非法（负数 / 非整数）直接抛", () => {
      expect(() => sampleQuestionsOf(pool, -1, 1)).toThrow(/≥0 的整数/u);
      expect(() => sampleQuestionsOf(pool, 1.5, 1)).toThrow(/≥0 的整数/u);
    });
  });

  test("runShallow2RewriteQuestion：改写 query 用于第二轮、独占前轮已判片段、合并取 top10", async () => {
    const store = sag2Store();
    const docByKey = docMap();
    const protocol = { ...SHALLOW2_PROTOCOL, candidateK: 6, seedK: 3, topK: 6 };
    const queries: string[] = [];
    const judgedIds: string[][] = [];
    const judge: Judge = {
      async judge(query, candidates) {
        queries.push(query);
        judgedIds.push(candidates.map((item) => item.id));
        return {
          candidates: candidates.map((item) => ({
            ...item,
            score: item.content.includes("gold") ? 0.9 : 0.2,
          })),
          skipped: [],
        };
      },
    };
    const seenEvidence: Candidate[][] = [];
    const rewritten = await runShallow2RewriteQuestion(
      store,
      judge,
      "needle",
      "q1",
      docByKey,
      protocol,
      {
        deadlineMs: 60_000,
        rewrite: async (_question, evidence) => {
          seenEvidence.push([...evidence]);
          return {
            query: "needle bridge query",
            fallback: false,
            calls: 1,
            inputTokens: 111,
            outputTokens: 22,
            usageEstimated: false,
          };
        },
      },
    );

    expect(rewritten.arm).toBe("shallow-2-rewrite");
    expect(rewritten.sagSearchCalls).toBe(2);
    expect(rewritten.hopCount).toBe(2);
    expect(rewritten.judgeCalls).toBe(2);
    expect(queries).toStrictEqual(["needle", "needle bridge query"]);
    expect(judgedIds[0]?.length).toBe(6);
    expect(judgedIds[1]?.length).toBe(6);
    expect((judgedIds[0] ?? []).some((id) => (judgedIds[1] ?? []).includes(id))).toBe(false);
    expect(seenEvidence[0]?.length).toBe(6);
    expect(rewritten.retrievedDocs.length).toBe(10);
    expect(new Set(rewritten.retrievedDocs).size).toBe(10);
    expect(rewritten.rewrittenQuery).toBe("needle bridge query");
    expect(rewritten.rewriteCalls).toBe(1);
    expect(rewritten.rewriteInputTokens).toBe(111);
    expect(rewritten.rewriteOutputTokens).toBe(22);
    expect(rewritten.rewriteFallback).toBe(false);
    expect(rewritten.rewriteUsageEstimated).toBe(false);
    expect(rewritten.rewriteError).toBeUndefined();
    expect("rewriteError" in rewritten).toBe(false);
    expect(rewritten.truncated).toBe(false);
    expect(rewritten.inputTokens).toBeGreaterThan(0);
  });

  test("runShallow2RewriteQuestion：改写失败回退原问题，仍完成两轮检索并记回退原因", async () => {
    const store = sag2Store();
    const queries: string[] = [];
    const judge: Judge = {
      async judge(query, candidates) {
        queries.push(query);
        return {
          candidates: candidates.map((item) => ({ ...item, score: 0.5 })),
          skipped: [],
        };
      },
    };
    const failed = await runShallow2RewriteQuestion(
      store,
      judge,
      "needle",
      "q2",
      docMap(),
      { ...SHALLOW2_PROTOCOL, candidateK: 6, seedK: 3, topK: 6 },
      {
        deadlineMs: 60_000,
        rewrite: async () => ({
          query: "needle",
          fallback: true,
          calls: 1,
          inputTokens: 50,
          outputTokens: 0,
          usageEstimated: true,
          error: "boom",
        }),
      },
    );

    expect(queries).toStrictEqual(["needle", "needle"]);
    expect(failed.rewriteFallback).toBe(true);
    expect(failed.rewriteError).toBe("boom");
    expect(failed.rewrittenQuery).toBe("needle");
    expect(failed.rewriteCalls).toBe(1);
    expect(failed.rewriteInputTokens).toBe(50);
    expect(failed.rewriteUsageEstimated).toBe(true);
    expect(failed.retrievedDocs.length).toBeGreaterThan(0);

    const noRewriter = await runShallow2RewriteQuestion(
      store,
      judge,
      "needle",
      "q3",
      docMap(),
      { ...SHALLOW2_PROTOCOL, candidateK: 6, seedK: 3, topK: 6 },
      { deadlineMs: 60_000 },
    );
    expect(queries).toStrictEqual(["needle", "needle", "needle", "needle"]);
    expect(noRewriter.rewriteFallback).toBe(true);
    expect(noRewriter.rewriteCalls).toBe(0);
    expect(noRewriter.rewriteUsageEstimated).toBe(false);
    expect(noRewriter.rewrittenQuery).toBe("needle");
  });

  test("runShallow2RewriteQuestion：两轮 deadline 前向、attempts 求和、证据限 10 条", async () => {
    const store = sag2Store(24);
    const judge = scoredJudge(2);
    let evidenceCount = -1;
    const t0 = Date.now();
    const rewritten = await runShallow2RewriteQuestion(
      store,
      judge,
      "needle",
      "q1",
      docMap(24),
      { ...SHALLOW2_PROTOCOL, candidateK: 12, seedK: 12, topK: 12 },
      {
        rewrite: async (_question, evidence) => {
          evidenceCount = evidence.length;
          return {
            query: "needle",
            fallback: false,
            calls: 1,
            inputTokens: 1,
            outputTokens: 1,
            usageEstimated: false,
          };
        },
      },
    );

    expect(evidenceCount).toBe(10);
    expect(rewritten.judgeAttempts).toBe(4);
    const deadlines = judge.deadlineAts();
    expect(deadlines).toHaveLength(2);
    for (const deadlineAt of deadlines) {
      expect(Number.isFinite(deadlineAt)).toBe(true);
      expect(deadlineAt ?? 0).toBeGreaterThan(t0);
    }
  });

  test("runShallow2RewriteQuestion elapsedMs 用 performance.now 差值", async () => {
    const store = sag2Store();
    let nowCalls = 0;
    const spy = spyOn(performance, "now").mockImplementation(() => {
      nowCalls += 1;
      return nowCalls === 1 ? 100 : 150;
    });
    try {
      const timed = await runShallow2RewriteQuestion(store, fakeJudge(), "needle", "q1", docMap(), {
        ...SHALLOW2_PROTOCOL,
        candidateK: 6,
        seedK: 3,
        topK: 6,
      });
      expect(timed.elapsedMs).toBe(50);
    } finally {
      spy.mockRestore();
    }
  });

  test("runShallow2RewriteQuestion truncated：次轮失败也判截断", async () => {
    const store = sag2Store();
    let calls = 0;
    const secondFails: Judge = {
      judge() {
        calls += 1;
        return calls === 1
          ? Promise.resolve({ candidates: [], skipped: [] })
          : Promise.reject(new Error("次轮失败"));
      },
    };
    const rewritten = await runShallow2RewriteQuestion(
      store,
      secondFails,
      "needle",
      "q1",
      docMap(),
      { ...SHALLOW2_PROTOCOL, candidateK: 6, seedK: 3, topK: 6 },
      { deadlineMs: -2000 },
    );
    expect(rewritten.truncated).toBe(true);
  });

  test("rewriteUserMessageOf：带 score/title/heading 与截断 512 字正文，最多 10 条证据", () => {
    const evidence = Array.from({ length: 12 }, (_, index) =>
      candidateWith({
        id: `e${String(index)}`,
        documentId: `d${String(index)}`,
        score: 0.1234,
        title: `T${String(index)}`,
        heading: `H${String(index)}`,
        content: "x".repeat(600),
      }),
    );
    const message = rewriteUserMessageOf("原始问题", evidence);
    expect(message).toContain("原始问题：\n原始问题");
    expect(message).toContain("[1] score=0.123 title=T0 heading=H0\ntext: ");
    expect(message).toContain("[10] score=0.123 title=T9 heading=H9");
    expect(message).not.toContain("title=T10");
    expect(message).toContain("x".repeat(REWRITE_EVIDENCE_TEXT_CHARS));
    expect(message).not.toContain("x".repeat(REWRITE_EVIDENCE_TEXT_CHARS + 1));

    const empty = rewriteUserMessageOf("q", []);
    expect(empty).toContain("第一轮没有召回证据");

    const exact = rewriteUserMessageOf("q", [
      candidateWith({ id: "a", documentId: "d1", title: "A", content: "aaa" }),
      candidateWith({ id: "b", documentId: "d2", title: "B", content: "bbb" }),
    ]);
    expect(exact.split("第一轮证据（按 judge 分数从高到低）：\n")[1]).toBe(
      "[1] score=0.000 title=A heading=\ntext: aaa\n\n[2] score=0.000 title=B heading=\ntext: bbb",
    );
  });

  test("rewriteQueryFromLlm：成功解析 JSON 与 usage；空/超长/非法/异常均回退", async () => {
    const evidence = [
      candidateWith({
        id: "e1",
        documentId: "d1",
        score: 0.8,
        title: "T",
        heading: "H",
        content: "bridge",
      }),
    ];
    const llmOf = (result: unknown, opts: { throw?: Error } = {}): LlmClient => ({
      model: "deepseek-flash",
      async complete() {
        if (opts.throw !== undefined) {
          throw opts.throw;
        }

        return result as Awaited<ReturnType<LlmClient["complete"]>>;
      },
    });
    const usage = { prompt_tokens: 120, completion_tokens: 18, reasoning_tokens: 0 };
    const ok = await rewriteQueryFromLlm(
      llmOf({ json: { query: "  Bridge   entity " }, usage, model: "deepseek-flash" }),
      "原始问题",
      evidence,
    );
    expect(ok).toStrictEqual({
      query: "Bridge entity",
      fallback: false,
      calls: 1,
      inputTokens: 120,
      outputTokens: 18,
      usageEstimated: false,
    });

    const quoted = await rewriteQueryFromLlm(
      llmOf({ json: { query: '"桥接实体"' }, usage, model: "deepseek-flash" }),
      "原问题",
      evidence,
    );
    expect(quoted.query).toBe("桥接实体");
    expect(quoted.fallback).toBe(false);

    for (const bad of [
      { query: "" },
      { query: "   " },
      { query: 42 },
      {},
      [],
      null,
      "text",
      { query: "x".repeat(REWRITE_MAX_QUERY_CHARS + 1) },
    ]) {
      const outcome = await rewriteQueryFromLlm(
        llmOf({ json: bad, usage, model: "deepseek-flash" }),
        "原始问题",
        evidence,
      );
      expect(outcome.query).toBe("原始问题");
      expect(outcome.fallback).toBe(true);
      expect(outcome.calls).toBe(1);
      expect(outcome.inputTokens).toBe(120);
      expect(outcome.outputTokens).toBe(18);
      expect(outcome.error).toBe("改写输出为空或非法");
    }

    const boundary = await rewriteQueryFromLlm(
      llmOf({
        json: { query: "x".repeat(REWRITE_MAX_QUERY_CHARS) },
        usage,
        model: "deepseek-flash",
      }),
      "原始问题",
      evidence,
    );
    expect(boundary.fallback).toBe(false);
    expect(boundary.query.length).toBe(REWRITE_MAX_QUERY_CHARS);

    const zeroUsage = await rewriteQueryFromLlm(
      llmOf({
        json: { query: "rewritten" },
        usage: { prompt_tokens: 0, completion_tokens: 0, reasoning_tokens: 0 },
        model: "deepseek-flash",
      }),
      "原始问题",
      evidence,
    );
    expect(zeroUsage.fallback).toBe(false);
    expect(zeroUsage.usageEstimated).toBe(true);
    expect(zeroUsage.inputTokens).toBeGreaterThan(0);
    expect(zeroUsage.outputTokens).toBeGreaterThan(0);

    const thrown = await rewriteQueryFromLlm(
      llmOf(null, { throw: new Error("网络错误") }),
      "原始问题",
      evidence,
    );
    expect(thrown.query).toBe("原始问题");
    expect(thrown.fallback).toBe(true);
    expect(thrown.calls).toBe(1);
    expect(thrown.outputTokens).toBe(0);
    expect(thrown.usageEstimated).toBe(true);
    expect(thrown.inputTokens).toBeGreaterThan(0);
    expect(thrown.error).toBe("网络错误");

    const estimatedJson = { query: "rewritten" };
    const estimatedTrue = await rewriteQueryFromLlm(
      llmOf({
        json: estimatedJson,
        usage: { estimated: true, prompt_tokens: 100, completion_tokens: 20, reasoning_tokens: 0 },
        model: "deepseek-flash",
      }),
      "原始问题",
      evidence,
    );
    expect(estimatedTrue.usageEstimated).toBe(true);
    expect(estimatedTrue.inputTokens).toBe(
      weightedTokenCount(`${REWRITE_SYSTEM_PROMPT}\n${rewriteUserMessageOf("原始问题", evidence)}`),
    );
    expect(estimatedTrue.outputTokens).toBe(weightedTokenCount(JSON.stringify(estimatedJson)));

    const promptZero = await rewriteQueryFromLlm(
      llmOf({
        json: estimatedJson,
        usage: { prompt_tokens: 0, completion_tokens: 20, reasoning_tokens: 0 },
        model: "deepseek-flash",
      }),
      "原始问题",
      evidence,
    );
    expect(promptZero.usageEstimated).toBe(false);
    expect(promptZero.inputTokens).toBe(0);
    expect(promptZero.outputTokens).toBe(20);

    const completionZero = await rewriteQueryFromLlm(
      llmOf({
        json: estimatedJson,
        usage: { prompt_tokens: 100, completion_tokens: 0, reasoning_tokens: 0 },
        model: "deepseek-flash",
      }),
      "原始问题",
      evidence,
    );
    expect(completionZero.usageEstimated).toBe(false);
    expect(completionZero.inputTokens).toBe(100);
    expect(completionZero.outputTokens).toBe(0);
  });

  test("rewriteQueryFromLlm：请求体透传，引号归一保边界并拒绝函数形状", async () => {
    const evidence = [candidateWith({ id: "e1", documentId: "d1", content: "bridge" })];
    const usage = { prompt_tokens: 120, completion_tokens: 18, reasoning_tokens: 0 };
    const requests: unknown[] = [];
    const llmReturning = (json: unknown): LlmClient => ({
      model: "deepseek-flash",
      async complete(request) {
        requests.push(request);
        return { json, usage, model: "deepseek-flash" };
      },
    });
    const run = (json: unknown) => rewriteQueryFromLlm(llmReturning(json), "原始问题", evidence);

    const plain = await run({ query: "rewritten" });
    expect(plain.fallback).toBe(false);
    expect(requests).toStrictEqual([
      {
        messages: [
          { role: "system", content: REWRITE_SYSTEM_PROMPT },
          { role: "user", content: rewriteUserMessageOf("原始问题", evidence) },
        ],
        maxTokens: REWRITE_MAX_TOKENS,
      },
    ]);

    const barePair = await run({ query: '""' });
    expect(barePair.fallback).toBe(false);
    expect(barePair.query).toBe('""');

    const chinesePair = await run({ query: "“ 桥接实体 ”" });
    expect(chinesePair.fallback).toBe(false);
    expect(chinesePair.query).toBe("桥接实体");

    const unpaired = await run({ query: '"桥接实体' });
    expect(unpaired.fallback).toBe(false);
    expect(unpaired.query).toBe('"桥接实体');

    const fnJson = Object.assign(() => undefined, { query: "x" });
    const fnOutcome = await run(fnJson);
    expect(fnOutcome.fallback).toBe(true);
    expect(fnOutcome.query).toBe("原始问题");
    expect(fnOutcome.error).toBe("改写输出为空或非法");
  });

  test("mapPool 保持在入参顺序，shouldStop 后不再领新任务", async () => {
    let stopped = false;
    const results = await mapPool(
      [1, 2, 3, 4, 5],
      2,
      async (item) => {
        if (item === 2) {
          stopped = true;
        }

        return item * 2;
      },
      () => stopped,
    );

    expect(results.length).toBe(5);
    expect(results[0]).toBe(2);
    expect(results[1]).toBe(4);
    expect(results.filter((item) => item !== undefined).length).toBeLessThanOrEqual(4);
  });

  test("mapPool：并发下限校验、concurrency=1 可用、worker 恰好每项一次", async () => {
    expect(() => mapPool([1], -1, async (item) => item)).toThrow(/≥1 的整数/u);
    expect(() => mapPool([1], 1.5, async (item) => item)).toThrow(/≥1 的整数/u);

    const single = await mapPool([1, 2], 1, async (item) => item * 2);
    expect(single).toStrictEqual([2, 4]);

    let calls = 0;
    const counted = await mapPool([1, 2, 3], 3, async (item) => {
      calls += 1;
      return item * 2;
    });
    expect(counted).toStrictEqual([2, 4, 6]);
    expect(calls).toBe(3);
  });
});
