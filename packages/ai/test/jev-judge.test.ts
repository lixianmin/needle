import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  ClassifierBoolQuestion,
  ClassifierContext,
  JsonObject,
} from "@earendil-works/pi-ai";
import { logo, type LogRecord } from "@needle/logo";
import { afterAll, describe, expect, test } from "bun:test";

import { JevClassifier } from "../src/agent-tools/sag/jev.js";
import { LlmLogStore } from "../src/agent-tools/sag/llm-log.js";

type WireQuestion = {
  type: string;
  instructions?: string;
  criteria?: { true: string; false: string };
};
type RequestBody = {
  model: string;
  state: Record<string, unknown>;
  questions: Record<string, WireQuestion>;
};

function boolQuestion(instructions = JSON.stringify({ question: "q" })): ClassifierBoolQuestion {
  return {
    type: "bool",
    instructions,
    criteria: { true: "t", false: "f" },
  };
}

function contextOf(
  questions: Record<string, ClassifierBoolQuestion>,
  state: JsonObject = {},
): ClassifierContext {
  return { state, questions };
}

function responseFor(questions: Record<string, WireQuestion>): Response {
  const answers: Record<string, unknown> = {};
  for (const [key, question] of Object.entries(questions)) {
    if (question.type === "noul") {
      answers[key] = { type: "noul", noul: 0.75 };
    } else if (question.type === "choice") {
      answers[key] = {
        type: "choice",
        choice: "b",
        confidence: 0.8,
        probabilities: { a: 0.2, b: 0.8 },
      };
    } else {
      answers[key] = { type: "score", score: 0.42, confidence: 0.9 };
    }
  }

  return new Response(JSON.stringify({ answers }), { status: 200 });
}

function bodyOf(init: RequestInit | undefined): RequestBody {
  return JSON.parse(String(init?.body)) as RequestBody;
}

function recordingFetch(calls: RequestBody[], seen?: { url: string; headers: Headers }[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = bodyOf(init);
    calls.push(body);
    seen?.push({ url: String(input), headers: new Headers(init?.headers) });

    return responseFor(body.questions);
  }) as unknown as typeof fetch;
}

async function logsOf(action: () => Promise<unknown>): Promise<LogRecord[]> {
  const records: LogRecord[] = [];
  const sink = (batch: readonly LogRecord[]): void => {
    records.push(...batch);
  };

  logo.flush();
  logo.addSink(sink);
  try {
    await action();
    logo.flush();
  } finally {
    logo.removeSink(sink);
  }

  return records;
}

function siliconflow(fetchImpl: typeof fetch, options: Partial<ConstructorParameters<typeof JevClassifier>[0]> = {}): JevClassifier {
  return new JevClassifier({
    apiKey: "key",
    fetchImpl,
    ...options,
  });
}

describe("JevClassifier 判分适配", () => {
  test("wire payload 形状与 model 不变", async () => {
    const calls: RequestBody[] = [];
    const seen: { url: string; headers: Headers }[] = [];
    const client = siliconflow(recordingFetch(calls, seen));
    const state = { original_question: "q" };
    const questions = {
      p1: boolQuestion(JSON.stringify({ question: "q" })),
    };

    expect(await client.noul({ state, questions })).toStrictEqual({
      p1: { type: "bool", probability: 0.75 },
    });
    expect(seen[0]?.url).toBe("https://api.siliconflow.cn/v1/systemone");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer key");
    expect(seen[0]?.headers.get("x-opencode-session")).toBeNull();
    expect(calls[0]).toStrictEqual({
      model: "Kev-4b",
      state,
      questions: {
        p1: {
          type: "noul",
          instructions: JSON.stringify({ question: "q" }),
          criteria: { true: "t", false: "f" },
        },
      },
    });
  });

  test("OpenCode 走内置 provider：端点、会话头与 jev-1.16", async () => {
    const calls: RequestBody[] = [];
    const seen: { url: string; headers: Headers }[] = [];
    const client = siliconflow(recordingFetch(calls, seen), {
      clientKind: "opencode",
      session: "sid-1",
    });

    await client.noul(contextOf({ p1: boolQuestion() }));

    expect(seen[0]?.url).toBe("https://opencode.ai/inference/go/systemone/v1/systemone");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer key");
    expect(seen[0]?.headers.get("x-opencode-session")).toBe("sid-1");
    expect(calls[0]?.model).toBe("jev-1.16");
  });

  test("Tiny 走本机 System One：端点 /v1/systemone、占位 key 不报缺、不需要会话", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const tinyFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), headers: new Headers(init?.headers) });

      return new Response(
        JSON.stringify({
          model: "tiny-decision-1.1b",
          answers: { p1: { type: "noul", noul: 0.537, confidence: 0.075 } },
          usage: { input_tokens: 109, evaluated_candidates: 1, output_tokens: 0 },
          latency_ms: 160.61,
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const client = new JevClassifier({
      apiKey: "tiny-local",
      clientKind: "tiny",
      retries: 0,
      fetchImpl: tinyFetch,
    });

    expect(await client.noul(contextOf({ p1: boolQuestion() }))).toStrictEqual({
      p1: { type: "bool", probability: 0.537 },
    });
    expect(seen[0]?.url).toBe("http://127.0.0.1:5008/v1/systemone");
    expect(seen[0]?.url.endsWith("/v1/systemone")).toBe(true);
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tiny-local");
    expect(seen[0]?.headers.get("x-opencode-session")).toBeNull();
  });

  test("显式 model 覆盖缺省型号；缺会话 id 直接报错", async () => {
    const calls: RequestBody[] = [];
    const client = siliconflow(recordingFetch(calls), {
      clientKind: "opencode",
      session: "sid-1",
      model: "custom-opencode-model",
    });

    await client.noul(contextOf({ p1: boolQuestion() }));

    expect(calls[0]?.model).toBe("custom-opencode-model");
    expect(
      () =>
        new JevClassifier({
          apiKey: "key",
          clientKind: "opencode",
          session: " ",
        }),
    ).toThrow(/x-opencode-session/u);
  });

  test("按 token 预算分批，单批不超预算", async () => {
    const calls: RequestBody[] = [];
    const client = siliconflow(recordingFetch(calls), { contextTokens: 1200 });
    const question = (text: string) =>
      boolQuestion(JSON.stringify({ question: text.repeat(100) }));

    const answers = await client.noul(contextOf({ p1: question("a"), p2: question("b") }));

    expect(calls).toHaveLength(2);
    expect(calls.map((call) => Object.keys(call.questions).length)).toStrictEqual([1, 1]);
    expect(Object.keys(answers)).toStrictEqual(["p1", "p2"]);
  });

  test("一批最多 32 条：39 条候选切成 32 + 7，每批 token 预算仍生效", async () => {
    const calls: RequestBody[] = [];
    const client = siliconflow(recordingFetch(calls));
    const questions = Object.fromEntries(
      Array.from({ length: 39 }, (_, index) => [`p${index}`, boolQuestion(`q${index}`)]),
    );

    const answers = await client.noul(contextOf(questions));

    expect(calls.map((call) => Object.keys(call.questions).length)).toStrictEqual([32, 7]);
    expect(Object.keys(answers)).toHaveLength(39);
  });

  test("条数上限之外 token 预算仍先切：预算只够两条时 39 条候选每批两条", async () => {
    const calls: RequestBody[] = [];
    const client = siliconflow(recordingFetch(calls), { contextTokens: 1200 });
    const questions = Object.fromEntries(
      Array.from({ length: 39 }, (_, index) => [`p${index}`, boolQuestion(`q${index}`)]),
    );

    await client.noul(contextOf(questions));

    const sizes = calls.map((call) => Object.keys(call.questions).length);
    expect(sizes).toStrictEqual([2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1]);
  });

  test("token 估算：非 ASCII 按 1 记，中文 state 更快撞预算", async () => {
    const calls: RequestBody[] = [];
    const client = siliconflow(recordingFetch(calls), { contextTokens: 1500 });

    await expect(
      client.noul(contextOf({ p1: boolQuestion() }, { text: "汉".repeat(600) })),
    ).rejects.toThrow(/state 已超过上下文预算/u);
    expect(calls).toHaveLength(0);
  });

  test("超过单条预算的候选被跳过并 warn", async () => {
    const calls: RequestBody[] = [];
    const client = siliconflow(recordingFetch(calls), { contextTokens: 1200 });

    const answers = await client.noul(
      contextOf({
        small: boolQuestion("ok"),
        huge: boolQuestion("x".repeat(100_000)),
      }),
    );

    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0]?.questions ?? {})).toStrictEqual(["small"]);
    expect(Object.keys(answers)).toStrictEqual(["small"]);
  });

  test("超时：退避重试后成功", async () => {
    let attempts = 0;
    const fakeFetch = (async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new DOMException("请求超过 5ms 未响应", "TimeoutError");
      }

      return new Response(JSON.stringify({ answers: { p1: { type: "noul", noul: 0.5 } } }));
    }) as unknown as typeof fetch;

    const client = siliconflow(fakeFetch, { retries: 1, retryDelayMs: 0 });

    expect(await client.noul(contextOf({ p1: boolQuestion() }))).toStrictEqual({
      p1: { type: "bool", probability: 0.5 },
    });
    expect(attempts).toBe(2);
  });

  test("连接类网络错误（非超时）也重试：ECONNRESET 第二次成功", async () => {
    let attempts = 0;
    const fakeFetch = (async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("ECONNRESET: socket closed unexpectedly");
      }

      return new Response(JSON.stringify({ answers: { p1: { type: "noul", noul: 0.5 } } }));
    }) as unknown as typeof fetch;
    const client = siliconflow(fakeFetch, { retries: 1, retryDelayMs: 0 });

    expect(await client.noul(contextOf({ p1: boolQuestion() }))).toStrictEqual({
      p1: { type: "bool", probability: 0.5 },
    });
    expect(attempts).toBe(2);
  });

  test("429 限流：退避重试后成功", async () => {
    let attempts = 0;
    const fakeFetch = (async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response("rate limited", { status: 429 });
      }

      return new Response(JSON.stringify({ answers: { p1: { type: "noul", noul: 0.5 } } }));
    }) as unknown as typeof fetch;
    const client = siliconflow(fakeFetch, { retries: 1, retryDelayMs: 0 });

    expect(await client.noul(contextOf({ p1: boolQuestion() }))).toStrictEqual({
      p1: { type: "bool", probability: 0.5 },
    });
    expect(attempts).toBe(2);
  });

  test("非超时的 4xx 失败不重试：400 一次就收手", async () => {
    let attempts = 0;
    const fakeFetch = (async () => {
      attempts += 1;

      return new Response("bad request", { status: 400 });
    }) as unknown as typeof fetch;
    const client = siliconflow(fakeFetch, { retries: 3, retryDelayMs: 0 });

    await expect(client.noul(contextOf({ p1: boolQuestion() }))).rejects.toThrow(/400/u);
    expect(attempts).toBe(1);
  });

  test("每次失败的尝试都落 warn：次数、超时、耗时、错误类型都写得出", async () => {
    const fakeFetch = (async () => {
      throw new DOMException("请求超过 4321ms 未响应", "TimeoutError");
    }) as unknown as typeof fetch;
    const client = siliconflow(fakeFetch, { timeoutMs: 4321, retries: 1, retryDelayMs: 0 });

    let error: unknown;
    const logs = await logsOf(async () => {
      error = await client
        .noul(contextOf({ p1: boolQuestion() }))
        .catch((cause: unknown) => cause);
    });

    const warns = logs.filter((record) => record.msg === "systemone 尝试失败");
    expect(warns.map((record) => record.attempt)).toStrictEqual([1, 2]);
    expect(warns.map((record) => record.timeoutMs)).toStrictEqual([4321, 4321]);
    expect(warns.map((record) => record.timeout)).toStrictEqual([true, true]);
    expect(warns.map((record) => record.error)).toStrictEqual(["network", "network"]);
    expect(typeof warns[0]?.durationMs).toBe("number");
    expect((error as { attempts?: number }).attempts).toBe(2);
    expect(String((error as Error).message)).toContain("未响应");
  });

  test("非超时的失败 warn 里错误类型是 http，超时标记为假", async () => {
    const fakeFetch = (async () =>
      new Response("boom", { status: 400 })) as unknown as typeof fetch;
    const client = siliconflow(fakeFetch, { retries: 3, retryDelayMs: 0 });

    const logs = await logsOf(() =>
      client.noul(contextOf({ p1: boolQuestion() })).catch(() => undefined),
    );

    const warns = logs.filter((record) => record.msg === "systemone 尝试失败");
    expect(warns).toHaveLength(1);
    expect(warns[0]?.timeout).toBe(false);
    expect(warns[0]?.error).toBe("http");
  });

  test("deadlineAt：单次请求的超时取 min(客户端超时, 剩余时间)", async () => {
    const delays: number[] = [];
    const realTimeout = AbortSignal.timeout;
    Object.defineProperty(AbortSignal, "timeout", {
      value: ((value: number) => {
        delays.push(value);

        return realTimeout.call(AbortSignal, 20);
      }) as typeof AbortSignal.timeout,
      configurable: true,
      writable: true,
    });
    const client = siliconflow(recordingFetch([]), { timeoutMs: 5000 });
    const context = contextOf({ p1: boolQuestion() });

    try {
      await client.noul(context, { deadlineAt: Date.now() + 400 });
      await client.noul(context);
    } finally {
      Object.defineProperty(AbortSignal, "timeout", {
        value: realTimeout,
        configurable: true,
        writable: true,
      });
    }

    expect(delays[0]).toBeLessThanOrEqual(400);
    expect(delays[0]).toBeGreaterThan(0);
    expect(delays[1]).toBe(5000);
  });

  test("deadlineAt 已经到点：不发请求，直接判超时", async () => {
    const calls: RequestBody[] = [];
    const client = siliconflow(recordingFetch(calls));

    await expect(
      client.noul(contextOf({ p1: boolQuestion() }), { deadlineAt: Date.now() - 1 }),
    ).rejects.toThrow(/总时限/u);
    expect(calls).toHaveLength(0);
  });

  test("构造参数与答案校验", async () => {
    expect(() => new JevClassifier({ apiKey: " " })).toThrow(/api key/u);

    const badFetch = (answers: unknown): typeof fetch =>
      (async () => new Response(JSON.stringify(answers), { status: 200 })) as unknown as typeof fetch;
    const context = contextOf({ p1: boolQuestion() });

    const missing = siliconflow(badFetch({}));
    await expect(missing.noul(context)).rejects.toThrow();

    const wrongType = siliconflow(badFetch({ answers: { p1: { type: "score", noul: 0.5 } } }));
    await expect(wrongType.noul(context)).rejects.toThrow(/type|bool/u);

    const outOfRange = siliconflow(badFetch({ answers: { p1: { type: "noul", noul: 1.5 } } }));
    await expect(outOfRange.noul(context)).rejects.toThrow(/0～1/u);
  });
});

const JUDGE_LOG_ROOT = mkdtempSync(join(tmpdir(), "teacher-judge-log-"));
const judgeLogStore = new LlmLogStore(JUDGE_LOG_ROOT);

afterAll(() => {
  rmSync(JUDGE_LOG_ROOT, { force: true, recursive: true });
});

function sha256Of(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function judgeClient(fetchImpl: typeof fetch, apiKey = "key"): JevClassifier {
  return new JevClassifier({
    apiKey,
    retries: 0,
    fetchImpl,
    logStore: judgeLogStore,
  });
}

describe("noul 的链路日志", () => {
  test("带 requestId：两条日志、外置 payload 与回答，call 递增", async () => {
    const calls: RequestBody[] = [];
    const client = judgeClient(recordingFetch(calls));
    const requestId = "c-judge-ok";
    const questions = { candidate_1: boolQuestion() };
    const state = { original_question: "q" };
    const context = { state, questions };

    const records = await logsOf(async () => {
      await client.noul(context, { requestId });
      await client.noul(context, { requestId });
    });

    const requests = records.filter((record) => record.msg === "llm.request");
    expect(requests.map((record) => record.call)).toStrictEqual([1, 2]);
    expect(requests.map((record) => record.kind)).toStrictEqual(["noul", "noul"]);
    expect(requests[0]).toMatchObject({ requestId, model: "Kev-4b", messages: 1 });

    const payload = readFileSync(join(JUDGE_LOG_ROOT, requestId, "judge-1.json"), "utf8");
    expect(requests[0]?.payloadSha256).toBe(sha256Of(payload));
    expect(requests[0]?.payloadBytes).toBe(new TextEncoder().encode(payload).length);
    expect(JSON.parse(payload)).toStrictEqual({ model: "Kev-4b", state, questions });
    expect(calls[0]?.state).toStrictEqual(state);
    expect(calls[0]?.questions.candidate_1?.type).toBe("noul");
    expect(typeof calls[0]?.questions.candidate_1?.instructions).toBe("string");

    const answer = readFileSync(join(JUDGE_LOG_ROOT, requestId, "judge-1-answer.json"), "utf8");
    expect(JSON.parse(answer)).toStrictEqual({
      candidate_1: { type: "bool", probability: 0.75 },
    });

    const responses = records.filter((record) => record.msg === "llm.response");
    expect(responses.map((record) => record.call)).toStrictEqual([1, 2]);
    expect(responses[0]).toMatchObject({ requestId, status: 200, attempts: 1 });
    expect(typeof responses[0]?.ttfbMs).toBe("number");
    expect("error" in (responses[0] ?? {})).toBe(false);
  });

  test("不带 requestId：一条日志都不落，也不建目录", async () => {
    const calls: RequestBody[] = [];
    const client = judgeClient(recordingFetch(calls));
    const dirsBefore = readdirSync(JUDGE_LOG_ROOT).length;

    const records = await logsOf(() =>
      client.noul(contextOf({ candidate_1: boolQuestion() })),
    );

    expect(records.filter((record) => record.msg === "llm.request")).toHaveLength(0);
    expect(records.filter((record) => record.msg === "llm.response")).toHaveLength(0);
    expect(readdirSync(JUDGE_LOG_ROOT)).toHaveLength(dirsBefore);
  });

  test("失败：llm.response 带 error 与 attempts，日志整体不含 key", async () => {
    const apiKey = "sk-judge-secret-key";
    const failFetch = (async () =>
      new Response("boom", { status: 500 })) as unknown as typeof fetch;
    const client = judgeClient(failFetch, apiKey);
    const requestId = "c-judge-fail";

    let error: unknown;
    const records = await logsOf(async () => {
      error = await client
        .noul(contextOf({ candidate_1: boolQuestion() }), { requestId })
        .catch((cause: unknown) => cause);
    });

    expect(error).toBeInstanceOf(Error);
    expect(existsSync(join(JUDGE_LOG_ROOT, requestId, "judge-1.json"))).toBe(true);
    expect(existsSync(join(JUDGE_LOG_ROOT, requestId, "judge-1-answer.json"))).toBe(false);
    const responses = records.filter((record) => record.msg === "llm.response");
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({ requestId, status: null, attempts: 1 });
    expect(String(responses[0]?.error)).toContain("500");
    expect(JSON.stringify(records)).not.toContain(apiKey);
  });

  test("答案校验失败：llm.response 带 status 与 error，不留成功形状", async () => {
    const badFetch = (async () =>
      new Response(JSON.stringify({ answers: { candidate_1: { type: "score", noul: 0.5 } } }), {
        status: 200,
      })) as unknown as typeof fetch;
    const client = judgeClient(badFetch);
    const requestId = "c-judge-badtype";

    let error: unknown;
    const records = await logsOf(async () => {
      error = await client
        .noul(contextOf({ candidate_1: boolQuestion() }), { requestId })
        .catch((cause: unknown) => cause);
    });

    expect(error).toBeInstanceOf(Error);
    const response = records.find((record) => record.msg === "llm.response");
    expect(response).toMatchObject({ requestId, status: 200, attempts: 1 });
    expect(typeof response?.error).toBe("string");
    expect(existsSync(join(JUDGE_LOG_ROOT, requestId, "judge-1-answer.json"))).toBe(false);
  });

  test("写文件失败（fail-open）：主日志照写摘要并带 payloadWriteFailed / answerWriteFailed", async () => {
    const blocked = join(JUDGE_LOG_ROOT, "blocked");
    writeFileSync(blocked, "x");
    const calls: RequestBody[] = [];
    const client = new JevClassifier({
      apiKey: "key",
      retries: 0,
      fetchImpl: recordingFetch(calls),
      logStore: new LlmLogStore(blocked),
    });
    const requestId = "c-judge-blocked";
    const questions = { candidate_1: boolQuestion() };
    const state = { original_question: "q" };

    const records = await logsOf(() =>
      client.noul({ state, questions }, { requestId }),
    );

    expect(calls).toHaveLength(1);
    const request = records.find((record) => record.msg === "llm.request");
    expect(request).toMatchObject({ requestId, messages: 1, payloadWriteFailed: true });
    expect(request?.payloadSha256).toBe(
      sha256Of(JSON.stringify({ model: "Kev-4b", state, questions })),
    );
    expect(records.find((record) => record.msg === "llm.response")).toMatchObject({
      requestId,
      status: 200,
      answerWriteFailed: true,
    });
  });
});
