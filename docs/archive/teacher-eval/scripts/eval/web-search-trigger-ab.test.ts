import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";

import type { AgentLoopDeps, AgentLoopEvent } from "../../app/chat/agent-loop.ts";
import { type ChatJudge, type ChatJudgeConfig } from "../../app/chat/judge.ts";
import type { LoopSession, OpenSessionRequest } from "../../app/chat/loop-session.ts";
import { getBook } from "../../app/dao/book.ts";
import type { ChatSearchResult } from "../../app/sag/search.ts";
import type { FtsStore } from "@needle/ai/node";
import { isoIn8Timezone } from "../../core/time.ts";
import {
  type AbMainDeps,
  buildFixtureWorld,
  defaultMainDeps,
  type ExperimentResult,
  type FixtureWorld,
  main,
  runExperiment,
  runTurn,
  type RunTurnInput,
  type TurnRunner,
} from "./web-search-trigger-ab.ts";
import {
  DATASET_PATH,
  parseWebSearchTriggerDataset,
  type TriggerQuestion,
  type WebSearchTriggerDataset,
} from "./web-search-trigger-dataset.ts";
import {
  aggregateMetrics,
  evaluateTurn,
  type TurnObservation,
} from "./web-search-trigger-metrics.ts";
import { armPromptOf } from "./web-search-trigger-prompt.ts";
import { reportOfExperiment } from "./web-search-trigger-report.ts";

const PLAN = "shallow-2" as RunTurnInput["plan"];
const DATASET_TEXT = readFileSync(DATASET_PATH, "utf8");
const DATASET = parseWebSearchTriggerDataset(DATASET_TEXT);

function fixtureDataset(
  units: WebSearchTriggerDataset["book"]["units"] = [
    {
      id: "u1",
      chapterId: "ch1",
      page: 1,
      pageOrder: 0,
      kind: "heading",
      text: "alpha heading",
    },
    {
      id: "u2",
      chapterId: "ch2",
      page: 2,
      pageOrder: 0,
      kind: "body",
      text: "beta body",
    },
  ],
): WebSearchTriggerDataset {
  return {
    version: "vtest",
    createdAt: "2026-12-24T09:00:00.000+08:00",
    description: "测试夹具",
    book: {
      id: "book-test",
      title: "测试书",
      language: "zh",
      chapters: [
        { id: "ch1", title: "第一章", level: 1, startPage: 1 },
        { id: "ch2", title: "第二章", level: 1, startPage: 2 },
      ],
      units,
    },
    questions: [],
  };
}

function chatJudge(): ChatJudge {
  return {
    kind: "systemone",
    judge: {
      judge: () => Promise.resolve({ candidates: [], skipped: [] }),
    },
    candidateK: 24,
  };
}

function fakeSession(): LoopSession {
  return {
    subscribe: () => () => undefined,
    prompt: () => Promise.resolve(),
    abort: () => Promise.resolve(),
    dispose: () => undefined,
    getActiveToolNames: () => [],
    getThinkingLevel: () => "off",
  };
}

function openWithFor(
  requests: OpenSessionRequest[],
  session: LoopSession,
): NonNullable<RunTurnInput["openSessionWith"]> {
  return (request) => {
    requests.push(request);

    return Promise.resolve(session);
  };
}

function questionOf(id: string, category: TriggerQuestion["category"] = "A"): TriggerQuestion {
  return {
    id,
    category,
    text: `问题${id}`,
    expectWeb: false,
    expectedTriggerTiming: "never",
    goldBookUnitIds: [],
    goldWebKeywords: [],
    expectedSearch: "",
    counterExample: "",
  };
}

function datasetOf(questions: readonly TriggerQuestion[]): WebSearchTriggerDataset {
  return {
    version: "vtest",
    createdAt: "2026-12-24T09:00:00.000+08:00",
    description: "测试题集",
    book: { id: "book-test", title: "测试书", language: "zh", chapters: [], units: [] },
    questions,
  };
}

function observationOf(tokens: number): TurnObservation {
  return {
    toolCalls: [],
    evidenceUnitIds: [],
    promptTokens: tokens,
    completionTokens: 0,
    totalMs: 10,
  };
}

describe("buildFixtureWorld", () => {
  test("把夹具书写进内存库、建章与单元并同步 FTS 索引", async () => {
    const dataset = fixtureDataset();
    const world = await buildFixtureWorld(dataset);
    try {
      expect(getBook(world.db, "book-test")).toStrictEqual({
        id: "book-test",
        sourceKind: "md",
        sourcePath: "/fixture/web-search-trigger.md",
        fileHash: "fixture-vtest",
        pageCount: 2,
        fileCount: 2,
        language: "zh",
        importedAt: dataset.createdAt,
        title: "测试书",
        authors: "",
        edition: "",
      });

      const chapters = world.db
        .query(
          "SELECT id, book_id, parent_id, level, title, start_page, ord FROM chapter ORDER BY ord",
        )
        .all() as Record<string, unknown>[];
      expect(chapters).toStrictEqual([
        {
          id: "ch1",
          book_id: "book-test",
          parent_id: null,
          level: 1,
          title: "第一章",
          start_page: 1,
          ord: 0,
        },
        {
          id: "ch2",
          book_id: "book-test",
          parent_id: null,
          level: 1,
          title: "第二章",
          start_page: 2,
          ord: 1,
        },
      ]);

      expect(world.units).toStrictEqual([
        {
          id: "u1",
          bookId: "book-test",
          chapterId: "ch1",
          page: 1,
          pageOrder: 0,
          kind: "heading",
          text: "alpha heading",
          yTop: null,
          yBottom: null,
          sourcePath: null,
          lineStart: null,
          lineEnd: null,
        },
        {
          id: "u2",
          bookId: "book-test",
          chapterId: "ch2",
          page: 2,
          pageOrder: 0,
          kind: "body",
          text: "beta body",
          yTop: null,
          yBottom: null,
          sourcePath: null,
          lineStart: null,
          lineEnd: null,
        },
      ]);
      expect(world.store.progressOf("book-test")?.status).toBe("done");
      expect(world.store.documentCount()).toBe(2);
    } finally {
      world.store.close();
      world.db.close();
    }
  });

  test("单元指向未知章时明确报错", async () => {
    const dataset = fixtureDataset([
      {
        id: "u-bad",
        chapterId: "ch-missing",
        page: 1,
        pageOrder: 0,
        kind: "body",
        text: "无主单元",
      },
    ]);

    await expect(buildFixtureWorld(dataset)).rejects.toThrow(
      "夹具单元 u-bad 指向未知章 ch-missing",
    );
  });
});

describe("runTurn", () => {
  test("聚合 llm usage、answer 证据、工具 web trace 与错误并按臂包装会话", async () => {
    const inputStore = {} as FtsStore;
    const judge = chatJudge();
    const session = fakeSession();
    const openRequests: OpenSessionRequest[] = [];
    const capturedSearch: Parameters<NonNullable<RunTurnInput["searchWith"]>>[0][] = [];
    const seenDeps: AgentLoopDeps[] = [];
    const openWith = openWithFor(openRequests, session);

    const searchWith: NonNullable<RunTurnInput["searchWith"]> = (options) => {
      capturedSearch.push(options);

      return Promise.resolve({} as ChatSearchResult);
    };

    const loop: NonNullable<RunTurnInput["runLoop"]> = async function* (deps) {
      seenDeps.push(deps);

      const opened = await deps.openSession({
        tools: [],
        systemPrompt: "占位提示词",
        requestId: deps.requestId,
        thinking: "off",
      });
      expect(opened).toBe(session);
      await deps.search(["q1", "q2"], 2, 12345);
      await deps.search(["q3"], 1);

      deps.onTool?.({
        round: 1,
        name: "sag_search",
        query: "q",
        ok: true,
        durationMs: 12,
        evidenceIds: ["u1", "u2"],
        web: {
          count: 2,
          results: [
            { title: "标题A", url: "https://a", snippet: "摘要A" },
            { title: "标题B", url: "https://b", snippet: "摘要B" },
          ],
        },
        error: "部分失败",
      });
      deps.onTool?.({
        round: 2,
        name: "web_search",
        query: "q2",
        ok: false,
        durationMs: 5,
        evidenceIds: [],
      });

      yield { type: "step", step: { kind: "tool" } } as unknown as AgentLoopEvent;
      yield {
        type: "step",
        step: { kind: "llm", usage: { prompt_tokens: 100, completion_tokens: 20 } },
      } as unknown as AgentLoopEvent;
      yield {
        type: "answer",
        text: "回答",
        usage: {},
        model: null,
        evidence: [
          { unitId: "u2", page: 1 },
          { unitId: "u3", page: 2 },
        ],
      } as unknown as AgentLoopEvent;
      yield { type: "error", message: "loop错误", stage: "answer" } as unknown as AgentLoopEvent;
      yield { type: "step", step: { kind: "tool" } } as unknown as AgentLoopEvent;
    };

    // performance.now 恰好被调两次（开始 / 收尾），用固定序列钉死 totalMs 的差值口径。
    let nowCalls = 0;
    const nowSpy = spyOn(performance, "now").mockImplementation(() => {
      nowCalls += 1;
      return nowCalls === 1 ? 100 : 150;
    });
    let result: Awaited<ReturnType<typeof runTurn>>;
    try {
      result = await runTurn({
        question: { id: "Q1", text: "问题" },
        arm: "trigger-rules",
        plan: PLAN,
        judge,
        store: inputStore,
        units: [],
        requestId: "req-1",
        runLoop: loop,
        openSessionWith: openWith,
        searchWith,
      });
    } finally {
      nowSpy.mockRestore();
    }

    expect(seenDeps).toHaveLength(1);
    const loopDeps = seenDeps[0] as AgentLoopDeps;
    expect(loopDeps.question).toBe("问题");
    expect(loopDeps.requestId).toBe("req-1");
    expect(loopDeps.plan).toBe(PLAN);
    expect(loopDeps.history).toStrictEqual([]);

    expect(openRequests).toHaveLength(1);
    expect(openRequests[0]).toStrictEqual({
      tools: [],
      systemPrompt: armPromptOf("trigger-rules", PLAN),
      requestId: "req-1",
      thinking: "off",
    });

    expect(capturedSearch).toHaveLength(2);
    expect(capturedSearch[0]).toStrictEqual({
      store: inputStore,
      judge: judge.judge,
      candidateK: 24,
      scorer: "systemone",
      queries: ["q1", "q2"],
      rounds: 2,
      scope: { kind: "book" },
      subtree: new Set<string>(),
      units: [],
      deadlineAt: 12345,
    });
    expect(capturedSearch[1]).toStrictEqual({
      store: inputStore,
      judge: judge.judge,
      candidateK: 24,
      scorer: "systemone",
      queries: ["q3"],
      rounds: 1,
      scope: { kind: "book" },
      subtree: new Set<string>(),
      units: [],
    });
    expect("deadlineAt" in (capturedSearch[1] as object)).toBe(false);

    const { totalMs, ...rest } = result;
    expect(rest).toStrictEqual({
      toolCalls: [
        {
          name: "sag_search",
          query: "q",
          ok: true,
          durationMs: 12,
          evidenceIds: ["u1", "u2"],
          webCount: 2,
          webText: "标题A 摘要A 标题B 摘要B",
          error: "部分失败",
        },
        {
          name: "web_search",
          query: "q2",
          ok: false,
          durationMs: 5,
          evidenceIds: [],
          webCount: 0,
          webText: "",
        },
      ],
      evidenceUnitIds: ["u1", "u2", "u3"],
      promptTokens: 100,
      completionTokens: 20,
      error: "loop错误",
    });
    expect(totalMs).toBe(50);
  });

  test("baseline 原样透传会话请求，无错误时不带 error 键", async () => {
    const session = fakeSession();
    const openRequests: OpenSessionRequest[] = [];
    const openWith = openWithFor(openRequests, session);

    const loop: NonNullable<RunTurnInput["runLoop"]> = async function* (deps) {
      const request: OpenSessionRequest = {
        tools: [],
        systemPrompt: "占位提示词",
        requestId: deps.requestId,
        thinking: "off",
      };
      const opened = await deps.openSession(request);
      expect(opened).toBe(session);
      expect(openRequests[0]).toBe(request);
      deps.onTool?.({
        round: 1,
        name: "web_search",
        query: "词",
        ok: true,
        durationMs: 3,
        evidenceIds: [],
      });
      yield {
        type: "step",
        step: { kind: "llm", usage: { prompt_tokens: 7, completion_tokens: 3 } },
      } as unknown as AgentLoopEvent;
    };

    const result = await runTurn({
      question: { id: "Q2", text: "问题二" },
      arm: "baseline",
      plan: PLAN,
      judge: chatJudge(),
      store: {} as FtsStore,
      units: [],
      requestId: "req-base",
      runLoop: loop,
      openSessionWith: openWith,
      searchWith: () => Promise.resolve({} as ChatSearchResult),
    });

    expect(openRequests[0]).toStrictEqual({
      tools: [],
      systemPrompt: "占位提示词",
      requestId: "req-base",
      thinking: "off",
    });
    expect("error" in result).toBe(false);
    expect("error" in (result.toolCalls[0] as object)).toBe(false);
    expect(result.toolCalls).toStrictEqual([
      {
        name: "web_search",
        query: "词",
        ok: true,
        durationMs: 3,
        evidenceIds: [],
        webCount: 0,
        webText: "",
      },
    ]);
    expect(result.evidenceUnitIds).toStrictEqual([]);
    expect(result.promptTokens).toBe(7);
    expect(result.completionTokens).toBe(3);
  });

  test("loop 抛错时折入 error 字段", async () => {
    const loop: NonNullable<RunTurnInput["runLoop"]> = async function* () {
      yield { type: "error", message: "先到的事件", stage: "answer" } as unknown as AgentLoopEvent;
      throw new Error("boom");
    };

    const result = await runTurn({
      question: { id: "Q3", text: "问题三" },
      arm: "baseline",
      plan: PLAN,
      judge: chatJudge(),
      store: {} as FtsStore,
      units: [],
      requestId: "req-err",
      runLoop: loop,
      openSessionWith: () => Promise.resolve(fakeSession()),
      searchWith: () => Promise.resolve({} as ChatSearchResult),
    });

    expect(result).toStrictEqual({
      toolCalls: [],
      evidenceUnitIds: [],
      promptTokens: 0,
      completionTokens: 0,
      totalMs: result.totalMs,
      error: "boom",
    });
  });
});

describe("runExperiment", () => {
  const judge = chatJudge();
  const world = {
    db: {} as Database,
    store: {} as FtsStore,
    units: [],
  } as FixtureWorld;

  test("按题交错臂顺序、限制并发并按任务下标整理记录与观测", async () => {
    const dataset = datasetOf([questionOf("Q0"), questionOf("Q1"), questionOf("Q2")]);
    const started: {
      readonly input: RunTurnInput;
    }[] = [];
    const progress: { readonly done: number; readonly total: number; readonly note: string }[] = [];
    let active = 0;
    let maxActive = 0;
    const turnRunner: TurnRunner = async (input) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      started.push({ input });
      const taskNumber = Number(input.requestId.slice(input.requestId.lastIndexOf("-") + 1));
      await new Promise((resolve) => setTimeout(resolve, 4 + ((taskNumber * 3) % 5)));
      active -= 1;

      return observationOf(taskNumber * 10);
    };

    const result = await runExperiment({
      dataset,
      world,
      judge,
      plan: PLAN,
      concurrency: 2,
      pricePerKToken: 0.002,
      maxCostUsd: 5,
      limit: 2,
      repeat: 2,
      runTurn: turnRunner,
      onProgress: (done, total, note) => {
        progress.push({ done, total, note });
      },
    });

    expect(maxActive).toBe(2);
    expect(active).toBe(0);
    expect(started.map(({ input }) => input.requestId)).toStrictEqual([
      "web-trigger-baseline-Q0-r1-1",
      "web-trigger-trigger-rules-Q0-r1-2",
      "web-trigger-baseline-Q0-r2-3",
      "web-trigger-trigger-rules-Q0-r2-4",
      "web-trigger-trigger-rules-Q1-r1-5",
      "web-trigger-baseline-Q1-r1-6",
      "web-trigger-trigger-rules-Q1-r2-7",
      "web-trigger-baseline-Q1-r2-8",
    ]);
    for (const { input } of started) {
      expect(input.plan).toBe(PLAN);
      expect(input.judge).toBe(judge);
      expect(input.store).toBe(world.store);
      expect(input.units).toBe(world.units);
      expect(input.question.id === "Q0" || input.question.id === "Q1").toBe(true);
    }

    expect(result.records.baseline.map((record) => record.promptTokens)).toStrictEqual([
      10, 30, 60, 80,
    ]);
    expect(result.records["trigger-rules"].map((record) => record.promptTokens)).toStrictEqual([
      20, 40, 50, 70,
    ]);
    expect(result.observations.baseline.map((entry) => entry.questionId)).toStrictEqual([
      "Q0",
      "Q0",
      "Q1",
      "Q1",
    ]);
    expect(
      result.observations.baseline.map((entry) => entry.observation.promptTokens),
    ).toStrictEqual([10, 30, 60, 80]);
    expect(
      result.observations["trigger-rules"].map((entry) => entry.observation.promptTokens),
    ).toStrictEqual([20, 40, 50, 70]);

    expect(progress.map((entry) => entry.done)).toStrictEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(progress.every((entry) => entry.total === 8)).toBe(true);
    expect(progress.every((entry) => /^(baseline|trigger-rules)\/Q[01]$/.test(entry.note))).toBe(
      true,
    );
  });

  test("limit 为 null 跑完整题集；无 onProgress 也能完成", async () => {
    const dataset = datasetOf([questionOf("Q0"), questionOf("Q1"), questionOf("Q2")]);
    const questionIds: string[] = [];
    const result = await runExperiment({
      dataset,
      world,
      judge,
      plan: PLAN,
      concurrency: 1,
      pricePerKToken: 0.002,
      maxCostUsd: 5,
      limit: null,
      repeat: 1,
      runTurn: async (input) => {
        questionIds.push(input.question.id);

        return observationOf(100);
      },
    });

    expect(questionIds).toStrictEqual(["Q0", "Q0", "Q1", "Q1", "Q2", "Q2"]);
    expect(result.observations.baseline.map((entry) => entry.questionId)).toStrictEqual([
      "Q0",
      "Q1",
      "Q2",
    ]);
    expect(result.observations["trigger-rules"].map((entry) => entry.questionId)).toStrictEqual([
      "Q0",
      "Q1",
      "Q2",
    ]);
  });

  test("总花费恰好等于预算不报错，超过预算时报错停止", async () => {
    const dataset = datasetOf([questionOf("Q0")]);
    const boundary = await runExperiment({
      dataset,
      world,
      judge,
      plan: PLAN,
      concurrency: 1,
      pricePerKToken: 0.002,
      maxCostUsd: 0.01,
      limit: 1,
      repeat: 1,
      runTurn: async (input) => observationOf(input.arm === "baseline" ? 5000 : 0),
    });
    expect(boundary.records.baseline).toHaveLength(1);
    expect(boundary.records["trigger-rules"]).toHaveLength(1);

    await expect(
      runExperiment({
        dataset,
        world,
        judge,
        plan: PLAN,
        concurrency: 1,
        pricePerKToken: 0.02,
        maxCostUsd: 0.05,
        limit: 1,
        repeat: 1,
        runTurn: async () => observationOf(5000),
      }),
    ).rejects.toThrow("估算花费 0.1000 USD 超过预算 0.05 USD，已停止");
  });
});

describe("main 与默认装配", () => {
  const NOW_MS = Date.parse("2026-12-24T09:00:00.000Z");
  const stringCalls: [string, string][] = [];
  const getString = (key: string, fallback: string): string => {
    stringCalls.push([key, fallback]);
    if (key === "deepseek.model" || key === "deepseek.base_url") {
      return fallback;
    }

    throw new Error(`意外配置键：${key}`);
  };

  function experimentOf(pricePerKToken: number): ExperimentResult {
    const question = DATASET.questions[0] as TriggerQuestion;
    const baselineObservation = observationOf(10_000);
    const candidateObservation = observationOf(10_000);

    return {
      records: {
        baseline: [evaluateTurn(question, baselineObservation, pricePerKToken)],
        "trigger-rules": [evaluateTurn(question, candidateObservation, pricePerKToken)],
      },
      observations: {
        baseline: [{ questionId: question.id, observation: baselineObservation }],
        "trigger-rules": [{ questionId: question.id, observation: candidateObservation }],
      },
    };
  }

  function baseDeps(overrides: Partial<AbMainDeps> = {}): {
    readonly deps: Partial<AbMainDeps>;
    readonly output: string[];
    readonly errors: string[];
    readonly mkdirs: { readonly path: string; readonly options: { readonly recursive: boolean } }[];
    readonly files: Map<string, string>;
    readonly dbCloses: { count: number };
  } {
    const output: string[] = [];
    const errors: string[] = [];
    const mkdirs: { readonly path: string; readonly options: { readonly recursive: boolean } }[] =
      [];
    const files = new Map<string, string>();
    const dbCloses = { count: 0 };
    const world = {
      db: {
        close: () => {
          dbCloses.count += 1;
        },
      } as unknown as Database,
      store: {} as FtsStore,
      units: [],
    } as FixtureWorld;
    const deps: Partial<AbMainDeps> = {
      write: (text) => {
        output.push(text);
      },
      writeError: (text) => {
        errors.push(text);
      },
      judgeOf: chatJudge,
      planOf: () => "SAG-1",
      buildWorld: () => Promise.resolve(world),
      judgeConfigOf: () => ({
        client: "opencode",
        url: "https://judge.example/v1",
        model: "jev-test",
        timeoutMs: 5000,
        maxCandidates: 24,
      }),
      getString,
      mkdir: (path, options) => {
        mkdirs.push({ path, options });
      },
      writeFile: (path, text) => {
        files.set(path, text);
      },
      now: () => NOW_MS,
      ...overrides,
    };

    return { deps, output, errors, mkdirs, files, dbCloses };
  }

  test("不带 --go：只打印题集统计与粗估花费", async () => {
    const { deps, output, errors } = baseDeps();
    const code = await main(
      ["--limit", "5", "--repeat", "3", "--price", "0.004", "--max-cost-usd", "1.5"],
      deps,
    );
    const sha = new Bun.CryptoHasher("sha256").update(DATASET_TEXT).digest("hex");

    expect(code).toBe(0);
    expect(errors).toStrictEqual([]);
    expect(output.join("")).toBe(
      `题集 ${DATASET_PATH}：54 题（A=18 B=18 C=18），夹具单元 36 条，sha256=${sha}\n` +
        "两臂共 30 轮真实问答（repeat=3）；按每轮约 6k token、0.004 USD/K 粗估约 0.72 USD（上限 1.50 USD）\n" +
        "只打印题集信息，没有跑。确认花费后加 --go 再执行。\n",
    );
  });

  test("--go 缺少证据评判器 key 时返回 1 并报告原因", async () => {
    const output: string[] = [];
    const errors: string[] = [];
    const sha = new Bun.CryptoHasher("sha256").update(DATASET_TEXT).digest("hex");
    const code = await main(["--go"], {
      write: (text) => output.push(text),
      writeError: (text) => errors.push(text),
      judgeOf: () => null,
      mkdir: () => {
        throw new Error("不该建目录");
      },
      writeFile: () => {
        throw new Error("不该写文件");
      },
    });

    expect(code).toBe(1);
    expect(errors).toStrictEqual([
      "缺证据评判器 key（retrieval.systemone 那段 api_key）：无法检索\n",
    ]);
    expect(output.join("")).toBe(
      `题集 ${DATASET_PATH}：54 题（A=18 B=18 C=18），夹具单元 36 条，sha256=${sha}\n` +
        "两臂共 108 轮真实问答（repeat=1）；按每轮约 6k token、0.002 USD/K 粗估约 1.30 USD（上限 5.00 USD）\n",
    );
  });

  test("--go 成功：写原始结果与--report 报告文件，进度过滤与花费求和正确", async () => {
    const resultsPath = "reports/test-raw/results.json";
    const reportPath = "reports/test-report/report.md";
    const result = experimentOf(0.002);
    let runInput: Parameters<typeof runExperiment>[0] | null = null;
    const harness = baseDeps({
      runExperiment: async (input) => {
        runInput = input;
        input.onProgress?.(1, 10, "baseline/A01");
        input.onProgress?.(6, 10, "baseline/A02");
        input.onProgress?.(10, 10, "trigger-rules/C18");

        return result;
      },
    });

    const previousEnv = process.env.ENV;
    const code = await (async (): Promise<number> => {
      delete process.env.ENV;
      try {
        return await main(
          [
            "--go",
            "--limit",
            "4",
            "--repeat",
            "2",
            "--concurrency",
            "2",
            "--price",
            "0.002",
            "--max-cost-usd",
            "3.5",
            "--results",
            resultsPath,
            "--report",
            reportPath,
          ],
          harness.deps,
        );
      } finally {
        if (previousEnv === undefined) {
          delete process.env.ENV;
        } else {
          process.env.ENV = previousEnv;
        }
      }
    })();

    const sha = new Bun.CryptoHasher("sha256").update(DATASET_TEXT).digest("hex");
    const generatedAt = isoIn8Timezone(NOW_MS).slice(0, 19).replace("T", " ");
    const arms = [
      {
        arm: "baseline" as const,
        metrics: aggregateMetrics(result.records.baseline, 0.002),
        records: result.records.baseline,
      },
      {
        arm: "trigger-rules" as const,
        metrics: aggregateMetrics(result.records["trigger-rules"], 0.002),
        records: result.records["trigger-rules"],
      },
    ];
    const expectedReport = reportOfExperiment({
      generatedAt,
      env: "dev",
      clientName: "deepseek（对话）+ opencode（证据评判）",
      url: "https://api.deepseek.com",
      model: "deepseek-flash",
      plan: "SAG-1",
      datasetPath: DATASET_PATH,
      datasetVersion: DATASET.version,
      datasetSha256: sha,
      dataset: DATASET,
      arms,
      rawResultsPath: resultsPath,
      pricePerKToken: 0.002,
      repeat: 2,
      maxCostUsd: 3.5,
    });

    expect(code).toBe(0);
    expect(harness.errors).toStrictEqual([]);
    expect(harness.output.join("")).toBe(
      `题集 ${DATASET_PATH}：54 题（A=18 B=18 C=18），夹具单元 36 条，sha256=${sha}\n` +
        "两臂共 16 轮真实问答（repeat=2）；按每轮约 6k token、0.002 USD/K 粗估约 0.19 USD（上限 3.50 USD）\n" +
        "开跑：ENV=dev，对话模型 deepseek-flash，检索计划 SAG-1，并发 2\n" +
        "  进度 6/10（baseline/A02）\n" +
        "  进度 10/10（trigger-rules/C18）\n" +
        `报告已写入 ${reportPath}\n` +
        `原始结果已写入 ${resultsPath}；估算总花费 0.0400 USD\n`,
    );
    expect(harness.mkdirs).toStrictEqual([
      { path: dirname(resultsPath), options: { recursive: true } },
      { path: dirname(reportPath), options: { recursive: true } },
    ]);
    expect(harness.files.get(reportPath)).toBe(expectedReport);
    const rawText = harness.files.get(resultsPath) as string;
    expect(rawText.endsWith("\n")).toBe(true);
    expect(JSON.parse(rawText)).toStrictEqual({
      createdAt: isoIn8Timezone(NOW_MS),
      datasetPath: DATASET_PATH,
      datasetVersion: DATASET.version,
      datasetSha256: sha,
      config: {
        env: "dev",
        model: "deepseek-flash",
        baseUrl: "https://api.deepseek.com",
        plan: "SAG-1",
        judgeClient: "opencode",
        judgeModel: "jev-test",
        pricePerKToken: 0.002,
        repeat: 2,
        concurrency: 2,
        limit: 4,
      },
      arms: arms.map((arm) => ({
        arm: arm.arm,
        metrics: arm.metrics,
        records: arm.records,
      })),
      observations: result.observations,
    });
    expect(stringCalls).toStrictEqual([
      ["deepseek.model", "deepseek-flash"],
      ["deepseek.base_url", "https://api.deepseek.com"],
    ]);
    expect(harness.dbCloses.count).toBe(1);

    expect(runInput).not.toBeNull();
    const called = runInput as unknown as Parameters<typeof runExperiment>[0];
    expect(called.dataset).toStrictEqual(DATASET);
    expect(called.judge.kind).toBe("systemone");
    expect(called.judge.candidateK).toBe(24);
    expect(typeof called.judge.judge.judge).toBe("function");
    expect(called.plan).toBe("SAG-1");
    expect(called.concurrency).toBe(2);
    expect(called.pricePerKToken).toBeCloseTo(0.002);
    expect(called.maxCostUsd).toBe(3.5);
    expect(called.limit).toBe(4);
    expect(called.repeat).toBe(2);
    expect(called.runTurn).toBe(runTurn);
    expect(typeof called.onProgress).toBe("function");
  });

  test("--go 无 --report 时打印报告到 stdout；ENV 与默认原始路径生效", async () => {
    const price = 0.002;
    const result = experimentOf(price);
    const nowMs = Date.parse("2026-12-24T10:20:30.400Z");
    let runInput: Parameters<typeof runExperiment>[0] | null = null;
    const harness = baseDeps({
      now: () => nowMs,
      planOf: () => "shallow-2",
      runExperiment: async (input) => {
        runInput = input;

        return result;
      },
    });
    const stringCallsBefore = stringCalls.length;
    const previousEnv = process.env.ENV;
    const code = await (async (): Promise<number> => {
      process.env.ENV = "fat";
      try {
        return await main(["--go", "--limit", "1"], harness.deps);
      } finally {
        if (previousEnv === undefined) {
          delete process.env.ENV;
        } else {
          process.env.ENV = previousEnv;
        }
      }
    })();

    const sha = new Bun.CryptoHasher("sha256").update(DATASET_TEXT).digest("hex");
    const stamp = isoIn8Timezone(nowMs).replaceAll(":", "-");
    const rawPath = `reports/web-search-trigger-ab/${stamp}/results.json`;
    const generatedAt = isoIn8Timezone(nowMs).slice(0, 19).replace("T", " ");
    const arms = [
      {
        arm: "baseline" as const,
        metrics: aggregateMetrics(result.records.baseline, price),
        records: result.records.baseline,
      },
      {
        arm: "trigger-rules" as const,
        metrics: aggregateMetrics(result.records["trigger-rules"], price),
        records: result.records["trigger-rules"],
      },
    ];
    const expectedReport = reportOfExperiment({
      generatedAt,
      env: "fat",
      clientName: "deepseek（对话）+ opencode（证据评判）",
      url: "https://api.deepseek.com",
      model: "deepseek-flash",
      plan: "shallow-2",
      datasetPath: DATASET_PATH,
      datasetVersion: DATASET.version,
      datasetSha256: sha,
      dataset: DATASET,
      arms,
      rawResultsPath: rawPath,
      pricePerKToken: price,
      repeat: 1,
      maxCostUsd: 5,
    });

    expect(code).toBe(0);
    expect(harness.errors).toStrictEqual([]);
    expect(harness.output.join("")).toBe(
      `题集 ${DATASET_PATH}：54 题（A=18 B=18 C=18），夹具单元 36 条，sha256=${sha}\n` +
        "两臂共 2 轮真实问答（repeat=1）；按每轮约 6k token、0.002 USD/K 粗估约 0.02 USD（上限 5.00 USD）\n" +
        "开跑：ENV=fat，对话模型 deepseek-flash，检索计划 shallow-2，并发 3\n" +
        `${expectedReport}\n` +
        `原始结果已写入 ${rawPath}；估算总花费 0.0400 USD\n`,
    );
    expect(harness.mkdirs).toStrictEqual([
      { path: dirname(rawPath), options: { recursive: true } },
    ]);
    expect([...harness.files.keys()]).toStrictEqual([rawPath]);
    expect(JSON.parse(harness.files.get(rawPath) as string)).toStrictEqual({
      createdAt: isoIn8Timezone(nowMs),
      datasetPath: DATASET_PATH,
      datasetVersion: DATASET.version,
      datasetSha256: sha,
      config: {
        env: "fat",
        model: "deepseek-flash",
        baseUrl: "https://api.deepseek.com",
        plan: "shallow-2",
        judgeClient: "opencode",
        judgeModel: "jev-test",
        pricePerKToken: price,
        repeat: 1,
        concurrency: 3,
        limit: 1,
      },
      arms: arms.map((arm) => ({
        arm: arm.arm,
        metrics: arm.metrics,
        records: arm.records,
      })),
      observations: result.observations,
    });
    expect(stringCalls.slice(stringCallsBefore)).toStrictEqual([
      ["deepseek.model", "deepseek-flash"],
      ["deepseek.base_url", "https://api.deepseek.com"],
    ]);
    expect(harness.dbCloses.count).toBe(1);
    expect((runInput as unknown as Parameters<typeof runExperiment>[0]).plan).toBe("shallow-2");
  });

  test("defaultMainDeps 的默认读写、哈希、配置与文件操作", async () => {
    const deps = defaultMainDeps();
    expect(Object.keys(deps).sort()).toStrictEqual(
      [
        "write",
        "writeError",
        "readDataset",
        "hashOf",
        "judgeOf",
        "planOf",
        "buildWorld",
        "runExperiment",
        "judgeConfigOf",
        "getString",
        "mkdir",
        "writeFile",
        "now",
      ].sort(),
    );

    const outSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      deps.write("out");
      expect(outSpy).toHaveBeenCalledWith("out");
    } finally {
      outSpy.mockRestore();
    }

    const errSpy = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      deps.writeError("err");
      expect(errSpy).toHaveBeenCalledWith("err");
    } finally {
      errSpy.mockRestore();
    }

    const text = deps.readDataset();
    const sha = new Bun.CryptoHasher("sha256").update(DATASET_TEXT).digest("hex");
    expect(typeof text).toBe("string");
    expect(parseWebSearchTriggerDataset(text).version).toBe(DATASET.version);
    expect(deps.hashOf(text)).toBe(sha);
    expect(deps.getString("no.such.key", "fallback")).toBe("fallback");
    expect(["auto", "SAG-1", "shallow-2", "bitter-3"]).toContain(deps.planOf());
    const config: ChatJudgeConfig = deps.judgeConfigOf();
    expect(typeof config.client).toBe("string");
    expect(typeof config.url).toBe("string");
    expect(typeof config.model).toBe("string");
    expect(typeof config.timeoutMs).toBe("number");
    expect(typeof config.maxCandidates).toBe("number");
    const judge = deps.judgeOf();
    expect(judge === null || judge.kind === "systemone").toBe(true);
    expect(typeof deps.now()).toBe("number");
    expect(typeof deps.runExperiment).toBe("function");
    expect(typeof deps.buildWorld).toBe("function");

    const root = mkdtempSync(join(tmpdir(), "web-search-trigger-ab-"));
    try {
      const file = join(root, "nested", "out.txt");
      deps.mkdir(dirname(file), { recursive: true });
      deps.writeFile(file, "内容");
      expect(readFileSync(file, "utf8")).toBe("内容");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
