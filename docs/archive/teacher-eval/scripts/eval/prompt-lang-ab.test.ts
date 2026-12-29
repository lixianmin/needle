import { describe, expect, spyOn, test } from "bun:test";

import type { NoulAnswer } from "../../core/ai/providers/system-one.ts";
import {
  buildTasks,
  CONCURRENCY,
  defaultLoadConfigDeps,
  defaultMainDeps,
  defaultRunConfig,
  easternTimeOf,
  type EvalTask,
  evaluateTask,
  type EvaluationClient,
  loadDefaultConfig,
  main,
  REPEATS,
  resolveApiKey,
  type RunConfig,
  runPool,
  SAG_RETRIES,
  trackingFetch,
  TRUTH_THRESHOLD,
  weightedTokenCount,
} from "./prompt-lang-ab.ts";
import { buildRewriteSamples, REWRITE_CRITERIA } from "./prompt-lang-ab-rewrite.ts";
import { buildSagSamples, SAG_CRITERIA, SAG_SCORE_NOTE_ZH } from "./prompt-lang-ab-sag.ts";

const CONFIG = {
  rewriteTimeoutMs: 3000,
  rewriteRetries: 0,
  sagTimeoutMs: 5000,
  sagRetries: 3,
  repeats: 2,
};

function fakeTask(overrides: Partial<EvalTask> = {}): EvalTask {
  return {
    side: "rewrite",
    sampleId: "rw-01",
    category: "self-contained",
    arm: "zh",
    repeat: 1,
    gold: true,
    key: "self_contained",
    questions: {
      self_contained: {
        type: "noul",
        instructions: { question: "问题" },
        criteria: {
          true: REWRITE_CRITERIA.zh.true,
          false: REWRITE_CRITERIA.zh.false,
        },
      },
    },
    state: "state",
    timeoutMs: 3000,
    retries: 0,
    ...overrides,
  };
}

function clientReturning(answers: NoulAnswer[]): EvaluationClient {
  return {
    noul: (_questions, _state, options) => {
      options?.onAttempt?.();
      return Promise.resolve(answers);
    },
  };
}

describe("buildTasks", () => {
  test("两侧各 50 条 × 两臂 × 2 次重复，奇偶轮交换先后", () => {
    const tasks = buildTasks({ rewrite: buildRewriteSamples(), sag: buildSagSamples() }, CONFIG);
    expect(tasks).toHaveLength(400);
    expect(tasks.filter((task) => task.side === "rewrite")).toHaveLength(200);
    expect(tasks.filter((task) => task.side === "sag")).toHaveLength(200);
    expect(tasks[0]?.side).toBe("rewrite");
    expect(tasks[0]?.arm).toBe("zh");
    expect(tasks[1]?.arm).toBe("en");
    expect(tasks[2]?.repeat).toBe(2);
    expect(tasks[2]?.arm).toBe("en");
    expect(tasks[3]?.arm).toBe("zh");
    expect(tasks[0]?.timeoutMs).toBe(3000);
    expect(tasks[0]?.retries).toBe(0);
    const sagTasks = tasks.filter((task) => task.side === "sag");
    expect(sagTasks[0]?.arm).toBe("en");
    expect(sagTasks[1]?.arm).toBe("zh");
    expect(sagTasks[2]?.arm).toBe("zh");
    expect(sagTasks[0]?.timeoutMs).toBe(5000);
    expect(sagTasks[0]?.retries).toBe(3);
  });

  test("两侧只差 criteria/判据文字，状态与候选完全相同", () => {
    const tasks = buildTasks({ rewrite: buildRewriteSamples(), sag: buildSagSamples() }, CONFIG);
    const rewriteZh = tasks.find(
      (task) => task.side === "rewrite" && task.sampleId === "rw-05" && task.arm === "zh",
    );
    const rewriteEn = tasks.find(
      (task) => task.side === "rewrite" && task.sampleId === "rw-05" && task.arm === "en",
    );
    expect(rewriteZh?.state).toBe(rewriteEn?.state);
    expect(rewriteZh?.questions.self_contained?.instructions).toStrictEqual(
      rewriteEn?.questions.self_contained?.instructions,
    );
    expect(rewriteZh?.questions.self_contained?.criteria).toStrictEqual({
      true: REWRITE_CRITERIA.zh.true,
      false: REWRITE_CRITERIA.zh.false,
    });

    const sagEn = tasks.find(
      (task) => task.side === "sag" && task.sampleId === "sag-01" && task.arm === "en",
    );
    const sagZh = tasks.find(
      (task) => task.side === "sag" && task.sampleId === "sag-01" && task.arm === "zh",
    );
    const keyEn = sagEn === undefined ? "" : (Object.keys(sagEn.questions)[0] ?? "");
    const keyZh = sagZh === undefined ? "" : (Object.keys(sagZh.questions)[0] ?? "");
    expect(keyEn).toBe(keyZh);
    expect(sagEn?.questions[keyEn]?.instructions?.candidate_passage).toBe(
      sagZh?.questions[keyZh]?.instructions?.candidate_passage,
    );
    expect(sagEn?.questions[keyEn]?.instructions?.question).toBe(SAG_CRITERIA.en.criterion);
    expect(sagZh?.questions[keyZh]?.instructions?.question).toBe(SAG_CRITERIA.zh.criterion);

    const noteSample = buildSagSamples().find((sample) =>
      sample.evidence.some((item) => item.previousScore !== undefined),
    )!;
    const noteEn = tasks.find(
      (task) => task.side === "sag" && task.sampleId === noteSample.id && task.arm === "en",
    );
    const noteZh = tasks.find(
      (task) => task.side === "sag" && task.sampleId === noteSample.id && task.arm === "zh",
    );
    expect(JSON.parse(noteEn?.state ?? "{}")).toMatchObject({
      evidence_score_note: SAG_CRITERIA.en.scoreNote,
    });
    expect(JSON.parse(noteZh?.state ?? "{}")).toMatchObject({
      evidence_score_note: SAG_SCORE_NOTE_ZH,
    });
  });
});

describe("runPool", () => {
  test("保持入参顺序且并发受上限约束", async () => {
    let active = 0;
    let peak = 0;
    const results = await runPool([1, 2, 3, 4, 5], 2, async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
      return item * 2;
    });
    expect(results).toStrictEqual([2, 4, 6, 8, 10]);
    expect(peak).toBe(2);
    expect(await runPool([], 2, () => Promise.resolve(1))).toStrictEqual([]);
    expect(await runPool([7], 1, async (item) => item + 1)).toStrictEqual([8]);
  });

  test("非法并发抛错", async () => {
    await expect(runPool([1], 0, () => Promise.resolve(1))).rejects.toThrow(/并发/);
    await expect(runPool([1], 1.5, () => Promise.resolve(1))).rejects.toThrow(/并发/);
  });
});

describe("trackingFetch", () => {
  test("成功与 HTTP 非 2xx 都记录 ok", async () => {
    const sink: { durationMs: number; ok: boolean; timedOut: boolean }[] = [];
    const base = (async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;
    const wrapped = trackingFetch(sink, base);
    const response = await wrapped("https://example.test");
    expect(response.ok).toBe(true);
    expect(sink).toHaveLength(1);
    expect(sink[0]?.ok).toBe(true);
    expect(sink[0]?.timedOut).toBe(false);
  });

  test("超时异常只认 Timeout/Abort 名称与错误文案超时", async () => {
    const sink: { durationMs: number; ok: boolean; timedOut: boolean }[] = [];
    const oddDom = (async () => {
      throw new DOMException("timeout happened", "DataError");
    }) as unknown as typeof fetch;
    await expect(trackingFetch(sink, oddDom)("https://example.test")).rejects.toThrow();
    expect(sink[0]?.timedOut).toBe(false);

    const abortName = (async () => {
      throw new DOMException("request aborted", "AbortError");
    }) as unknown as typeof fetch;
    await expect(trackingFetch(sink, abortName)("https://example.test")).rejects.toThrow();
    expect(sink[1]?.timedOut).toBe(true);

    const textTimeout = (async () => {
      throw new Error("request timeout");
    }) as unknown as typeof fetch;
    await expect(trackingFetch(sink, textTimeout)("https://example.test")).rejects.toThrow(
      "request timeout",
    );
    expect(sink[2]?.timedOut).toBe(true);
  });

  test("耗时按经过时间计算，且保留 preconnect", async () => {
    const preconnect = () => {};

    const base = Object.assign((async () => new Response("ok")) as unknown as typeof fetch, {
      preconnect,
    });
    const wrapped = trackingFetch([], base);
    expect(wrapped.preconnect).toBe(preconnect);

    const successTimes = [100, 150];
    const successSpy = spyOn(performance, "now").mockImplementation(
      () => successTimes.shift() ?? 0,
    );
    try {
      const sink: { durationMs: number; ok: boolean; timedOut: boolean }[] = [];
      await trackingFetch(sink, base)("https://example.test");
      expect(sink[0]?.durationMs).toBe(50);
    } finally {
      successSpy.mockRestore();
    }

    const failureTimes = [100, 170];
    const failureSpy = spyOn(performance, "now").mockImplementation(
      () => failureTimes.shift() ?? 0,
    );
    try {
      const sink: { durationMs: number; ok: boolean; timedOut: boolean }[] = [];
      const failing = (async () => {
        throw new Error("boom");
      }) as unknown as typeof fetch;
      await expect(trackingFetch(sink, failing)("https://example.test")).rejects.toThrow("boom");
      expect(sink[0]?.durationMs).toBe(70);
    } finally {
      failureSpy.mockRestore();
    }
  });

  test("超时与普通异常都记录并重抛", async () => {
    const sink: { durationMs: number; ok: boolean; timedOut: boolean }[] = [];
    const timeoutBase = (async () => {
      throw new DOMException("timeout", "TimeoutError");
    }) as unknown as typeof fetch;
    await expect(trackingFetch(sink, timeoutBase)("https://example.test")).rejects.toThrow();
    expect(sink[0]).toMatchObject({ ok: false, timedOut: true });

    const errorBase = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    await expect(trackingFetch(sink, errorBase)("https://example.test")).rejects.toThrow(
      "network down",
    );
    expect(sink[1]).toMatchObject({ ok: false, timedOut: false });
  });
});

describe("evaluateTask", () => {
  test("成功判定：truth ≥ 0.5 为 true，token 与尝试计入", async () => {
    const record = await evaluateTask(
      {
        model: "jev-1.14",
        createClient: () => clientReturning([{ key: "self_contained", truth: 0.8 }]),
      },
      fakeTask(),
    );
    expect(record.predicted).toBe(true);
    expect(record.correct).toBe(true);
    expect(record.truth).toBeCloseTo(0.8, 5);
    expect(record.error).toBeNull();
    expect(record.timeout).toBe(false);
    expect(record.attempts).toBe(1);
    expect(record.inputTokens).toBeGreaterThan(0);
    expect(record.outputTokens).toBe(16);
    expect(TRUTH_THRESHOLD).toBeCloseTo(0.5, 5);
  });

  test("evaluateTask 透传客户端参数并按模型与任务估算输入 token", async () => {
    const seen: { timeoutMs?: number; retries?: number; fetchImpl?: unknown }[] = [];
    const task = fakeTask({ timeoutMs: 123, retries: 2 });
    const record = await evaluateTask(
      {
        model: "m1",
        createClient: (input) => {
          seen.push(input);
          return clientReturning([{ key: "self_contained", truth: 0.8 }]);
        },
      },
      task,
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.timeoutMs).toBe(123);
    expect(seen[0]?.retries).toBe(2);
    expect(typeof seen[0]?.fetchImpl).toBe("function");
    const expected = weightedTokenCount(
      JSON.stringify({ model: "m1", state: task.state, questions: task.questions }),
    );
    expect(record.inputTokens).toBe(expected);
  });

  test("truth 恰等于门槛判 true；与 gold 不符时 correct 为 false", async () => {
    const atThreshold = await evaluateTask(
      {
        model: "jev-1.14",
        createClient: () => clientReturning([{ key: "self_contained", truth: 0.5 }]),
      },
      fakeTask({ gold: true }),
    );
    expect(atThreshold.predicted).toBe(true);
    expect(atThreshold.correct).toBe(true);

    const wrong = await evaluateTask(
      {
        model: "jev-1.14",
        createClient: () => clientReturning([{ key: "self_contained", truth: 0.2 }]),
      },
      fakeTask({ gold: true }),
    );
    expect(wrong.predicted).toBe(false);
    expect(wrong.correct).toBe(false);
  });

  test("evaluateTask 按 fetch 尝试记录超时与次数", async () => {
    let calls = 0;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => {
      calls += 1;
      if (calls === 1) {
        throw new DOMException("timeout", "TimeoutError");
      }

      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch);
    try {
      const retrySuccess = await evaluateTask(
        {
          model: "jev-1.14",
          createClient: (input) => ({
            noul: async (_questions, _state, options) => {
              try {
                await input.fetchImpl("https://example.test");
              } catch {
                // 首次超时由下一行重试成功
              }

              await input.fetchImpl("https://example.test");
              options?.onAttempt?.();
              options?.onAttempt?.();
              return [{ key: "self_contained", truth: 0.8 }];
            },
          }),
        },
        fakeTask(),
      );
      expect(retrySuccess.timeout).toBe(false);
      expect(retrySuccess.attempts).toBe(2);
      expect(retrySuccess.timedOutAttempts).toBe(1);

      calls = 0;
      const timedOut = await evaluateTask(
        {
          model: "jev-1.14",
          createClient: (input) => ({
            noul: async () => {
              try {
                await input.fetchImpl("https://example.test");
              } catch {
                throw new Error("boom");
              }

              return [];
            },
          }),
        },
        fakeTask(),
      );
      expect(timedOut.timeout).toBe(true);
      expect(timedOut.timedOutAttempts).toBe(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("evaluateTask 耗时按经过时间计算", async () => {
    const spy = spyOn(performance, "now").mockReturnValueOnce(100).mockReturnValueOnce(220);
    try {
      const record = await evaluateTask(
        {
          model: "jev-1.14",
          createClient: () => ({ noul: () => Promise.reject(new Error("boom")) }),
        },
        fakeTask(),
      );
      expect(record.durationMs).toBe(120);
    } finally {
      spy.mockRestore();
    }
  });

  test("truth 低于门槛判 false", async () => {
    const record = await evaluateTask(
      {
        model: "jev-1.14",
        createClient: () => clientReturning([{ key: "self_contained", truth: 0.2 }]),
      },
      fakeTask({ gold: false }),
    );
    expect(record.predicted).toBe(false);
    expect(record.correct).toBe(true);
  });

  test("weightedTokenCount：ASCII 记 1/4、中文记 1 token，中英文可同口径比较", () => {
    expect(weightedTokenCount("abcd")).toBe(1);
    expect(weightedTokenCount("12345678")).toBe(2);
    expect(weightedTokenCount("中文")).toBe(2);
    expect(weightedTokenCount("中文ab")).toBe(3);
    expect(weightedTokenCount('{"q":"中文"}')).toBe(4);
    expect(weightedTokenCount("")).toBe(0);
    expect(weightedTokenCount("\u007f\u007f\u007f\u007f")).toBe(1);
  });

  test("缺答案算失败、不猜分数", async () => {
    const record = await evaluateTask(
      {
        model: "jev-1.14",
        createClient: () => clientReturning([{ key: "other", truth: 0.9 }]),
      },
      fakeTask(),
    );
    expect(record.truth).toBeNull();
    expect(record.predicted).toBeNull();
    expect(record.correct).toBeNull();
    expect(record.error).toContain("没有回答 self_contained");
    expect(record.attempts).toBe(1);
  });

  test("抛错与超时文案标 timeout，未发请求时零 token", async () => {
    const timeoutRecord = await evaluateTask(
      {
        model: "jev-1.14",
        createClient: () => ({
          noul: () => Promise.reject(new Error("请求超过 3000ms 未响应")),
        }),
      },
      fakeTask(),
    );
    expect(timeoutRecord.timeout).toBe(true);
    expect(timeoutRecord.attempts).toBe(0);
    expect(timeoutRecord.inputTokens).toBe(0);
    expect(timeoutRecord.outputTokens).toBe(0);
    expect(timeoutRecord.durationMs).toBeGreaterThanOrEqual(0);

    const normalRecord = await evaluateTask(
      {
        model: "jev-1.14",
        createClient: () => ({
          noul: () => Promise.reject(new Error("boom")),
        }),
      },
      fakeTask(),
    );
    expect(normalRecord.timeout).toBe(false);
    expect(normalRecord.error).toBe("boom");
  });
});

describe("时间、配置与 key", () => {
  test("东八区时间格式", () => {
    expect(easternTimeOf(new Date("2026-12-23T15:09:00.000Z"))).toBe("2026-12-23 23:09:00");
  });

  test("默认配置来自生产口径", () => {
    const config = defaultRunConfig();
    expect(config.rewriteTimeoutMs).toBe(3000);
    expect(config.sagTimeoutMs).toBe(5000);
    expect(config.rewriteRetries).toBe(0);
    expect(config.sagRetries).toBe(SAG_RETRIES);
    expect(config.repeats).toBe(REPEATS);
    expect(config.concurrency).toBe(CONCURRENCY);
    expect(config.model.length).toBeGreaterThan(0);
  });

  test("resolveApiKey：配置优先、opencode 回落 auth、siliconflow 缺 key 报错", async () => {
    expect(
      await resolveApiKey(
        "siliconflow",
        () => "  sk-config  ",
        () => Promise.resolve("unused"),
      ),
    ).toBe("sk-config");
    expect(
      await resolveApiKey(
        "opencode",
        () => "",
        () => Promise.resolve("from-auth"),
      ),
    ).toBe("from-auth");
    await expect(
      resolveApiKey(
        "siliconflow",
        () => " ",
        () => Promise.resolve("unused"),
      ),
    ).rejects.toThrow(/siliconflow\.api_key/);
    await expect(
      resolveApiKey(
        "siliconflow",
        () => "",
        () => Promise.resolve("unused"),
      ),
    ).rejects.toThrow(/没有证据评判的 api key.*siliconflow\.api_key/);

    const calls: string[][] = [];
    expect(
      await resolveApiKey(
        "opencode",
        (key, fallback) => {
          calls.push([key, fallback]);
          return "sk-config";
        },
        () => Promise.resolve("unused"),
      ),
    ).toBe("sk-config");
    expect(calls).toStrictEqual([["opencode.api_key", ""]]);
  });

  test("defaultMainDeps 的默认闭包可用且不打印 key", () => {
    const deps = defaultMainDeps();
    expect(deps.now()).toBeInstanceOf(Date);
    const config = defaultRunConfig();
    const client = deps.createClient({
      config,
      apiKey: "sk-test",
      timeoutMs: 3000,
      retries: 0,
      fetchImpl: (() => Promise.reject(new Error("不应发请求"))) as unknown as typeof fetch,
    });
    expect(typeof client.noul).toBe("function");
  });

  test("defaultMainDeps 默认输出走 stdout 与 stderr", () => {
    const outSpy = spyOn(process.stdout, "write").mockImplementation(() => true);
    const errSpy = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const deps = defaultMainDeps();
      deps.write("hello-out");
      deps.writeError("hello-err");
      expect(outSpy).toHaveBeenCalledWith("hello-out");
      expect(errSpy).toHaveBeenCalledWith("hello-err");
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  test("defaultMainDeps env 读 ENV 并用 dev 兜底", () => {
    const previous = process.env.ENV;
    try {
      delete process.env.ENV;
      expect(defaultMainDeps().env).toBe("dev");
      process.env.ENV = "staging";
      expect(defaultMainDeps().env).toBe("staging");
    } finally {
      if (previous === undefined) {
        delete process.env.ENV;
      } else {
        process.env.ENV = previous;
      }
    }
  });

  test("defaultMainDeps.createClient 使用配置里的 url 与 model", async () => {
    const calls: { input: RequestInfo | URL; init: RequestInit | undefined }[] = [];
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init });
      return new Response(JSON.stringify({ answers: { q: { type: "noul", noul: 0.5 } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const config = {
      client: "siliconflow" as const,
      url: "https://custom.test/v1/systemone",
      model: "custom-model",
      rewriteTimeoutMs: 3000,
      rewriteRetries: 0,
      sagTimeoutMs: 5000,
      sagRetries: 3,
      repeats: 1,
      concurrency: 1,
    };
    const client = defaultMainDeps().createClient({
      config,
      apiKey: "sk-test",
      timeoutMs: 1000,
      retries: 0,
      fetchImpl: fakeFetch,
    });
    const answers = await client.noul({ q: { type: "noul" } }, "state");
    expect(answers).toStrictEqual([{ key: "q", truth: 0.5 }]);
    expect(String(calls[0]?.input)).toBe("https://custom.test/v1/systemone");
    expect(JSON.parse(String(calls[0]?.init?.body)).model).toBe("custom-model");
  });

  test("loadDefaultConfig 用注入依赖：配置 key 优先并原样返回 config", async () => {
    const injectedConfig = {
      client: "opencode",
      url: "https://example.test",
      model: "jev-1.14",
      rewriteTimeoutMs: 3000,
      rewriteRetries: 0,
      sagTimeoutMs: 5000,
      sagRetries: 3,
      repeats: 1,
      concurrency: 1,
    } as const;
    const loaded = await loadDefaultConfig({
      config: injectedConfig,
      readConfig: (key, fallback) => (key === "opencode.api_key" ? "  sk-injected  " : fallback),
      readAuthKey: () => Promise.reject(new Error("不应读 auth")),
    });
    expect(loaded.config).toBe(injectedConfig);
    expect(loaded.apiKey).toBe("sk-injected");
  });

  test("loadDefaultConfig 缺 key 时按 client 报具体原因，不吞错", async () => {
    const injectedConfig = {
      client: "opencode",
      url: "https://example.test",
      model: "jev-1.14",
      rewriteTimeoutMs: 3000,
      rewriteRetries: 0,
      sagTimeoutMs: 5000,
      sagRetries: 3,
      repeats: 1,
      concurrency: 1,
    } as const;
    await expect(
      loadDefaultConfig({
        config: { ...injectedConfig, client: "siliconflow" },
        readConfig: () => "",
        readAuthKey: () => Promise.resolve("unused"),
      }),
    ).rejects.toThrow(/siliconflow\.api_key/);
    await expect(
      loadDefaultConfig({
        config: injectedConfig,
        readConfig: () => "",
        readAuthKey: () => Promise.reject(new Error("没有 opencode-go.key：/tmp/auth.json")),
      }),
    ).rejects.toThrow(/opencode-go\.key/);
  });
});

describe("main", () => {
  test("--samples 导出 100 条样本与 gold", async () => {
    let out = "";
    const code = await main(["--samples"], {
      write: (text) => {
        out += text;
      },
      writeError: () => {},
      load: () => Promise.reject(new Error("不应加载配置")),
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { rewrite: unknown[]; sag: unknown[] };
    expect(parsed.rewrite).toHaveLength(50);
    expect(parsed.sag).toHaveLength(50);
  });

  test("加载配置失败写错误并返回 1", async () => {
    let err = "";
    const code = await main([], {
      write: () => {},
      writeError: (text) => {
        err += text;
      },
      load: () => Promise.reject(new Error("没有 key")),
    });
    expect(code).toBe(1);
    expect(err).toContain("没有 key");
  });

  test("跑完实验并渲染报告", async () => {
    let out = "";
    let err = "";
    const config = {
      client: "opencode" as const,
      url: "https://example.test",
      model: "jev-1.14",
      rewriteTimeoutMs: 3000,
      rewriteRetries: 0,
      sagTimeoutMs: 5000,
      sagRetries: 3,
      repeats: 1,
      concurrency: 2,
    };
    const seen: {
      config: RunConfig;
      apiKey: string;
      timeoutMs: number;
      retries: number;
      fetchImpl: typeof fetch;
    }[] = [];
    const code = await main([], {
      write: (text) => {
        out += text;
      },
      writeError: (text) => {
        err += text;
      },
      env: "dev",
      now: () => new Date("2026-12-23T15:09:00.000Z"),
      load: () => Promise.resolve({ config, apiKey: "sk-not-printed" }),
      createClient: (input) => {
        seen.push(input);
        return {
          noul: (questions, _state, options) => {
            options?.onAttempt?.();
            const key = Object.keys(questions)[0] ?? "";
            return Promise.resolve([{ key, truth: input.config.model === "jev-1.14" ? 0.8 : 0.1 }]);
          },
        };
      },
    });
    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("- 失败 / 超时：0 / 0");
    expect(seen.length).toBeGreaterThan(0);
    for (const input of seen) {
      expect(input.config).toBe(config);
      expect(input.apiKey).toBe("sk-not-printed");
      expect(typeof input.fetchImpl).toBe("function");
      expect([3000, 5000]).toContain(input.timeoutMs);
      expect([0, 3]).toContain(input.retries);
    }

    expect(out).toContain("# System One 提示词语言 A/B 实验结果（2026-12-23）");
    expect(out).toContain("ENV=dev");
    expect(out).toContain("opencode / jev-1.14");
    expect(out).toContain("生成时间（东八区）：2026-12-23 23:09:00");
    expect(out).toContain("共 200 次样本判定");
    expect(out).toContain("rewrite 判定：中文 vs 英文 criteria");
    expect(out).toContain("SAG judge：英文原版 vs 中文译本");
    expect(out).not.toContain("sk-not-printed");
  });
});

describe("默认依赖与默认参数", () => {
  test("resolveApiKey 默认 readConfig 走 viper", async () => {
    const key = await resolveApiKey("opencode", undefined, () => Promise.resolve("from-auth"));
    expect(typeof key).toBe("string");
    expect(key.length).toBeGreaterThan(0);
  });

  test("defaultLoadConfigDeps 读配置且可读取串", () => {
    const deps = defaultLoadConfigDeps();
    expect(deps.config.model.length).toBeGreaterThan(0);
    expect(typeof deps.readConfig).toBe("function");
    expect(typeof deps.readConfig("server.web_port", "1225")).toBe("string");
    expect(typeof deps.readAuthKey).toBe("function");
  });

  test("main 默认 argv 为 process.argv.slice(2)", async () => {
    const original = process.argv;
    process.argv = ["bun", "--samples"];
    let err = "";
    try {
      const code = await main(undefined as unknown as readonly string[], {
        write: () => {},
        writeError: (text) => {
          err += text;
        },
        load: () => Promise.reject(new Error("no key")),
      });
      expect(code).toBe(1);
      expect(err).toContain("no key");
    } finally {
      process.argv = original;
    }
  });
});
