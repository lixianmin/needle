/**
 * `scripts/eval/quality-ab.ts` 的用例：参数与花费提示、事件折叠、一轮问答、整轮采集、真跑装配、入口默认值。
 * 会话与模型都注入假实现，不联网、不打真接口；库用假对象或临时目录。
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { type AgentLoopEvent, runAgentLoop } from "../../app/chat/agent-loop.ts";
import type { ChatJudge } from "../../app/chat/judge.ts";
import type {
  LoopContentBlock,
  LoopMessage,
  LoopSession,
  OpenLoopSession,
} from "../../app/chat/loop-session.ts";
import { systemPromptFor } from "../../app/chat/tools/system-prompt.ts";
import type { FtsStore } from "@needle/ai/node";
import type { RetrievalTrace } from "../../core/chat/trace.ts";
import type { LlmClient, LlmRequest, LlmResult } from "../../core/llm/client.ts";
import { type ModeRuns, scriptUsageOf } from "./codemode-mode.ts";
import { FORCED_SEARCH_TEXT, SEARCH_REPORTS_ROOT, type SearchRuns } from "./forced-search.ts";
import type { FormatRuns } from "./format-ab.ts";
import { formatSystemPromptOf } from "./format-ab.ts";
import type { AnswerRenderer } from "./format-render.ts";
import {
  collectFormatsReal,
  collectModesReal,
  collectOf,
  collectReal,
  collectSearchReal,
  collectThinkingsReal,
  costHintOf,
  DEFAULT_REPEATS,
  defaultMainDeps,
  east8StampOf,
  FORMAT_REPORTS_ROOT,
  formatCostHintOf,
  judgeClientOf,
  main,
  MODE_REPORTS_ROOT,
  modeCostHintOf,
  parseArgs,
  type RealDeps,
  runTurnOf,
  sampleOf,
  searchCostHintOf,
  THINKING_REPORTS_ROOT,
  thinkingCostHintOf,
  type TurnSample,
  withCodemodeCodes,
} from "./quality-ab.ts";
import type { JudgeVerdict, PairJudgement, RunsFile } from "./quality-blind.ts";
import type { EvalQuestion } from "./retrieval-plan-report.ts";
import type { ThinkingRuns } from "./thinking-levels.ts";

const QUESTIONS: readonly EvalQuestion[] = [
  { id: "Q01", bookId: "b-1", kind: "fact", text: "问题一？", expects: [] },
  { id: "Q02", bookId: "b-1", kind: "concept", text: "问题二？", expects: [] },
];

const USAGE = { prompt_tokens: 10, completion_tokens: 4, reasoning_tokens: 0 };

const VERDICT: JudgeVerdict = {
  jia: { factual: 4, coverage: 4, supported: 4, note: "" },
  yi: { factual: 3, coverage: 3, supported: 3, note: "" },
  winner: "jia",
  why: "甲更稳",
};

function traceOf(evidence: readonly string[]): RetrievalTrace {
  return {
    scorer: "systemone",
    degraded: false,
    durationMs: 9,
    rounds: [
      {
        round: 1,
        queryTokens: ["护栏"],
        seeds: [],
        candidates: [],
        evidenceUnitIds: evidence,
        durationMs: 4,
      },
      {
        round: 2,
        queryTokens: ["护栏"],
        seeds: [],
        candidates: [],
        evidenceUnitIds: evidence,
        durationMs: 5,
      },
    ],
  };
}

function llmStep(round: number): AgentLoopEvent {
  return {
    type: "step",
    step: {
      kind: "llm",
      round,
      model: "fake",
      durationMs: 3,
      usage: USAGE,
      stopReason: "stop",
      toolNames: ["sag_search"],
    },
  };
}

function answerEvent(text: string, evidence: readonly string[]): AgentLoopEvent {
  return {
    type: "answer",
    text,
    usage: USAGE,
    model: "fake",
    evidence: evidence.map((unitId, index) => ({ unitId, page: index + 1 })),
  };
}

function sampleOfDefault(overrides: Partial<TurnSample> = {}): TurnSample {
  return {
    answer: "答 [u-1]。",
    evidenceUnitIds: ["u-1"],
    hops: [],
    promptTokens: 10,
    completionTokens: 4,
    reasoningTokens: 0,
    totalMs: 100,
    firstByteMs: null,
    codemodeCalls: 0,
    scriptToolNames: [],
    webCalls: 0,
    webMs: 0,
    ...overrides,
  };
}

/** 一个会立刻报错的假会话：不调工具，loop 收尾出 `error`，不碰检索。 */
function failingSession(): (request: { tools: readonly unknown[] }) => Promise<LoopSession> {
  return async () => {
    const listeners: ((event: { type: string; message?: LoopMessage }) => void)[] = [];

    return {
      subscribe(listener) {
        listeners.push(listener);

        return () => undefined;
      },
      async prompt() {
        const message: LoopMessage = {
          role: "assistant",
          content: [],
          usage: { input: 3, output: 1 },
          stopReason: "error",
          errorMessage: "假的模型失败",
        };
        for (const listener of listeners) {
          listener({ type: "message_start", message });
          listener({ type: "message_end", message });
        }
      },
      abort: () => Promise.resolve(),
      dispose: () => undefined,
      getActiveToolNames: () => [],
      getThinkingLevel: () => "off",
    };
  };
}

function fakeJudge(): ChatJudge {
  return {
    kind: "systemone",
    candidateK: 24,
    judge: {
      judge: () => Promise.resolve({ candidates: [], skipped: [] }),
    },
  };
}

function okResult(json: unknown): LlmResult {
  return {
    json,
    usage: { prompt_tokens: 11, completion_tokens: 5, reasoning_tokens: 0 },
    model: "fake",
  };
}

/** 真跑装配的假渲染器：不启 Chrome，返回固定渲染产物。 */
function fakeRenderer(closed?: string[]): AnswerRenderer {
  return {
    render: () =>
      Promise.resolve({
        visibleText: "渲染后可见文本",
        structure: {
          headings: 0,
          lists: 0,
          tables: 0,
          figures: 0,
          interactiveControls: 0,
          visibleChars: 7,
        },
        screenshotPngBase64: null,
        renderMs: 3,
      }),
    close: () => {
      closed?.push("renderer");
    },
  };
}

/** 真跑装配的假依赖：库与索引库只记 `close`，`sync` 不做事。 */
function realDepsOf(closed: string[], overrides: Partial<RealDeps> = {}): RealDeps {
  const db = {
    close: () => closed.push("db"),
    query: () => ({ all: () => [], get: () => null }),
  } as unknown as Database;
  const store = { close: () => closed.push("store") } as unknown as FtsStore;
  const llm: LlmClient = { complete: () => Promise.resolve(okResult(VERDICT)) };

  return {
    searchJudge: () => fakeJudge(),
    llm: () => llm,
    openDb: () => db,
    openStore: () => store,
    openSession: failingSession() as unknown as RealDeps["openSession"],
    sync: () => Promise.resolve({ rebuilt: false, documents: 0 }),
    openRenderer: () => Promise.resolve(fakeRenderer(closed)),
    ...overrides,
  };
}

describe("parseArgs", () => {
  test("缺省：不跑、3 轮、计划对照", () => {
    expect(parseArgs([])).toStrictEqual({
      go: false,
      repeat: DEFAULT_REPEATS,
      modes: false,
      thinking: [],
      forcedSearch: false,
      format: [],
    });
  });

  test("--modes 换成模式对照", () => {
    expect(parseArgs(["--modes"])).toStrictEqual({
      go: false,
      repeat: DEFAULT_REPEATS,
      modes: true,
      thinking: [],
      forcedSearch: false,
      format: [],
    });
  });

  test("--forced-search 换成强制并行对照", () => {
    expect(parseArgs(["--forced-search"])).toStrictEqual({
      go: false,
      repeat: DEFAULT_REPEATS,
      modes: false,
      thinking: [],
      forcedSearch: true,
      format: [],
    });
  });

  test("--go 与 --repeat / --repeat=n / --seed", () => {
    expect(parseArgs(["--go"]).go).toBe(true);
    expect(parseArgs(["--repeat", "5"]).repeat).toBe(5);
    expect(parseArgs(["--repeat=2", "--go"])).toStrictEqual({
      go: true,
      repeat: 2,
      modes: false,
      thinking: [],
      forcedSearch: false,
      format: [],
    });
    expect(parseArgs(["--seed", "42"])).toStrictEqual({
      go: false,
      repeat: DEFAULT_REPEATS,
      seed: 42,
      modes: false,
      thinking: [],
      forcedSearch: false,
      format: [],
    });
    expect(parseArgs(["--seed=0"]).seed).toBe(0);
  });

  test("--thinking 换成档位对照：逗号分隔与重复写都认", () => {
    expect(parseArgs(["--thinking", "off,low"]).thinking).toStrictEqual(["off", "low"]);
    expect(parseArgs(["--thinking=off", "--thinking=low"]).thinking).toStrictEqual(["off", "low"]);
  });

  test("--format 换成排版对照：逗号分隔与重复写都认；与其它轴互斥", () => {
    expect(parseArgs(["--format", "current,html"]).format).toStrictEqual(["current", "html"]);
    expect(parseArgs(["--format=html", "--format=current"]).format).toStrictEqual([
      "html",
      "current",
    ]);
    expect(() => parseArgs(["--format", "current,html", "--modes"])).toThrow(/只能来一条/);
    expect(() => parseArgs(["--format", "current,html", "--thinking", "off,low"])).toThrow(
      /只能来一条/,
    );
    expect(() => parseArgs(["--format", "current,html", "--forced-search"])).toThrow(/只能来一条/);
    expect(parseArgs(["--modes", "--forced-search"]).forcedSearch).toBe(true);
    expect(() => parseArgs(["--format", "current"])).toThrow(/2/);
  });

  test("两条轴不能同时换：--modes 与 --thinking 一起抛错", () => {
    expect(() => parseArgs(["--modes", "--thinking", "off,low"])).toThrow(/只能换一条轴/);
  });

  test("非法轮次 / 种子都抛错", () => {
    expect(() => parseArgs(["--repeat", "0"])).toThrow(/≥1/);
    expect(() => parseArgs(["--repeat=abc"])).toThrow(/≥1/);
    expect(() => parseArgs(["--repeat"])).toThrow(/≥1/);
    expect(() => parseArgs(["--seed", "-1"])).toThrow(/≥0/);
    expect(() => parseArgs(["--seed=x"])).toThrow(/≥0/);
  });
});

describe("costHintOf / east8StampOf", () => {
  test("花费提示写清题数 × 2 计划 × 轮数 + 评判次数", () => {
    const hint = costHintOf(10, 3);

    expect(hint).toContain("10 题 × 2 计划 × 3 轮问答");
    expect(hint).toContain("60 轮真实问答");
    expect(hint).toContain("30 次盲评");
  });

  test("目录名按东八区时刻", () => {
    expect(east8StampOf(new Date("2026-12-10T09:13:00.000Z"))).toBe("2026-12-10T17-13-00");
  });
});

describe("sampleOf", () => {
  test("reasoning tokens 进总量；首包由调用方给，缺了就 null", () => {
    const step: AgentLoopEvent = {
      type: "step",
      step: {
        kind: "llm",
        round: 1,
        model: "fake",
        durationMs: 3,
        usage: { ...USAGE, reasoning_tokens: 7 },
        stopReason: "stop",
        toolNames: [],
      },
    };

    expect(sampleOf([step], 5, 42).reasoningTokens).toBe(7);
    expect(sampleOf([step], 5, 42).firstByteMs).toBe(42);
    // 不传就是拿不到：不用 0 冒充
    expect(sampleOf([step], 5).firstByteMs).toBeNull();
  });

  test("折出答案、证据（去重）、hop 摘要、用量与错误", () => {
    const sample = sampleOf(
      [
        llmStep(1),
        { type: "step", step: { kind: "retrieval", round: 1, trace: traceOf(["u-1", "u-2"]) } },
        // 联网工具的步不是检索：不该混进 hop 摘要，也不该算 token
        {
          type: "step",
          step: {
            kind: "tool",
            round: 2,
            name: "web_search",
            query: "护栏",
            ok: true,
            durationMs: 2,
            evidenceIds: [],
          },
        },
        answerEvent("答 [u-1]。", ["u-1", "u-1"]),
        { type: "error", message: "收尾报错", stage: "answer" },
      ],
      123,
    );

    expect(sample.answer).toBe("答 [u-1]。");
    expect(sample.evidenceUnitIds).toStrictEqual(["u-1"]);
    expect(sample.promptTokens).toBe(10);
    expect(sample.completionTokens).toBe(4);
    expect(sample.totalMs).toBe(123);
    expect(sample.error).toBe("收尾报错");
    // 联网步只算联网：`web_search` 计一次调用，`web_fetch` 只计耗时
    expect(sample.webCalls).toBe(1);
    expect(sample.webMs).toBe(2);
    expect(sample.hops).toStrictEqual([
      {
        search: 1,
        rounds: 2,
        evidence: 2,
        durationMs: 9,
        degraded: false,
        scorer: "systemone",
      },
    ]);
  });

  test("空事件流：答案与工具名都是空的，error 不出现", () => {
    const empty = sampleOf([], 1);

    expect(empty.answer).toBe("");
    expect(empty.scriptToolNames).toStrictEqual([]);
    expect("error" in empty).toBe(false);
  });
});

describe("runTurnOf", () => {
  test("按题号/计划/轮次拼 requestId，事件折成一轮产出", async () => {
    const seen: string[] = [];
    const histories: (readonly unknown[])[] = [];
    // 让一轮真的花 50ms：计时是「现在 - 开始」，不是两个时刻相加
    const runLoop = (input: Parameters<typeof runAgentLoop>[0]): AsyncIterable<AgentLoopEvent> => {
      seen.push(input.requestId);
      histories.push(input.history);

      return (async function* () {
        await Bun.sleep(50);
        yield answerEvent("答 [u-1]。", ["u-1"]);
      })();
    };

    const sample = await runTurnOf({
      question: QUESTIONS[0] as EvalQuestion,
      plan: "SAG-1",
      round: 2,
      search: () => Promise.reject(new Error("不该调用检索")),
      openSession: failingSession() as unknown as Parameters<typeof runTurnOf>[0]["openSession"],
      runLoop,
    });
    const checkAt = performance.now();

    expect(seen).toStrictEqual(["quality-Q01-SAG-1-2"]);
    // 一轮问答不带历史（历史由上层截好传进来）
    expect(histories).toStrictEqual([[]]);
    expect(sample.answer).toBe("答 [u-1]。");
    expect(sample.evidenceUnitIds).toStrictEqual(["u-1"]);
    // 没有 codemode 调用：次数与工具名都空，不是凭空算一次
    expect(sample.codemodeCalls).toBe(0);
    expect(sample.scriptToolNames).toStrictEqual([]);
    expect(sample.totalMs).toBeGreaterThanOrEqual(50);
    expect(sample.totalMs).toBeLessThan(checkAt);
    // 假 runLoop 没碰会话：没有 message_start，首包就是拿不到
    expect(sample.firstByteMs).toBeNull();
  });

  test("format 臂名进 requestId：两排版臂同题同轮可区分，不给 format 时逐字不变", async () => {
    const seen: string[] = [];
    const runLoop = (input: Parameters<typeof runAgentLoop>[0]): AsyncIterable<AgentLoopEvent> => {
      seen.push(input.requestId);

      return (async function* () {
        yield answerEvent("答 [u-1]。", ["u-1"]);
      })();
    };

    const base = {
      question: QUESTIONS[0] as EvalQuestion,
      plan: "SAG-1" as const,
      round: 2,
      search: () => Promise.reject(new Error("不该调用检索")),
      openSession: failingSession() as unknown as Parameters<typeof runTurnOf>[0]["openSession"],
      runLoop,
    };
    await runTurnOf(base);
    await runTurnOf({ ...base, format: "current" });
    await runTurnOf({ ...base, format: "html" });

    expect(seen).toStrictEqual([
      "quality-Q01-SAG-1-2",
      "quality-Q01-SAG-1-2-current",
      "quality-Q01-SAG-1-2-html",
    ]);
  });

  test("真走会话：首个助手 message_start 给出首包延迟", async () => {
    const sample = await runTurnOf({
      question: QUESTIONS[0] as EvalQuestion,
      plan: "SAG-1",
      round: 1,
      search: () => Promise.reject(new Error("不该调用检索")),
      openSession: failingSession() as unknown as Parameters<typeof runTurnOf>[0]["openSession"],
    });

    expect(sample.firstByteMs).not.toBeNull();
    expect(sample.firstByteMs as number).toBeGreaterThanOrEqual(0);
    expect(sample.firstByteMs as number).toBeLessThanOrEqual(sample.totalMs);
    // failingSession 的 usage 不带 reasoning：总量就是 0，不是凭空算一次
    expect(sample.reasoningTokens).toBe(0);
    expect(sample.error).toBe("假的模型失败");
  });

  test("thinking 只在给了值时透传", async () => {
    const seen: Parameters<typeof runAgentLoop>[0][] = [];
    const runLoop = (input: Parameters<typeof runAgentLoop>[0]): AsyncIterable<AgentLoopEvent> => {
      seen.push(input);

      return (async function* () {
        yield answerEvent("答 [u-1]。", ["u-1"]);
      })();
    };

    const base = {
      question: QUESTIONS[0] as EvalQuestion,
      plan: "SAG-1" as const,
      round: 1,
      search: () => Promise.reject(new Error("不该调用检索")),
      openSession: failingSession() as unknown as Parameters<typeof runTurnOf>[0]["openSession"],
      runLoop,
    };
    await runTurnOf(base);
    await runTurnOf({ ...base, thinking: "high" });

    expect(Object.hasOwn(seen[0] as object, "thinking")).toBe(false);
    expect(seen[1]?.thinking).toBe("high");
  });
});

describe("judgeClientOf", () => {
  const tuning = { timeoutMs: 1_000, maxRetries: 1, sessionHeader: "x-opencode-session" };

  test("缺 baseUrl 或 key：按既有口径判「没配」并报明确文案", () => {
    expect(() => judgeClientOf({}, tuning)).toThrow(/没有配置 LLM/);
    expect(() => judgeClientOf({ baseUrl: "https://api.example.com" }, tuning)).toThrow(
      /没有配置 LLM/,
    );
  });

  test("端点与 key 齐了才建客户端，缺模型时用缺省型号", () => {
    const client = judgeClientOf({ baseUrl: "https://api.example.com", apiKey: "k" }, tuning);
    const named = judgeClientOf(
      { baseUrl: "https://api.example.com", apiKey: "k", model: "custom" },
      tuning,
    );

    expect(client.model).toBe("deepseek-flash");
    expect(named.model).toBe("custom");
  });
});

describe("collectOf", () => {
  const bundles: { name: string; bundle: unknown }[] = [];
  const deps = () => ({
    questions: QUESTIONS,
    repeats: 2,
    seed: 7,
    createdAt: "2026-12-10T17:13:00.000+08:00",
    runTurn: ({ plan, round }: { question: EvalQuestion; plan: string; round: number }) => {
      const answer =
        plan === "SAG-1"
          ? `深层 [u-1]。补充一句没有引用。`
          : round === 2
            ? `浅层 [u-2]。编一个 [u-9]。`
            : `浅层 [u-2]。`;
      const evidence = plan === "SAG-1" ? ["u-1"] : ["u-2"];

      return Promise.resolve(sampleOfDefault({ answer, evidenceUnitIds: evidence }));
    },
    judge: (bundle: { questionId: string; round: number }) =>
      bundle.questionId === "Q01" && bundle.round === 1
        ? Promise.resolve<PairJudgement>({
            verdict: null,
            error: "缺轴",
            promptTokens: 0,
            completionTokens: 0,
          })
        : Promise.resolve<PairJudgement>({
            verdict: VERDICT,
            promptTokens: 11,
            completionTokens: 5,
          }),
    excerptsOf: (citedIds: readonly string[]) =>
      citedIds.map((unitId) => ({ unitId, text: `正文-${unitId}` })),
    writeBundle: (name: string, text: string) => {
      bundles.push({ name, bundle: JSON.parse(text) as unknown });

      return Promise.resolve();
    },
  });

  test("每题每轮跑两个计划，judge 判废不中断", async () => {
    bundles.length = 0;
    const file = await collectOf(deps());

    expect(file.runs).toHaveLength(8);
    expect(file.pairs).toHaveLength(4);
    expect(file.pairs[0]?.verdict).toBeNull();
    expect(file.pairs[0]?.judgeFailed).toBe(true);
    expect(file.pairs[0]?.judgeError).toBe("缺轴");
    expect(file.pairs[1]?.verdict?.winner).toBe("jia");
    expect(file.pairs[1]?.promptTokens).toBe(11);
    // 有结论的那一轮不带 judgeError；判废的那一轮才是 judgeFailed
    expect(file.pairs[1]?.judgeFailed).toBe(false);
    expect("judgeError" in (file.pairs[1] ?? {})).toBe(false);
    // 这一套样本都没报错：error 这个键不该出现
    expect(file.runs.every((run) => !("error" in run))).toBe(true);
    expect(file.seed).toBe(7);
    expect(file.createdAt).toBe("2026-12-10T17:13:00.000+08:00");
    expect(bundles.map((entry) => entry.name)).toStrictEqual([
      "bundle-Q01-1.json",
      "bundle-Q01-2.json",
      "bundle-Q02-1.json",
      "bundle-Q02-2.json",
    ]);
  });

  test("落盘记录带引用、硬闸结果与未引用句数", async () => {
    const file = await collectOf(deps());
    const deep = file.runs.find(
      (run) => run.plan === "SAG-1" && run.questionId === "Q01" && run.round === 1,
    );
    const shallow = file.runs.find(
      (run) => run.plan === "shallow-2" && run.questionId === "Q01" && run.round === 2,
    );

    expect(deep?.plan).toBe("SAG-1");
    expect(deep?.citedUnitIds).toStrictEqual(["u-1"]);
    expect(deep?.uncitedSentences).toBe(1);
    expect(deep?.hardCheckFailed).toBe(false);
    expect(shallow?.plan).toBe("shallow-2");
    expect(shallow?.hallucinated).toStrictEqual(["u-9"]);
    expect(shallow?.hardCheckFailed).toBe(true);
  });

  test("先跑哪一侧跟着解盲顺序掷，避免后跑者恒吃热缓存", async () => {
    const file = await collectOf(deps());
    for (const pair of file.pairs) {
      const mine = file.runs.filter(
        (run) => run.questionId === pair.questionId && run.round === pair.round,
      );

      expect(mine[0]?.plan).toBe(pair.jiaPlan);
      expect(mine[1]?.plan).toBe(pair.yiPlan);
    }
  });

  test("盲评材料不含计划名，引用正文按 cited 给", async () => {
    bundles.length = 0;
    await collectOf(deps());
    const text = JSON.stringify(bundles[0]?.bundle);

    expect(text).not.toContain("SAG-1");
    expect(text).not.toContain("shallow-2");
    expect(text).toContain("正文-u-1");
  });

  test("盲评材料的两侧按解盲顺序摆位：甲就是 jiaPlan 那一份答案", async () => {
    bundles.length = 0;
    const file = await collectOf(deps());
    for (const pair of file.pairs) {
      const entry = bundles.find(
        (item) => item.name === `bundle-${pair.questionId}-${String(pair.round)}.json`,
      );
      const bundle = entry?.bundle as { jia: { answer: string }; yi: { answer: string } };
      const prefix = pair.jiaPlan === "SAG-1" ? "深层" : "浅层";

      expect(bundle.jia.answer.startsWith(prefix)).toBe(true);
      expect(bundle.yi.answer.startsWith(prefix === "深层" ? "浅层" : "深层")).toBe(true);
    }
  });
});

describe("collectReal", () => {
  test("没有证据评判器的 key → 直接报错，不开库", async () => {
    const closed: string[] = [];

    await expect(
      collectReal(
        {
          questions: [],
          repeats: 1,
          seed: 1,
          dir: mkdtempSync(join(tmpdir(), "quality-ab-")),
          createdAt: "2026-12-10T17:13:00.000+08:00",
        },
        realDepsOf(closed, { searchJudge: () => null }),
      ),
    ).rejects.toThrow(/api_key/);
    expect(closed).toStrictEqual([]);
  });

  test("空题单：跑完即关库与索引库", async () => {
    const closed: string[] = [];
    const file = await collectReal(
      {
        questions: [],
        repeats: 2,
        seed: 3,
        dir: mkdtempSync(join(tmpdir(), "quality-ab-")),
        createdAt: "2026-12-10T17:13:00.000+08:00",
      },
      realDepsOf(closed),
    );

    expect(file).toStrictEqual({
      createdAt: "2026-12-10T17:13:00.000+08:00",
      seed: 3,
      repeats: 2,
      runs: [],
      pairs: [],
    });
    expect(closed).toStrictEqual(["store", "db"]);
  });

  test("一轮问答报错也照常写材料与评判", async () => {
    const closed: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), "quality-ab-"));
    const file = await collectReal(
      {
        questions: QUESTIONS.slice(0, 1),
        repeats: 1,
        seed: 3,
        dir,
        createdAt: "2026-12-10T17:13:00.000+08:00",
      },
      realDepsOf(closed),
    );

    expect(file.runs).toHaveLength(2);
    expect(file.runs.every((run) => run.error === "假的模型失败")).toBe(true);
    expect(file.pairs[0]?.verdict?.winner).toBe("jia");
    expect(existsSync(join(dir, "bundle-Q01-1.json"))).toBe(true);
  });

  test("索引按书去重：同一本书只重建一次索引", async () => {
    const closed: string[] = [];
    const synced: string[] = [];
    const sync = ((
      _store: unknown,
      _db: unknown,
      bookId: string,
    ): Promise<{ rebuilt: boolean; documents: number }> => {
      synced.push(bookId);

      return Promise.resolve({ rebuilt: false, documents: 0 });
    }) as unknown as RealDeps["sync"];

    await collectReal(
      {
        questions: QUESTIONS,
        repeats: 1,
        seed: 1,
        dir: mkdtempSync(join(tmpdir(), "quality-ab-")),
        createdAt: "2026-12-10T17:13:00.000+08:00",
      },
      realDepsOf(closed, { sync }),
    );

    // 两道题同属 b-1：建一次就够
    expect(synced).toStrictEqual(["b-1"]);
  });
});

describe("main", () => {
  const now = () => new Date("2026-12-10T09:13:00.000Z");

  test("不带 --go：只打印花费与题单，不调用 collect", async () => {
    const lines: string[] = [];
    let collectCalls = 0;
    const code = await main([], {
      write: (text) => lines.push(text),
      writeError: () => undefined,
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => {
        collectCalls += 1;

        return Promise.resolve({} as RunsFile);
      },
      collectModes: () => Promise.reject(new Error("不该调用")),
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(code).toBe(0);
    expect(collectCalls).toBe(0);
    const text = lines.join("");
    expect(text).toContain("2 题 × 2 计划 × 3 轮问答");
    expect(text).toContain("Q01 [fact] 问题一？");
    expect(text).toContain("没有跑");
  });

  test("--repeat 2 反映在花费提示里", async () => {
    const lines: string[] = [];
    await main(["--repeat", "2"], {
      write: (text) => lines.push(text),
      writeError: () => undefined,
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.resolve({} as RunsFile),
      collectModes: () => Promise.reject(new Error("不该调用")),
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(lines.join("")).toContain("2 题 × 2 计划 × 2 轮问答");
  });

  test("非法 --repeat → 退出码 2，不读题单", async () => {
    const errors: string[] = [];
    let loaded = 0;
    const code = await main(["--repeat", "0"], {
      write: () => undefined,
      writeError: (text) => errors.push(text),
      loadQuestions: () => {
        loaded += 1;

        return Promise.resolve(QUESTIONS);
      },
      collect: () => Promise.resolve({} as RunsFile),
      collectModes: () => Promise.reject(new Error("不该调用")),
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(code).toBe(2);
    expect(loaded).toBe(0);
    expect(errors.join("")).toContain("≥1");
  });

  test("--go：写 runs.json 并打印结论", async () => {
    const lines: string[] = [];
    const errs: string[] = [];
    const written: { path: string; text: string }[] = [];
    const file: RunsFile = {
      createdAt: "2026-12-10T17:13:00.000+08:00",
      seed: 99,
      repeats: 3,
      runs: [],
      pairs: [],
    };
    const code = await main(["--go", "--seed", "42"], {
      write: (text) => lines.push(text),
      writeError: (text) => errs.push(text),
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: (request) => {
        expect(request.repeats).toBe(3);
        expect(request.dir).toBe("reports/plan-ab-blind/2026-12-10T17-13-00");
        expect(request.seed).toBe(42);

        return Promise.resolve({ ...file, seed: request.seed });
      },
      collectModes: () => Promise.reject(new Error("不该调用")),
      writeFile: (path, text) => {
        written.push({ path, text });

        return Promise.resolve();
      },
      now,
    });

    expect(errs).toStrictEqual([]);
    expect(code).toBe(0);
    expect(written[0]?.path).toBe("reports/plan-ab-blind/2026-12-10T17-13-00/runs.json");
    expect(JSON.parse(written[0]?.text ?? "null")).toMatchObject({ seed: 42 });
    expect(lines.join("")).toContain("无显著差异");
    expect(lines.join("")).toContain("随机种子：42");
    expect(lines.join("")).toContain(
      "落盘：reports/plan-ab-blind/2026-12-10T17-13-00/runs.json（盲评材料 bundle-<题>-<轮>.json 同目录）",
    );
  });

  test("--go 不给 --seed：掷一个 0..2^31-1 的整数种子，且两次不同", async () => {
    const seeded: (number | undefined)[] = [];
    const runOnce = async (): Promise<number> =>
      await main(["--go"], {
        write: () => undefined,
        writeError: () => undefined,
        loadQuestions: () => Promise.resolve(QUESTIONS),
        collect: (request) => {
          seeded.push(request.seed);

          return Promise.resolve({
            createdAt: "2026-12-10T17:13:00.000+08:00",
            seed: request.seed,
            repeats: request.repeats,
            runs: [],
            pairs: [],
          });
        },
        collectModes: () => Promise.reject(new Error("不该调用")),
        writeFile: () => Promise.resolve(),
        now,
      });

    expect(await runOnce()).toBe(0);
    expect(await runOnce()).toBe(0);
    for (const seed of seeded) {
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThanOrEqual(2_147_483_647);
    }

    // 缺省是 Math.floor(Math.random() * 2^31)：两次撞上的概率是 1/2^31
    expect(seeded[0]).not.toBe(seeded[1]);
  });

  test("--go 真跑失败 → 退出码 1 并给出原因", async () => {
    const errors: string[] = [];
    const code = await main(["--go"], {
      write: () => undefined,
      writeError: (text) => errors.push(text),
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("缺 key")),
      collectModes: () => Promise.reject(new Error("不该调用")),
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(code).toBe(1);
    expect(errors.join("")).toContain("缺 key");
  });

  test("defaultMainDeps 的题单读取读真文件", async () => {
    const questions = await defaultMainDeps().loadQuestions();

    expect(questions.length).toBeGreaterThan(0);
    expect(readFileSync("scripts/eval/retrieval-questions.json", "utf8")).toContain(
      questions[0]?.id ?? "",
    );
  });

  test("defaultMainDeps 的 now 给 Date", () => {
    expect(defaultMainDeps().now()).toBeInstanceOf(Date);
  });

  test("--modes 不带 --go：打模式花费提示", async () => {
    const lines: string[] = [];
    const code = await main(["--modes"], {
      write: (text) => lines.push(text),
      writeError: () => undefined,
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: () => Promise.reject(new Error("不该调用")),
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(code).toBe(0);
    expect(lines.join("")).toContain("2 题 × 2 模式（on / only）× 3 轮问答");
    expect(lines.join("")).toContain("计划 SAG-1");
  });

  test("--modes --go：写两份 runs 与 report.md，打印推荐", async () => {
    const lines: string[] = [];
    const written: { path: string; text: string }[] = [];
    const runs: ModeRuns = {
      on: modeFileOf("on"),
      only: modeFileOf("only"),
    };
    const code = await main(["--modes", "--go", "--seed", "42"], {
      write: (text) => lines.push(text),
      writeError: () => undefined,
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: (request) => {
        expect(request.dir).toBe(`${MODE_REPORTS_ROOT}/2026-12-10T17-13-00`);
        expect(request.repeats).toBe(3);

        return Promise.resolve(runs);
      },
      writeFile: (path, text) => {
        written.push({ path, text });

        return Promise.resolve();
      },
      now,
    });

    expect(code).toBe(0);
    expect(written.map((entry) => entry.path)).toStrictEqual([
      `${MODE_REPORTS_ROOT}/2026-12-10T17-13-00/runs-on.json`,
      `${MODE_REPORTS_ROOT}/2026-12-10T17-13-00/runs-only.json`,
      `${MODE_REPORTS_ROOT}/2026-12-10T17-13-00/report.md`,
    ]);
    expect(JSON.parse(written[0]?.text ?? "null")).toMatchObject({ mode: "on" });
    expect(JSON.parse(written[1]?.text ?? "null")).toMatchObject({ mode: "only" });
    expect(written[2]?.text).toContain("建议缺省用");
    expect(lines.join("")).toContain("# codemode.mode 对照");
    expect(lines.join("")).toContain("随机种子：42");
    expect(lines.join("")).toContain(
      `落盘：${MODE_REPORTS_ROOT}/2026-12-10T17-13-00/runs-on.json / runs-only.json / report.md（盲评材料 bundle-<题>-<轮>.json 同目录）`,
    );
  });

  test("--modes --go 真跑失败 → 退出码 1 并给出原因", async () => {
    const errors: string[] = [];
    const code = await main(["--modes", "--go"], {
      write: () => undefined,
      writeError: (text) => errors.push(text),
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: () => Promise.reject(new Error("缺 key")),
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(code).toBe(1);
    expect(errors.join("")).toBe("缺 key\n");
  });
});

/** 模式对照的空 runs：只用于入口用例的文案与落盘断言。 */
function modeFileOf(mode: "on" | "only"): ModeRuns["on"] {
  return {
    createdAt: "2026-12-10T17:13:00.000+08:00",
    seed: 42,
    repeats: 1,
    plan: "SAG-1",
    mode,
    runs: [],
    pairs: [],
  };
}

/** `--format` 轴的花费提示、主入口分支与渲染耗时测算。 */
describe("main --format", () => {
  const now = () => new Date("2026-12-16T03:45:00.000Z");

  test("不带 --go：打排版对照花费提示，不调 collect", async () => {
    const lines: string[] = [];
    let called = 0;
    const code = await main(["--format", "current,html"], {
      write: (text) => lines.push(text),
      writeError: () => undefined,
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: () => Promise.reject(new Error("不该调用")),
      collectThinkings: () => Promise.reject(new Error("不该调用")),
      collectSearch: () => Promise.reject(new Error("不该调用")),
      collectFormats: () => {
        called += 1;

        return Promise.reject(new Error("不该调用"));
      },
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(code).toBe(0);
    expect(called).toBe(0);
    expect(lines.join("")).toContain("2 题 × 2 臂（current / html）× 3 轮问答");
    expect(lines.join("")).toContain("声明核验");
  });

  test("--format --go：写两份 runs / report.md / viewer.html 并打印路径", async () => {
    const lines: string[] = [];
    const written: { path: string; text: string }[] = [];
    const runs = {
      current: {
        createdAt: "2026-12-16T11:45:00.000+08:00",
        seed: 42,
        repeats: 1,
        plan: "SAG-1",
        format: "current",
        runs: [],
        pairs: [],
      },
      html: {
        createdAt: "2026-12-16T11:45:00.000+08:00",
        seed: 42,
        repeats: 1,
        plan: "SAG-1",
        format: "html",
        runs: [],
        pairs: [],
      },
    } satisfies FormatRuns;
    const code = await main(["--format", "current,html", "--go", "--seed", "42"], {
      write: (text) => lines.push(text),
      writeError: () => undefined,
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: () => Promise.reject(new Error("不该调用")),
      collectThinkings: () => Promise.reject(new Error("不该调用")),
      collectSearch: () => Promise.reject(new Error("不该调用")),
      collectFormats: (request) => {
        expect(request.formats).toStrictEqual(["current", "html"]);
        expect(request.dir).toBe(`${FORMAT_REPORTS_ROOT}/2026-12-16T11-45-00`);

        return Promise.resolve(runs);
      },
      writeFile: (path, text) => {
        written.push({ path, text });

        return Promise.resolve();
      },
      now,
    });

    expect(code).toBe(0);
    expect(written.map((entry) => entry.path)).toStrictEqual([
      "reports/format-ab/2026-12-16T11-45-00/runs-current.json",
      "reports/format-ab/2026-12-16T11-45-00/runs-html.json",
      "reports/format-ab/2026-12-16T11-45-00/report.md",
      "reports/format-ab/2026-12-16T11-45-00/viewer.html",
    ]);
    expect(lines.join("")).toContain(
      "人工查看：直接用浏览器打开 reports/format-ab/2026-12-16T11-45-00/viewer.html",
    );
    expect(lines.join("")).toContain("R1 ");
    expect(lines.join("")).toContain(
      "落盘：reports/format-ab/2026-12-16T11-45-00/runs-current.json / runs-html.json / report.md / viewer.html（盲评材料 bundle-<题>-<轮>.json 同目录）",
    );
    expect(lines.join("")).toContain("随机种子：42");
    expect(JSON.parse(written[0]?.text ?? "null")).toMatchObject({
      format: "current",
      seed: 42,
    });
    expect(JSON.parse(written[1]?.text ?? "null")).toMatchObject({
      format: "html",
      seed: 42,
    });
    expect(written[0]?.text.endsWith("\n")).toBe(true);
    expect(written[2]?.text).toContain("# 排版约定对照");
    expect(written[2]?.text.endsWith("\n")).toBe(true);
  });

  test("formatCostHintOf：题数 × 2 臂 × 轮数 + 盲评 + 声明核验", () => {
    const hint = formatCostHintOf(10, 3, ["current", "html"]);

    expect(hint).toContain("10 题 × 2 臂（current / html）× 3 轮问答 = 60 轮真实问答");
    expect(hint).toContain("30 次五轴盲评");
    expect(hint).toContain("60 次声明核验");
    expect(hint).toContain("计划 SAG-1");
  });
});

describe("formatCostHintOf 与渲染耗时口径", () => {
  test("花费提示列出即时回忆两段调用与视觉探测", () => {
    const hint = formatCostHintOf(10, 3, ["current", "html"]);

    expect(hint).toContain("120 次即时回忆调用");
    expect(hint).toContain("1 次视觉探测");
  });
});

describe("modeCostHintOf", () => {
  test("写清题数 × 2 模式 × 轮数、盲评次数与计划", () => {
    const hint = modeCostHintOf(10, 1);

    expect(hint).toContain("10 题 × 2 模式（on / only）× 1 轮问答");
    expect(hint).toContain("20 轮真实问答 + 10 次跨模式盲评");
    expect(hint).toContain("计划 SAG-1");
  });

  test("轮数按乘算进去，不是除进去", () => {
    const hint = modeCostHintOf(10, 3);

    expect(hint).toContain("10 题 × 2 模式（on / only）× 3 轮问答");
    expect(hint).toContain("60 轮真实问答 + 30 次跨模式盲评");
  });
});

describe("thinkingCostHintOf", () => {
  test("写清题数 × 2 档 × 轮数、盲评次数与计划", () => {
    const hint = thinkingCostHintOf(10, 1, ["off", "low"]);

    expect(hint).toContain("10 题 × 2 档（off / low）× 1 轮问答");
    expect(hint).toContain("20 轮真实问答 + 10 次跨档位盲评");
    expect(hint).toContain("计划 SAG-1");
  });

  test("档位名按传入顺序写进去", () => {
    expect(thinkingCostHintOf(10, 3, ["off", "high"])).toContain(
      "10 题 × 2 档（off / high）× 3 轮问答",
    );
  });

  test("轮数按乘算：3 轮问答与盲评次数都是乘出来的", () => {
    const hint = thinkingCostHintOf(10, 3, ["off", "high"]);

    expect(hint).toContain("60 轮真实问答 + 30 次跨档位盲评");
  });
});

/** 档位对照的空 runs：只用于入口用例的文案与落盘断言。 */
function thinkingFileOf(thinking: "off" | "low"): ThinkingRuns["left"] {
  return {
    createdAt: "2026-12-10T17:13:00.000+08:00",
    seed: 42,
    repeats: 1,
    plan: "SAG-1",
    thinking,
    runs: [],
    pairs: [],
  };
}

describe("main --thinking", () => {
  const now = () => new Date("2026-12-10T09:13:00.000Z");

  test("不带 --go：打档位花费提示，不调 collect", async () => {
    const lines: string[] = [];
    const code = await main(["--thinking", "off,low"], {
      write: (text) => lines.push(text),
      writeError: () => undefined,
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: () => Promise.reject(new Error("不该调用")),
      collectThinkings: () => Promise.reject(new Error("不该调用")),
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(code).toBe(0);
    expect(lines.join("")).toContain("2 题 × 2 档（off / low）× 3 轮问答");
    expect(lines.join("")).toContain("计划 SAG-1");
  });

  test("--go：写两份 runs-<档位>.json 与 report.md，打印推荐", async () => {
    const lines: string[] = [];
    const written: { path: string; text: string }[] = [];
    const code = await main(["--thinking", "off,low", "--repeat", "1", "--go"], {
      write: (text) => lines.push(text),
      writeError: () => undefined,
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: () => Promise.reject(new Error("不该调用")),
      collectThinkings: (request) => {
        expect(request.levels).toStrictEqual(["off", "low"]);
        expect(request.repeats).toBe(1);
        expect(request.dir).toBe(`${THINKING_REPORTS_ROOT}/2026-12-10T17-13-00`);

        return Promise.resolve({
          left: thinkingFileOf("off"),
          right: thinkingFileOf("low"),
        });
      },
      writeFile: (path, text) => {
        written.push({ path, text });

        return Promise.resolve();
      },
      now,
    });

    expect(code).toBe(0);
    expect(written.map((entry) => entry.path)).toStrictEqual([
      `${THINKING_REPORTS_ROOT}/2026-12-10T17-13-00/runs-off.json`,
      `${THINKING_REPORTS_ROOT}/2026-12-10T17-13-00/runs-low.json`,
      `${THINKING_REPORTS_ROOT}/2026-12-10T17-13-00/report.md`,
    ]);
    expect(JSON.parse(written[0]?.text ?? "null")).toMatchObject({ thinking: "off" });
    expect(JSON.parse(written[1]?.text ?? "null")).toMatchObject({ thinking: "low" });
    expect(written[2]?.text).toContain("建议缺省用");
    expect(lines.join("")).toContain("# 思考档位对照（off vs low，计划 SAG-1）");
    expect(lines.join("")).toContain("随机种子：");
    expect(lines.join("")).toContain(
      "落盘：reports/thinking-levels/2026-12-10T17-13-00/runs-off.json / runs-low.json / report.md（盲评材料 bundle-<题>-<轮>.json 同目录）",
    );
  });

  test("--thinking 真跑失败 → 退出码 1 并给出原因", async () => {
    const errors: string[] = [];
    const code = await main(["--thinking", "off,low", "--go"], {
      write: () => undefined,
      writeError: (text) => errors.push(text),
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: () => Promise.reject(new Error("不该调用")),
      collectThinkings: () => Promise.reject(new Error("缺 key")),
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(code).toBe(1);
    expect(errors.join("")).toBe("缺 key\n");
  });
});

describe("withCodemodeCodes", () => {
  function openerOf(
    listeners: ((event: { type: string; message?: LoopMessage }) => void)[],
  ): () => Promise<LoopSession> {
    return async (): Promise<LoopSession> => ({
      subscribe(listener) {
        listeners.push(listener);

        return () => undefined;
      },
      prompt: () => Promise.resolve(),
      abort: () => Promise.resolve(),
      dispose: () => undefined,
      getActiveToolNames: () => [],
      getThinkingLevel: () => "off",
    });
  }

  test("只收 codemode 脚本；非 codemode 的工具调用不算", async () => {
    const codes: string[] = [];
    const listeners: ((event: { type: string; message?: LoopMessage }) => void)[] = [];
    const open = openerOf(listeners);
    const wrapped = withCodemodeCodes(open as OpenLoopSession, codes);
    await wrapped({ tools: [], systemPrompt: "", requestId: "c-1", thinking: "off" });

    const content = [
      {
        type: "toolCall",
        name: "codemode",
        arguments: { code: "await tools.sag_search({}); await tools.sag_search({});" },
      },
      { type: "toolCall", name: "sag_search", arguments: {} },
      // 取不到 code 也算一次调用，只是没有工具名
      { type: "toolCall", name: "codemode", arguments: {} },
      // 名字叫 codemode 的正文块不是工具调用：只认 toolCall
      { type: "text", text: "await tools.web_search({});", name: "codemode" },
      // 连 arguments 都没有：也不能炸
      { type: "toolCall", name: "codemode" },
    ] as unknown as readonly LoopContentBlock[];
    for (const listener of listeners) {
      // 早于 message_end 的事件不算
      listener({ type: "message_start", message: { role: "assistant", content } });
      // 用户消息不算
      listener({ type: "message_end", message: { role: "user", content } });
      // 只有 message_end 的助手消息才算
      listener({ type: "message_end", message: { role: "assistant", content } });
      // 没有 message 的 message_end 不算（也不该炸）
      listener({ type: "message_end" });
    }

    expect(codes).toStrictEqual([
      "await tools.sag_search({}); await tools.sag_search({});",
      "",
      "",
    ]);
    expect(scriptUsageOf(codes)).toStrictEqual({
      codemodeCalls: 3,
      scriptToolNames: ["sag_search", "sag_search"],
    });
  });

  test("probe 只记首个助手 message_start；用户消息、无 message 与非 end 事件不算", async () => {
    const codes: string[] = [];
    const listeners: ((event: { type: string; message?: LoopMessage }) => void)[] = [];
    const open = openerOf(listeners);
    const probe: { firstAssistantAt: number | null } = { firstAssistantAt: null };
    const wrapped = withCodemodeCodes(open as OpenLoopSession, codes, probe);
    await wrapped({ tools: [], systemPrompt: "", requestId: "c-probe", thinking: "off" });
    const listener = listeners[0] as (event: { type: string; message?: LoopMessage }) => void;
    listener({ type: "message_start", message: { role: "user", content: [] } });
    expect(probe.firstAssistantAt).toBeNull();
    listener({ type: "message_start" });
    expect(probe.firstAssistantAt).toBeNull();
    listener({
      type: "message_update",
      message: {
        role: "assistant",
        content: [
          { type: "toolCall", name: "codemode", arguments: { code: "x" } },
        ] as unknown as readonly LoopContentBlock[],
      },
    });
    expect(codes).toStrictEqual([]);
    listener({ type: "message_start", message: { role: "assistant", content: [] } });
    expect(probe.firstAssistantAt).not.toBeNull();

    const already: { firstAssistantAt: number | null } = { firstAssistantAt: 1 };
    const wrapped2 = withCodemodeCodes(open as OpenLoopSession, codes, already);
    await wrapped2({ tools: [], systemPrompt: "", requestId: "c-probe-2", thinking: "off" });
    const listener2 = listeners[1] as (event: { type: string; message?: LoopMessage }) => void;
    listener2({ type: "message_start", message: { role: "assistant", content: [] } });
    expect(already.firstAssistantAt).toBe(1);
  });
});

describe("collectModesReal", () => {
  test("同一批题按两个模式各跑一轮，模式与系统提示都传给会话装配", async () => {
    const closed: string[] = [];
    const modes: (string | undefined)[] = [];
    const prompts: { readonly mode: string | undefined; readonly text: string }[] = [];
    const dir = mkdtempSync(join(tmpdir(), "quality-ab-modes-"));
    const deps = realDepsOf(closed, {
      openSession: (async (request, options) => {
        modes.push(options?.mode);
        prompts.push({ mode: options?.mode, text: request.systemPrompt });

        return failingSession()({ tools: [] });
      }) as RealDeps["openSession"],
    });
    const runs = await collectModesReal(
      {
        questions: QUESTIONS.slice(0, 1),
        repeats: 1,
        seed: 3,
        dir,
        createdAt: "2026-12-10T17:13:00.000+08:00",
      },
      deps,
    );

    expect(runs.on.plan).toBe("SAG-1");
    expect(runs.on.runs).toHaveLength(1);
    expect(runs.only.runs).toHaveLength(1);
    // 模型报错也照常落盘：error 跟着样本一起下来
    expect(runs.on.runs[0]?.error).toBe("假的模型失败");
    expect(new Set(modes)).toStrictEqual(new Set(["on", "only"]));
    // 系统提示按模式换（spec 12-13T07-35）：only 逐字沿用生产文案，on 是模式专属那份
    const promptOf = (mode: string): string =>
      prompts.find((entry) => entry.mode === mode)?.text ?? "没跑到这个模式";

    expect(promptOf("only")).toBe(systemPromptFor("SAG-1"));
    expect(promptOf("on")).not.toBe(promptOf("only"));
    expect(existsSync(join(dir, "bundle-Q01-1.json"))).toBe(true);
    expect(closed).toStrictEqual(["store", "db"]);
  });
});

describe("collectThinkingsReal", () => {
  test("同一批题按两个档位各跑一轮，档位透传给会话装配", async () => {
    const closed: string[] = [];
    const thinkings: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), "quality-ab-thinking-"));
    const deps = realDepsOf(closed, {
      openSession: ((request) => {
        thinkings.push(request.thinking);

        return failingSession()({ tools: [] });
      }) as RealDeps["openSession"],
    });
    const runs = await collectThinkingsReal(
      {
        questions: QUESTIONS.slice(0, 1),
        levels: ["off", "low"],
        repeats: 1,
        seed: 3,
        dir,
        createdAt: "2026-12-10T17:13:00.000+08:00",
      },
      deps,
    );

    expect(runs.left.plan).toBe("SAG-1");
    expect(runs.left.thinking).toBe("off");
    expect(runs.right.thinking).toBe("low");
    expect(runs.left.runs).toHaveLength(1);
    expect(runs.right.runs).toHaveLength(1);
    expect(runs.left.runs[0]?.error).toBe("假的模型失败");
    expect(runs.right.runs[0]?.error).toBe("假的模型失败");
    expect(new Set(thinkings)).toStrictEqual(new Set(["off", "low"]));
    expect(existsSync(join(dir, "bundle-Q01-1.json"))).toBe(true);
    expect(closed).toStrictEqual(["store", "db"]);
  });
});

describe("collectFormatsReal", () => {
  test("同一批题按两个臂各跑一轮，排版系统提示传给会话装配", async () => {
    const closed: string[] = [];
    const prompts: string[] = [];
    const requests: LlmRequest[] = [];
    const dir = mkdtempSync(join(tmpdir(), "quality-ab-format-"));
    const deps = realDepsOf(closed, {
      openSession: (async (request) => {
        prompts.push(request.systemPrompt);

        return failingSession()({ tools: [] });
      }) as RealDeps["openSession"],
      llm: () => ({
        complete: (request) => {
          requests.push(request);

          return Promise.resolve(okResult(VERDICT));
        },
      }),
    });
    const runs = await collectFormatsReal(
      {
        questions: QUESTIONS.slice(0, 1),
        formats: ["current", "html"],
        repeats: 1,
        seed: 3,
        dir,
        createdAt: "2026-12-16T11:45:00.000+08:00",
      },
      deps,
    );

    expect(runs.current.plan).toBe("SAG-1");
    expect(runs.current.runs).toHaveLength(1);
    expect(runs.html.runs).toHaveLength(1);
    expect(runs.current.runs[0]?.error).toBe("假的模型失败");
    expect(runs.html.runs[0]?.error).toBe("假的模型失败");
    expect(new Set(prompts)).toStrictEqual(
      new Set([formatSystemPromptOf("current"), formatSystemPromptOf("html")]),
    );
    expect(prompts).toContain(formatSystemPromptOf("current"));
    expect(prompts).toContain(formatSystemPromptOf("html"));
    expect(runs.html.runs[0]?.renderMs).toBe(3);
    expect(runs.current.blindInput).toBe("vision");
    expect(existsSync(join(dir, "bundle-Q01-1.json"))).toBe(true);
    expect(existsSync(join(dir, "bundle-Q01-1-jia.txt"))).toBe(true);
    expect(existsSync(join(dir, "bundle-Q01-1-yi.txt"))).toBe(true);
    expect(runs.current.conclusions?.map((verdict) => verdict.rubric)).toStrictEqual([
      "R1",
      "R2",
      "R3",
      "R4",
      "R5",
    ]);
    expect(
      requests
        .map((request) => request.requestId)
        .filter((requestId) => requestId?.startsWith("format-claim-"))
        .sort(),
    ).toStrictEqual(["format-claim-Q01-current-1", "format-claim-Q01-html-1"]);
    expect(closed).toStrictEqual(["renderer", "store", "db"]);
  });

  test("浏览器渲染失败直接抛错终止整轮，不静默回退，且关闭渲染器与库", async () => {
    const closed: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), "quality-ab-render-fail-"));
    const deps = realDepsOf(closed, {
      openSession: (async () => failingSession()({ tools: [] })) as RealDeps["openSession"],
      openRenderer: () =>
        Promise.resolve({
          render: () => Promise.reject(new Error("渲染失败")),
          close: () => {
            closed.push("renderer");
          },
        }),
    });

    await expect(
      collectFormatsReal(
        {
          questions: QUESTIONS.slice(0, 1),
          formats: ["current", "html"],
          repeats: 1,
          seed: 3,
          dir,
          createdAt: "2026-12-16T11:45:00.000+08:00",
        },
        deps,
      ),
    ).rejects.toThrow("渲染失败");
    expect(closed).toStrictEqual(["renderer", "store", "db"]);
    expect(existsSync(join(dir, "bundle-Q01-1.json"))).toBe(false);
  });
});

describe("sampleOf 的联网计数", () => {
  test("web_fetch 只计耗时；没跑出 trace 的 sag_search 不进联网耗时", () => {
    const sample = sampleOf(
      [
        {
          type: "step",
          step: {
            kind: "tool",
            round: 1,
            name: "sag_search",
            query: "缺参数",
            ok: false,
            durationMs: 7,
            evidenceIds: [],
            error: "queries 为空",
          },
        },
        {
          type: "step",
          step: {
            kind: "tool",
            round: 1,
            name: "web_fetch",
            query: "https://example.com",
            ok: true,
            durationMs: 30,
            evidenceIds: [],
          },
        },
      ],
      1,
    );

    expect(sample.webCalls).toBe(0);
    expect(sample.webMs).toBe(30);
  });
});

describe("searchCostHintOf", () => {
  test("写清题数 × 2 臂 × 轮数、盲评与标注次数", () => {
    const hint = searchCostHintOf(10, 1);

    expect(hint).toContain("10 题 × 2 臂（baseline / forced）× 1 轮问答");
    expect(hint).toContain("20 轮真实问答 + 10 次跨臂盲评 + 20 次溯源标注");
    expect(hint).toContain("计划 SAG-1");
  });

  test("轮数按乘算：3 轮问答、盲评与标注都是乘出来的", () => {
    const hint = searchCostHintOf(10, 3);

    expect(hint).toContain("10 题 × 2 臂（baseline / forced）× 3 轮问答");
    expect(hint).toContain("60 轮真实问答 + 30 次跨臂盲评 + 60 次溯源标注");
  });
});

describe("collectSearchReal", () => {
  /** 记下每次 `prompt` 的提问文本，再走「模型报错」那条路：不碰检索、不联网。 */
  function recordingSession(prompts: string[]): RealDeps["openSession"] {
    return (async (request) => {
      const inner = await failingSession()({ tools: request.tools });

      return {
        ...inner,
        prompt: (text: string) => {
          prompts.push(text);

          return inner.prompt(text);
        },
      };
    }) as RealDeps["openSession"];
  }

  test("forced 臂的提问末尾追加强制并行指令，baseline 臂逐字等于原问题", async () => {
    const closed: string[] = [];
    const prompts: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), "quality-ab-search-"));
    const deps = realDepsOf(closed, { openSession: recordingSession(prompts) });
    const runs = await collectSearchReal(
      {
        questions: QUESTIONS.slice(0, 1),
        repeats: 1,
        seed: 3,
        dir,
        createdAt: "2026-12-13T18:18:00.000+08:00",
      },
      deps,
    );
    const order = runs.baseline.pairs[0];
    const forcedFirst = order?.jiaArm === "forced";
    const [first, second] = prompts;

    expect(runs.baseline.runs).toHaveLength(1);
    expect(runs.forced.runs).toHaveLength(1);
    expect(runs.baseline.runs[0]?.error).toBe("假的模型失败");
    expect(runs.forced.runs[0]?.error).toBe("假的模型失败");
    expect(runs.baseline.plan).toBe("SAG-1");
    expect(forcedFirst ? first : second).toBe(
      `${QUESTIONS[0]?.text ?? ""}\n\n${FORCED_SEARCH_TEXT}`,
    );
    expect(forcedFirst ? second : first).toBe(QUESTIONS[0]?.text);
    // 溯源标注拿到的是原问题，不是拼了指令的那一份
    expect(runs.baseline.runs[0]?.annotationError).toBeDefined();
    expect(existsSync(join(dir, "bundle-Q01-1.json"))).toBe(true);
    expect(closed).toStrictEqual(["store", "db"]);
  });
});

describe("main 的 --forced-search 分支", () => {
  const now = (): Date => new Date("2026-12-10T09:13:00.000Z");
  test("不带 --go：打强制并行的花费提示", async () => {
    const lines: string[] = [];
    const code = await main(["--forced-search"], {
      write: (text) => lines.push(text),
      writeError: () => undefined,
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: () => Promise.reject(new Error("不该调用")),
      collectSearch: () => Promise.reject(new Error("不该调用")),
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(code).toBe(0);
    expect(lines.join("")).toContain("2 题 × 2 臂（baseline / forced）× 3 轮问答");
  });

  test("--go：写两份 runs 与 report.md，打印结论", async () => {
    const lines: string[] = [];
    const written: { path: string; text: string }[] = [];
    const code = await main(["--forced-search", "--go", "--seed", "42"], {
      write: (text) => lines.push(text),
      writeError: () => undefined,
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: () => Promise.reject(new Error("不该调用")),
      collectSearch: (request) => {
        expect(request.dir).toBe(`${SEARCH_REPORTS_ROOT}/2026-12-10T17-13-00`);
        expect(request.repeats).toBe(3);

        return Promise.resolve({
          baseline: searchFileOf("baseline"),
          forced: searchFileOf("forced"),
        });
      },
      writeFile: (path, text) => {
        written.push({ path, text });

        return Promise.resolve();
      },
      now,
    });

    expect(code).toBe(0);
    expect(written.map((entry) => entry.path)).toStrictEqual([
      `${SEARCH_REPORTS_ROOT}/2026-12-10T17-13-00/runs-baseline.json`,
      `${SEARCH_REPORTS_ROOT}/2026-12-10T17-13-00/runs-forced.json`,
      `${SEARCH_REPORTS_ROOT}/2026-12-10T17-13-00/report.md`,
    ]);
    expect(JSON.parse(written[0]?.text ?? "null")).toMatchObject({ arm: "baseline" });
    expect(JSON.parse(written[1]?.text ?? "null")).toMatchObject({ arm: "forced" });
    expect(written[2]?.text).toContain("建议不改生产");
    expect(written[2]?.text).toContain("融合方式的代价");
    expect(lines.join("")).toContain("建议不改生产");
    expect(lines.join("")).toContain("随机种子：42");
    expect(lines.join("")).toContain(
      "落盘：reports/forced-search/2026-12-10T17-13-00/runs-baseline.json / runs-forced.json / report.md（盲评材料 bundle-<题>-<轮>.json 同目录）",
    );
  });

  test("--go 真跑失败 → 退出码 1 并给出原因", async () => {
    const errors: string[] = [];
    const code = await main(["--forced-search", "--go"], {
      write: () => undefined,
      writeError: (text) => errors.push(text),
      loadQuestions: () => Promise.resolve(QUESTIONS),
      collect: () => Promise.reject(new Error("不该调用")),
      collectModes: () => Promise.reject(new Error("不该调用")),
      collectSearch: () => Promise.reject(new Error("缺 key")),
      writeFile: () => Promise.resolve(),
      now,
    });

    expect(code).toBe(1);
    expect(errors.join("")).toBe("缺 key\n");
  });
});

/** 强制并行对照的空 runs：只用于入口用例的文案与落盘断言。 */
function searchFileOf(arm: "baseline" | "forced"): SearchRuns["baseline"] {
  return {
    createdAt: "2026-12-13T18:18:00.000+08:00",
    seed: 42,
    repeats: 1,
    plan: "SAG-1",
    arm,
    runs: [],
    pairs: [],
  };
}
