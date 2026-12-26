import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { logo, type LogRecord } from "@needle/logo";
import { afterAll, describe, expect, test } from "bun:test";

import { LlmLogStore } from "../src/providers/llm-log.js";
import { SiliconflowClient, type SystemOneQuestions } from "../src/providers/siliconflow.js";

type RequestBody = {
  model: string;
  state: string;
  questions: SystemOneQuestions;
};

function responseFor(questions: SystemOneQuestions): Response {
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
      answers[key] = { type: "score", score: 0.42 };
    }
  }

  return new Response(JSON.stringify({ answers }), { status: 200 });
}

function bodyOf(init: RequestInit | undefined): RequestBody {
  return JSON.parse(String(init?.body)) as RequestBody;
}

/** 记录请求并返回对应答案的假传输。 */
function recordingFetch(calls: RequestBody[]): typeof fetch {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = bodyOf(init);
    calls.push(body);

    return responseFor(body.questions);
  }) as unknown as typeof fetch;
}

/**
 * 抓 `action` 期间写出的日志：info 默认攒批，所以前后各 flush 一次。
 * 与 `core/ai/tools/web.test.ts` 的写法同一口径。
 */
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

describe("SiliconflowClient", () => {
  test("noul / choice / score 三种结果原样返回", async () => {
    const calls: RequestBody[] = [];
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      fetchImpl: recordingFetch(calls),
    });

    expect(
      await client.noul({ p1: { type: "noul", instructions: { question: "q" } } }, "state"),
    ).toStrictEqual([{ key: "p1", truth: 0.75 }]);
    expect(
      await client.choice({ p2: { type: "choice", choices: ["a", "b"] } }, "state"),
    ).toStrictEqual([
      { key: "p2", choice: "b", confidence: 0.8, probabilities: { a: 0.2, b: 0.8 } },
    ]);
    expect(await client.score({ p3: { type: "score" } }, "state")).toStrictEqual([
      { key: "p3", value: 0.42 },
    ]);
    expect(calls[0]?.model).toBe("Kev-4b");
  });

  test("按 token 预算分批，单批不超预算", async () => {
    const calls: RequestBody[] = [];
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      contextTokens: 1200,
      fetchImpl: recordingFetch(calls),
    });
    const question = (text: string) => ({
      type: "noul" as const,
      instructions: { question: text.repeat(100) },
    });

    const answers = await client.noul({ p1: question("a"), p2: question("b") }, "state");

    expect(calls).toHaveLength(2);
    expect(calls.map((call) => Object.keys(call.questions).length)).toStrictEqual([1, 1]);
    expect(answers).toHaveLength(2);
  });

  test("一批最多 32 条：39 条候选切成 32 + 7，每批 token 预算仍生效", async () => {
    const calls: RequestBody[] = [];
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      fetchImpl: recordingFetch(calls),
    });
    const questions: SystemOneQuestions = Object.fromEntries(
      Array.from({ length: 39 }, (_, index) => [
        `p${index}`,
        { type: "noul" as const, instructions: { question: `q${index}` } },
      ]),
    );

    const answers = await client.noul(questions, "state");

    expect(calls.map((call) => Object.keys(call.questions).length)).toStrictEqual([32, 7]);
    expect(answers).toHaveLength(39);
    // 每批仍在 token 预算内：state + 本批问题的估算值不超过 contextTokens（缺省 32000）。
    const base = Math.ceil(JSON.stringify("state").length / 4) + 1024;
    for (const call of calls) {
      const size = Object.values(call.questions).reduce(
        (sum, question) => sum + Math.ceil(JSON.stringify(question).length / 4) + 64,
        base,
      );
      expect(size).toBeLessThanOrEqual(32_000);
    }
  });

  test("条数上限之外 token 预算仍先切：预算只够两条时 39 条候选每批两条", async () => {
    const calls: RequestBody[] = [];
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      contextTokens: 1200,
      fetchImpl: recordingFetch(calls),
    });
    const questions: SystemOneQuestions = Object.fromEntries(
      Array.from({ length: 39 }, (_, index) => [
        `p${index}`,
        { type: "noul" as const, instructions: { question: `q${index}` } },
      ]),
    );

    await client.noul(questions, "state");

    const sizes = calls.map((call) => Object.keys(call.questions).length);
    expect(sizes).toStrictEqual([2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1]);
    expect(sizes.every((size) => size <= 32)).toBe(true);
  });

  test("超过单条预算的候选被跳过", async () => {
    const calls: RequestBody[] = [];
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      contextTokens: 1200,
      fetchImpl: recordingFetch(calls),
    });

    const answers = await client.noul(
      {
        small: { type: "noul", instructions: { question: "ok" } },
        huge: { type: "noul", instructions: { question: "x".repeat(100_000) } },
      },
      "state",
    );

    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0]?.questions ?? {})).toStrictEqual(["small"]);
    expect(answers.map((answer) => answer.key)).toStrictEqual(["small"]);
  });

  test("超时：同端点退避重试后成功", async () => {
    let attempts = 0;
    const fakeFetch = (async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new DOMException("请求超过 5ms 未响应", "TimeoutError");
      }

      return new Response(JSON.stringify({ answers: { p1: { type: "noul", noul: 0.5 } } }));
    }) as unknown as typeof fetch;

    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      retries: 1,
      retryDelayMs: 0,
      fetchImpl: fakeFetch,
    });

    expect(await client.noul({ p1: { type: "noul" } }, "state")).toStrictEqual([
      { key: "p1", truth: 0.5 },
    ]);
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
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      retries: 1,
      retryDelayMs: 0,
      fetchImpl: fakeFetch,
    });

    expect(await client.noul({ p1: { type: "noul" } }, "state")).toStrictEqual([
      { key: "p1", truth: 0.5 },
    ]);
    expect(attempts).toBe(2);
  });

  test("429 限流：同端点退避重试后成功", async () => {
    let attempts = 0;
    const fakeFetch = (async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response("rate limited", { status: 429 });
      }

      return new Response(JSON.stringify({ answers: { p1: { type: "noul", noul: 0.5 } } }));
    }) as unknown as typeof fetch;
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      retries: 1,
      retryDelayMs: 0,
      fetchImpl: fakeFetch,
    });

    expect(await client.noul({ p1: { type: "noul" } }, "state")).toStrictEqual([
      { key: "p1", truth: 0.5 },
    ]);
    expect(attempts).toBe(2);
  });

  test("非超时的 4xx 失败不重试：400 一次就收手", async () => {
    let attempts = 0;
    const fakeFetch = (async () => {
      attempts += 1;

      return new Response("bad request", { status: 400 });
    }) as unknown as typeof fetch;

    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      retries: 3,
      retryDelayMs: 0,
      fetchImpl: fakeFetch,
    });

    await expect(client.noul({ p1: { type: "noul" } }, "state")).rejects.toThrow(/400/u);
    expect(attempts).toBe(1);
  });

  test("每次失败的尝试都落 warn：次数、超时、耗时、错误类型都写得出", async () => {
    const fakeFetch = (async () => {
      throw new DOMException("请求超过 4321ms 未响应", "TimeoutError");
    }) as unknown as typeof fetch;
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      timeoutMs: 4321,
      retries: 1,
      retryDelayMs: 0,
      fetchImpl: fakeFetch,
    });

    let error: unknown;
    const logs = await logsOf(async () => {
      error = await client.noul({ p1: { type: "noul" } }, "state").catch((cause: unknown) => cause);
    });

    const warns = logs.filter((record) => record.msg === "systemone 尝试失败");
    // 两次尝试（首次 + 1 次重试）各一条：超时次数能在日志里数出来
    expect(warns.map((record) => record.attempt)).toStrictEqual([1, 2]);
    expect(warns.map((record) => record.timeoutMs)).toStrictEqual([4321, 4321]);
    expect(warns.map((record) => record.timeout)).toStrictEqual([true, true]);
    expect(warns.map((record) => record.error)).toStrictEqual(["network", "network"]);
    expect(typeof warns[0]?.durationMs).toBe("number");
    // 失败对象带上实际试了几次：检索 trace 的 `attempts` 靠它
    expect((error as { attempts?: number }).attempts).toBe(2);
    expect(String((error as Error).message)).toContain("未响应");
  });

  test("非超时的失败 warn 里错误类型是 http，超时标记为假", async () => {
    const fakeFetch = (async () =>
      new Response("boom", { status: 400 })) as unknown as typeof fetch;
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      retries: 3,
      retryDelayMs: 0,
      fetchImpl: fakeFetch,
    });

    const logs = await logsOf(() =>
      client.noul({ p1: { type: "noul" } }, "state").catch(() => undefined),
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
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      timeoutMs: 5000,
      fetchImpl: recordingFetch([]),
    });

    try {
      await client.noul({ p1: { type: "noul" } }, "state", { deadlineAt: Date.now() + 400 });
      await client.noul({ p1: { type: "noul" } }, "state");
    } finally {
      Object.defineProperty(AbortSignal, "timeout", {
        value: realTimeout,
        configurable: true,
        writable: true,
      });
    }

    // 有截止时刻：夹到剩佘时间；没有：就是客户端自己的超时
    expect(delays[0]).toBeLessThanOrEqual(400);
    expect(delays[0]).toBeGreaterThan(0);
    expect(delays[1]).toBe(5000);
  });

  test("deadlineAt 已经到点：不发请求，直接判超时", async () => {
    const calls: RequestBody[] = [];
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      fetchImpl: recordingFetch(calls),
    });

    await expect(
      client.noul({ p1: { type: "noul" } }, "state", { deadlineAt: Date.now() - 1 }),
    ).rejects.toThrow(/总时限/u);
    expect(calls).toHaveLength(0);
  });

  test("端点失败后切到下一个内置端点", async () => {
    const urls: string[] = [];
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("first")) {
        return new Response("boom", { status: 503 });
      }

      return new Response(JSON.stringify({ answers: { p1: { type: "noul", noul: 0.6 } } }));
    }) as unknown as typeof fetch;

    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://first.test/systemone", "https://second.test/systemone"],
      retries: 0,
      fetchImpl: fakeFetch,
    });

    expect(await client.noul({ p1: { type: "noul" } }, "state")).toStrictEqual([
      { key: "p1", truth: 0.6 },
    ]);
    expect(urls.map((url) => (url.includes("first") ? "first" : "second"))).toStrictEqual([
      "first",
      "second",
    ]);
  });

  test("构造参数与答案形状校验", async () => {
    expect(() => new SiliconflowClient({ apiKey: " " })).toThrow(/api key/u);
    expect(() => new SiliconflowClient({ apiKey: "key", endpoints: [] })).toThrow(/端点/u);

    const badFetch = (answers: unknown): typeof fetch =>
      (async () =>
        new Response(JSON.stringify(answers), { status: 200 })) as unknown as typeof fetch;

    const missing = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test"],
      fetchImpl: badFetch({}),
    });
    await expect(missing.noul({ p1: { type: "noul" } }, "state")).rejects.toThrow(/answers/u);

    const wrongType = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test"],
      fetchImpl: badFetch({ answers: { p1: { type: "score", noul: 0.5 } } }),
    });
    await expect(wrongType.noul({ p1: { type: "noul" } }, "state")).rejects.toThrow(/type/u);

    const outOfRange = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test"],
      fetchImpl: badFetch({ answers: { p1: { type: "noul", noul: 1.5 } } }),
    });
    await expect(outOfRange.noul({ p1: { type: "noul" } }, "state")).rejects.toThrow(/0～1/u);

    const badChoice = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test"],
      fetchImpl: badFetch({ answers: { p1: { type: "choice", choice: "a" } } }),
    });
    await expect(badChoice.choice({ p1: { type: "choice" } }, "state")).rejects.toThrow(
      /confidence/u,
    );
  });
});

/**
 * 评判那次 `noul` 调用的链路日志：外置文件落临时目录——走默认落点会在工作目录下拉出
 * `logs/llm/<requestId>/` 一堆测试产物。
 */
const JUDGE_LOG_ROOT = mkdtempSync(join(tmpdir(), "teacher-judge-log-"));
const judgeLogStore = new LlmLogStore(JUDGE_LOG_ROOT);

afterAll(() => {
  rmSync(JUDGE_LOG_ROOT, { force: true, recursive: true });
});

/** 外置文件的 sha 口径：sha256 十六进制前 16 位，与 `app/llm-log.ts` 一致。 */
function sha256Of(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function judgeClient(fetchImpl: typeof fetch, apiKey = "key"): SiliconflowClient {
  return new SiliconflowClient({
    apiKey,
    endpoints: ["https://example.test/systemone"],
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
    const questions: SystemOneQuestions = { candidate_1: { type: "noul" } };

    const records = await logsOf(async () => {
      await client.noul(questions, "state", { requestId });
      await client.noul(questions, "state", { requestId });
    });

    const requests = records.filter((record) => record.msg === "llm.request");
    expect(requests.map((record) => record.call)).toStrictEqual([1, 2]);
    expect(requests.map((record) => record.kind)).toStrictEqual(["noul", "noul"]);
    expect(requests[0]).toMatchObject({ requestId, model: "Kev-4b", messages: 1 });

    // 整份 payload 外置：主日志只留字节数与 sha，sha 与文件内容对得上
    const payload = readFileSync(join(JUDGE_LOG_ROOT, requestId, "judge-1.json"), "utf8");
    expect(requests[0]?.payloadSha256).toBe(sha256Of(payload));
    expect(requests[0]?.payloadBytes).toBe(new TextEncoder().encode(payload).length);
    expect(JSON.parse(payload)).toStrictEqual({ model: "Kev-4b", state: "state", questions });

    // 回答也外置：`judge-<call>-answer.json`
    const answer = readFileSync(join(JUDGE_LOG_ROOT, requestId, "judge-1-answer.json"), "utf8");
    expect(JSON.parse(answer)).toStrictEqual({ candidate_1: { type: "noul", noul: 0.75 } });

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

    const records = await logsOf(() => client.noul({ candidate_1: { type: "noul" } }, "state"));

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
        .noul({ candidate_1: { type: "noul" } }, "state", { requestId })
        .catch((cause: unknown) => cause);
    });

    expect(error).toBeInstanceOf(Error);
    // payload 在发出前就落盘：失败也有文件可复查
    expect(existsSync(join(JUDGE_LOG_ROOT, requestId, "judge-1.json"))).toBe(true);
    const responses = records.filter((record) => record.msg === "llm.response");
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({ requestId, status: null, attempts: 1 });
    expect(String(responses[0]?.error)).toContain("500");
    // key 只在请求头里，一个字符都不进日志
    expect(JSON.stringify(records)).not.toContain(apiKey);
  });

  test("答案校验失败：llm.response 带 status 与 error，不留「200 且无 error」的一条", async () => {
    const badFetch = (async () =>
      new Response(JSON.stringify({ answers: { candidate_1: { type: "score", noul: 0.5 } } }), {
        status: 200,
      })) as unknown as typeof fetch;
    const client = judgeClient(badFetch);
    const requestId = "c-judge-badtype";

    let error: unknown;
    const records = await logsOf(async () => {
      error = await client
        .noul({ candidate_1: { type: "noul" } }, "state", { requestId })
        .catch((cause: unknown) => cause);
    });

    expect(error).toBeInstanceOf(Error);
    // 与 `_judgePool` 记的 `failure: "error"` 对齐：这里也得带 error，不能只有 200
    const response = records.find((record) => record.msg === "llm.response");
    expect(response).toMatchObject({ requestId, status: 200, attempts: 1 });
    expect(String(response?.error)).toContain("type");
    // 校验没过：回答文件不写（写了就是「答完了」的假象）
    expect(existsSync(join(JUDGE_LOG_ROOT, requestId, "judge-1-answer.json"))).toBe(false);
  });

  test("写文件失败（fail-open）：主日志照写摘要并带 payloadWriteFailed / answerWriteFailed", async () => {
    // 落点先占成一个文件：`mkdirSync` 必失败（ENOTDIR），等价于磁盘满 / 没权限那一类
    const blocked = join(JUDGE_LOG_ROOT, "blocked");
    writeFileSync(blocked, "x");
    const calls: RequestBody[] = [];
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      retries: 0,
      fetchImpl: recordingFetch(calls),
      logStore: new LlmLogStore(blocked),
    });
    const requestId = "c-judge-blocked";
    const questions: SystemOneQuestions = { candidate_1: { type: "noul" } };

    const records = await logsOf(() => client.noul(questions, "state", { requestId }));

    // 请求照发、答案照回：外置日志写不成不能拖垮这一轮评判
    expect(calls).toHaveLength(1);
    const request = records.find((record) => record.msg === "llm.request");
    expect(request).toMatchObject({ requestId, messages: 1, payloadWriteFailed: true });
    // sha 仍按内容算：它是内容指纹，不依赖文件在不在
    expect(request?.payloadSha256).toBe(
      sha256Of(JSON.stringify({ model: "Kev-4b", state: "state", questions })),
    );
    expect(records.find((record) => record.msg === "llm.response")).toMatchObject({
      requestId,
      status: 200,
      answerWriteFailed: true,
    });
  });
});
