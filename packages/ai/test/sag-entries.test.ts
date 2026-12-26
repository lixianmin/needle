import { describe, expect, test } from "bun:test";

import {
  OPENCODE_MODEL,
  OpenCodeClient,
  chunkOf,
  createSagSearch,
  createSagSearchTool,
  type Judge,
  type JudgeResult,
  searchSag,
} from "../src/agent-tools/index.js";
import { FtsStore, type IndexProgress } from "../src/agent-tools/sag/store.js";
import type { Candidate } from "../src/agent-tools/sag/types.js";
import { runnerOf } from "./test-doubles.js";

const PROGRESS: IndexProgress = {
  bookKey: "book-1",
  signature: "sig-1",
  totalUnits: 1,
  doneUnits: 1,
  status: "done",
  updatedAt: "2026-12-07T20:00:00.000+08:00",
};

function seededStore(options: { readonly position?: string } = {}): FtsStore {
  const store = new FtsStore({ path: ":memory:", language: "en" });
  const chunks = chunkOf({
    text: "needle alpha haystack",
    headingPath: "Guide",
    ...(options.position === undefined ? {} : { page: 3 }),
  });
  store.writeBatch(
    store.prepareBatch([
      { docKey: "doc-1", title: "Needle Guide", chunks },
      {
        docKey: "doc-2",
        title: "Other",
        chunks: [{ body: "needle beta", ...(options.position === undefined ? {} : { position: "4" }) }],
      },
    ]),
    PROGRESS,
  );
  return store;
}

function fakeJudge(): Judge & { calls: number } {
  const judge = {
    calls: 0,
    judge(
      _query: string,
      candidates: readonly Candidate[],
    ): Promise<JudgeResult> {
      judge.calls += 1;

      return Promise.resolve({
        candidates: candidates.map((candidate) => ({ ...candidate, score: 0.9 })),
        skipped: [],
      });
    },
  };
  return judge;
}

function fakeSystemOneFetch(
  calls: (RequestInfo | URL)[] = [],
  bodies?: { model?: string }[],
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(input);
    const body = JSON.parse(String(init?.body)) as {
      model?: string;
      questions: Record<string, unknown>;
    };
    bodies?.push({ model: body.model });
    const answers: Record<string, unknown> = {};
    for (const key of Object.keys(body.questions)) {
      answers[key] = { type: "noul", noul: 0.9 };
    }

    return new Response(JSON.stringify({ answers }), { status: 200 });
  }) as unknown as typeof fetch;
}

describe("默认检索入口", () => {
  test("createSagSearch 返回 SagSearch，直接用注入 judge 查", async () => {
    const store = seededStore();
    const judge = fakeJudge();
    const search = createSagSearch({
      store,
      judge,
      candidateK: 10,
      topK: 8,
      allowedIds: store.chunkIdsOf(["doc-1", "doc-2"]),
      excludeIds: new Set<string>(),
      scorer: "local",
      evidenceThreshold: 0.6,
      parentTextOf: (hit) => hit.content,
      requestId: "c-sag-1",
      now: () => 10,
    });

    const result = await search(["needle"], 1, Date.now() + 1000);

    expect(judge.calls).toBe(1);
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits[0]?.documentId).toBe("doc-1");
    expect(result.hits[0]?.position).toBeUndefined();
    expect(result.trace).toBeDefined();
    expect(result.truncated).toBe(false);
    expect(result.timing?.judgeCalls).toBe(1);
  });

  test("searchSag 直接查一次并返回命中与 trace", async () => {
    const store = seededStore({ position: "3" });
    const judge = fakeJudge();

    const result = await searchSag({
      store,
      judge,
      queries: ["needle"],
      rounds: 1,
      candidateK: 10,
      clientKind: "siliconflow",
    });

    expect(result.hits.map((hit) => hit.documentId)).toStrictEqual(["doc-1", "doc-2"]);
    expect(result.trace.rounds).toHaveLength(1);
    expect(result.timing.judgeCalls).toBe(1);
  });

  test("createSagSearchTool 只需 apiKey + store：工具真检索并返回命中", async () => {
    const store = seededStore();
    const urls: (RequestInfo | URL)[] = [];
    const outcomes: string[] = [];
    const tool = createSagSearchTool({
      store,
      apiKey: "sk-test",
      endpoints: ["https://example.test/systemone"],
      model: "test-model",
      timeoutMs: 2_000,
      retries: 0,
      retryDelayMs: 0,
      contextTokens: 32_000,
      batchLimit: 32,
      candidateK: 10,
      topK: 8,
      fetchImpl: fakeSystemOneFetch(urls),
      onCall: (outcome) => outcomes.push(outcome.text),
      canSearch: () => true,
    });

    const result = await runnerOf(tool).execute({ queries: ["needle"] });

    expect(urls).toHaveLength(1);
    expect(String(urls[0])).toBe("https://example.test/systemone");
    expect(result.content[0]?.text).toContain("unitId=doc-1");
    expect(result.details).toMatchObject({ ok: true, evidenceIds: expect.any(Array) });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toContain("unitId=");
  });

  test("createSagSearchTool 也支持传入 client（OpenCode）", async () => {
    const store = seededStore();
    const urls: (RequestInfo | URL)[] = [];
    const client = new OpenCodeClient({
      apiKey: "key",
      session: "sid-1",
      endpoints: ["https://example.test"],
      retries: 0,
      fetchImpl: fakeSystemOneFetch(urls),
    });
    const tool = createSagSearchTool({ store, client, candidateK: 10 });

    const result = await runnerOf(tool).execute({ queries: ["needle"] });

    expect(urls).toHaveLength(1);
    expect(String(urls[0])).toContain("/inference/go/systemone/v1/systemone");
    expect(result.content[0]?.text).toContain("unitId=");
  });

  test("apiKey + clientKind opencode 装配 OpenCodeClient；缺 session 报错", async () => {
    const store = seededStore();
    const urls: (RequestInfo | URL)[] = [];
    const bodies: { model?: string }[] = [];
    const result = await searchSag({
      store,
      queries: ["needle"],
      rounds: 1,
      apiKey: "key",
      clientKind: "opencode",
      session: "sid-2",
      endpoints: ["https://example.test"],
      fetchImpl: fakeSystemOneFetch(urls, bodies),
      retries: 0,
    });

    expect(urls).toHaveLength(1);
    expect(bodies[0]?.model).toBe(OPENCODE_MODEL);
    expect(result.hits.length).toBeGreaterThan(0);
    expect(() =>
      createSagSearch({
        store,
        apiKey: "key",
        clientKind: "opencode",
        session: " ",
      }),
    ).toThrow(/x-opencode-session/u);
  });

  test("没有 judge / client / apiKey：直接报配置错误", () => {
    const store = seededStore();

    expect(() => createSagSearch({ store })).toThrow(/需要 judge、client 或 apiKey/u);
    expect(() => createSagSearch({ store, apiKey: "  " })).toThrow(/需要 judge、client 或 apiKey/u);
  });
});
