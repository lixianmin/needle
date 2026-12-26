import { describe, expect, test } from "bun:test";

import { CRITERION, EvidenceJudge, SCORE_NOTE } from "../src/agent-tools/sag/judge.js";
import { SiliconflowClient, type SystemOneQuestion } from "../src/providers/index.js";
import type { Candidate } from "../src/agent-tools/sag/types.js";

type RequestBody = { state: string; questions: Record<string, SystemOneQuestion> };

function candidate(id: string, content: string): Candidate {
  return {
    id,
    documentId: "doc",
    parentUnitId: "doc",
    title: "Title",
    heading: "Heading",
    content,
    bm25: -1,
    score: 0,
    order: 0,
    hash: "hash",
  };
}

function clientFor(
  scores: Record<string, number>,
  calls: RequestBody[],
  options: { contextTokens?: number } = {},
): SiliconflowClient {
  const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as RequestBody;
    calls.push(body);
    const answers: Record<string, unknown> = {};
    for (const key of Object.keys(body.questions)) {
      answers[key] = { type: "noul", noul: scores[key] ?? 0 };
    }

    return new Response(JSON.stringify({ answers }), { status: 200 });
  }) as unknown as typeof fetch;

  return new SiliconflowClient({
    apiKey: "key",
    endpoints: ["https://example.test/systemone"],
    contextTokens: options.contextTokens,
    fetchImpl: fakeFetch,
  });
}

describe("EvidenceJudge", () => {
  test("第一轮：候选进 instructions，state 只有原问题、没有分数说明", async () => {
    const calls: RequestBody[] = [];
    const judge = new EvidenceJudge(clientFor({ candidate_1: 0.9, candidate_2: 0.2 }, calls));

    const result = await judge.judge(
      "original question",
      [candidate("1", "first passage"), candidate("2", "second passage")],
      [],
    );

    expect(result.candidates.map((item) => item.score)).toStrictEqual([0.9, 0.2]);
    expect(result.skipped).toStrictEqual([]);
    // 一次请求就成：trace 的 attempts 靠它数次数
    expect(result.attempts).toBe(1);
    expect(Object.keys(calls[0]?.questions ?? {})).toStrictEqual(["candidate_1", "candidate_2"]);
    expect(calls[0]?.questions.candidate_1?.instructions?.candidate_passage).toBe("first passage");
    expect(calls[0]?.questions.candidate_1?.instructions?.candidate_heading).toBe("Heading");
    expect(calls[0]?.questions.candidate_1?.instructions?.question).toBe(CRITERION);
    const state = JSON.parse(calls[0]?.state ?? "{}") as Record<string, unknown>;
    expect(state.original_question).toBe("original question");
    expect(state.previously_retrieved_evidence).toStrictEqual([]);
    expect(state.evidence_score_note).toBeUndefined();
  });

  test("第二轮：evidence 每条带 previous_jev_score，state 带 evidence_score_note", async () => {
    const calls: RequestBody[] = [];
    const judge = new EvidenceJudge(clientFor({ candidate_1: 0.8 }, calls));
    const evidence = [
      { ...candidate("e1", "earlier one"), previousScore: 0.4 },
      { ...candidate("e2", "earlier two"), previousScore: 0.3 },
    ];

    await judge.judge("original question", [candidate("1", "fresh passage")], evidence);

    const state = JSON.parse(calls[0]?.state ?? "{}") as Record<string, unknown>;
    expect(state.evidence_score_note).toBe(SCORE_NOTE);
    expect(state.previously_retrieved_evidence).toStrictEqual([
      { title: "Title", passage: "earlier one", heading: "Heading", previous_jev_score: 0.4 },
      { title: "Title", passage: "earlier two", heading: "Heading", previous_jev_score: 0.3 },
    ]);
  });

  test("空候选不请求", async () => {
    const calls: RequestBody[] = [];
    const judge = new EvidenceJudge(clientFor({}, calls));

    expect(await judge.judge("q", [], [])).toStrictEqual({ candidates: [], skipped: [] });
    expect(calls).toHaveLength(0);
  });

  test("超单条预算的候选报进 skipped，不静默少一条", async () => {
    const calls: RequestBody[] = [];
    const judge = new EvidenceJudge(
      clientFor({ candidate_1: 0.9 }, calls, { contextTokens: 2000 }),
    );

    const result = await judge.judge(
      "q",
      [candidate("1", "short passage"), candidate("2", "x".repeat(20_000))],
      [],
    );

    expect(result.candidates.map((item) => item.id)).toStrictEqual(["1"]);
    expect(result.skipped).toStrictEqual(["2"]);
    expect(Object.keys(calls[0]?.questions ?? {})).toStrictEqual(["candidate_1"]);
  });
});
