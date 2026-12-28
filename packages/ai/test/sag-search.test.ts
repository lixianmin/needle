/**
 * `sag_search` 的纯逻辑：文本格式、校验、总时限、检索不可用与工具壳。
 */
import { compile, type Schema } from "@earendil-works/pi-schema";
import { describe, expect, test } from "bun:test";

import {
  BUDGET_TEXT,
  createSagTool,
  MAX_EVIDENCE_CHARS,
  MAX_QUERIES,
  MAX_QUERY_CHARS,
  pageOf,
  queryLabelOf,
  runSagSearch,
  SAG_DEADLINE_MS,
  type SagOutcome,
  type SagSearch,
  type SagSearchHit,
  type SagSearchResult,
  SearchUnavailableError,
} from "../src/agent-tools/sag-search.js";
import { describeOutput } from "../src/agent-tools/lib/describe-output.js";
import { runnerOf } from "./test-doubles.js";

const TRACE = { scorer: "systemone", degraded: false, rounds: [], durationMs: 12 };

function hit(overrides: Partial<SagSearchHit> = {}): SagSearchHit {
  return {
    documentId: "u-1",
    position: "42",
    score: 0.87,
    content: "上下文层护栏是这一节的中心概念。",
    ...overrides,
  };
}

function resultOf(hits: readonly SagSearchHit[]): SagSearchResult {
  return { hits, trace: TRACE, truncated: false };
}

/** 记下每次调用拿到的 queries / rounds，回固定的命中。 */
function recorder(hits: readonly SagSearchHit[] = [hit()]): {
  readonly search: SagSearch;
  readonly calls: { queries: readonly string[]; rounds: 1 | 2 }[];
} {
  const calls: { queries: readonly string[]; rounds: 1 | 2 }[] = [];
  return {
    calls,
    search: (queries, rounds) => {
      calls.push({ queries, rounds });
      return Promise.resolve(resultOf(hits));
    },
  };
}

describe("SearchUnavailableError / pageOf", () => {
  test("SearchUnavailableError 保留 cause 与名字", () => {
    const cause = new Error("评判超时");
    const error = new SearchUnavailableError(cause);

    expect(error.name).toBe("SearchUnavailableError");
    expect(error.cause).toBe(cause);
    expect(error).toBeInstanceOf(Error);
  });

  test("pageOf：position 解析页码，失败按 0", () => {
    expect(pageOf("42")).toBe(42);
    expect(pageOf(undefined)).toBe(0);
    expect(pageOf("")).toBe(0);
    expect(pageOf("不是页码")).toBe(0);
  });
});

describe("runSagSearch", () => {
  test("命中：文本含 unitId、页码、分数与正文，trace 一起交出去", async () => {
    const { search } = recorder();
    const outcome = await runSagSearch(search, [" 上下文层护栏 "]);

    expect(outcome.ok).toBe(true);
    expect(outcome.queries).toStrictEqual(["上下文层护栏"]);
    expect(outcome.rounds).toBe(2);
    expect(outcome.trace).toBe(TRACE);
    expect(outcome.hits).toStrictEqual([
      { unitId: "u-1", page: 42, score: 0.87, text: "上下文层护栏是这一节的中心概念。" },
    ]);
    expect(outcome.text).toContain("unitId=u-1");
    expect(outcome.text).toContain("page=42");
    expect(outcome.text).toContain("score=0.870");
    expect(outcome.text).toContain("上下文层护栏是这一节的中心概念。");
  });

  test("position 缺失或坏值：页码按 0", async () => {
    const { search } = recorder([hit({ position: undefined })]);
    const outcome = await runSagSearch(search, ["问题"]);

    expect(outcome.hits[0]?.page).toBe(0);
  });

  test("多条 query 一次交出去，rounds 原样传给检索", async () => {
    const { search, calls } = recorder();
    const outcome = await runSagSearch(search, ["上下文窗口", "context window"], 1);

    expect(calls).toStrictEqual([{ queries: ["上下文窗口", "context window"], rounds: 1 }]);
    expect(outcome.queries).toStrictEqual(["上下文窗口", "context window"]);
    expect(outcome.rounds).toBe(1);
    expect(queryLabelOf(outcome.queries)).toBe("上下文窗口 · context window");
  });

  test("正文按码点截 512 字：超长补省略号，恰好 512 不动", async () => {
    const long = "字".repeat(MAX_EVIDENCE_CHARS + 3);
    const { search } = recorder([hit({ content: long })]);
    const outcome = await runSagSearch(search, ["问题"]);
    const [first] = outcome.hits;

    expect(first === undefined ? "" : Array.from(first.text).length).toBe(MAX_EVIDENCE_CHARS + 1);
    expect(first?.text.endsWith("…")).toBe(true);

    const exact = await runSagSearch(
      recorder([hit({ content: "字".repeat(MAX_EVIDENCE_CHARS) })]).search,
      ["问题"],
    );
    expect(exact.hits[0]?.text.endsWith("…")).toBe(false);
  });

  test("条数越界 / 空串 / 超长 / rounds 越界：回文本、不检索", async () => {
    const { search, calls } = recorder();
    const tooMany = Array.from({ length: MAX_QUERIES + 1 }, (_, index) => `问题${String(index)}`);

    expect((await runSagSearch(search, [])).text).toBe(
      `queries 必须是 1–${String(MAX_QUERIES)} 条`,
    );
    expect((await runSagSearch(search, tooMany)).text).toBe(
      `queries 必须是 1–${String(MAX_QUERIES)} 条`,
    );
    expect((await runSagSearch(search, ["问题", " "])).text).toBe("queries 不能有空串");
    expect((await runSagSearch(search, ["字".repeat(MAX_QUERY_CHARS + 1)])).text).toBe(
      `每条 query 不能超过 ${String(MAX_QUERY_CHARS)} 字`,
    );
    expect((await runSagSearch(search, ["问题"], 3)).text).toBe("rounds 只能是 1 或 2");
    expect(calls).toHaveLength(0);
  });

  test("检索不可用：把真原因写进错误文本，标 failure=unavailable", async () => {
    const outcome = await runSagSearch(
      () => Promise.reject(new SearchUnavailableError(new Error("评判超时"))),
      ["问题"],
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.failure).toBe("unavailable");
    expect(outcome.error).toBe("检索不可用：评判超时");
    expect(outcome.text).toBe("检索不可用：评判超时");
    expect(outcome.hits).toStrictEqual([]);
  });

  test("别的失败：原文写进错误文本，标 failure=error", async () => {
    const outcome = await runSagSearch(() => Promise.reject(new Error("索引崩了")), ["问题"]);

    expect(outcome.failure).toBe("error");
    expect(outcome.error).toBe("检索失败：索引崩了");
  });

  test("总时限到点但已有结果：正文注明不完整，ok 仍为 true", async () => {
    const search: SagSearch = () =>
      Promise.resolve({ hits: [hit()], trace: TRACE, truncated: true });

    const outcome = await runSagSearch(search, ["护栏"]);

    expect(outcome.ok).toBe(true);
    expect(outcome.failure).toBeUndefined();
    expect(outcome.text).toContain("unitId=u-1");
    expect(outcome.text).toContain("已达 15s 上限，结果不完整");
  });

  test("总时限到点且一条都没拿到：ok 为 false，标 failure=unavailable，durationMs 是真实耗时", async () => {
    const search: SagSearch = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));

      return { hits: [], trace: TRACE, truncated: true };
    };

    const outcome = await runSagSearch(search, ["护栏"]);

    expect(outcome.ok).toBe(false);
    expect(outcome.failure).toBe("unavailable");
    expect(outcome.text).toBe("检索不可用：已达 15s 上限，没有拿到证据");
    expect(outcome.durationMs).toBeGreaterThanOrEqual(10);
  });

  test("4xx：ok 为 false，文案带 400，不冒充「15s 上限」", async () => {
    const search: SagSearch = () =>
      Promise.reject(
        new SearchUnavailableError(
          new Error('systemone 请求失败：[POST] "https://opencode.ai/x": 400 Bad Request'),
        ),
      );

    const outcome = await runSagSearch(search, ["护栏"]);

    expect(outcome.ok).toBe(false);
    expect(outcome.failure).toBe("unavailable");
    expect(outcome.text).toContain("400 Bad Request");
    expect(outcome.text).not.toContain("15s 上限");
    expect(outcome.error).toBe(outcome.text);
  });

  test("响应解析失败：ok 为 false，文案带真原因", async () => {
    const search: SagSearch = () =>
      Promise.reject(new SearchUnavailableError(new Error("systemone 响应缺少 answers")));

    const outcome = await runSagSearch(search, ["护栏"]);

    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain("缺少 answers");
    expect(outcome.text).not.toContain("15s 上限");
  });

  test("截止时刻交给检索：缺省 15s，可按参数覆盖", async () => {
    const seen: number[] = [];
    const search: SagSearch = (_queries, _rounds, deadlineAt) => {
      seen.push(deadlineAt ?? -1);

      return Promise.resolve(resultOf([hit()]));
    };

    const before = Date.now();
    await runSagSearch(search, ["护栏"]);
    await runSagSearch(search, ["护栏"], 1, 2_000);

    expect(seen[0]).toBeGreaterThanOrEqual(before + SAG_DEADLINE_MS);
    expect(seen[0]).toBeLessThanOrEqual(Date.now() + SAG_DEADLINE_MS);
    expect(seen[1]).toBeGreaterThanOrEqual(before + 2_000);
    expect(seen[1]).toBeLessThanOrEqual(Date.now() + 2_000);
  });

  test("没命中：回一句说明（提示换词并检查范围与索引），ok 仍为 true", async () => {
    const outcome = await runSagSearch(recorder([]).search, ["问题"]);

    expect(outcome.ok).toBe(true);
    expect(outcome.text).toBe(
      "没有检索到与「问题」相关的段落。换同义词或换语言再试；仍为空请检查检索范围与索引。",
    );
  });

  test("内部三段计时：带回 outcome，三段相加等于工具 durationMs", async () => {
    const timing = { beforeJudgeMs: 2, judgeMs: 3, afterJudgeMs: 1, judgeCalls: 2 };
    const search: SagSearch = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));

      return { ...resultOf([hit()]), timing };
    };

    const outcome = await runSagSearch(search, ["问题"]);
    const inner = outcome.inner;
    if (inner === undefined) {
      throw new Error("应带回 inner");
    }

    expect(inner.beforeJudgeMs).toBe(2);
    expect(inner.judgeMs).toBe(3);
    expect(inner.judgeCalls).toBe(2);
    const afterJudgeMs = inner.afterJudgeMs ?? -1;
    expect(afterJudgeMs).toBeGreaterThanOrEqual(0);
    expect(inner.beforeJudgeMs + inner.judgeMs + afterJudgeMs).toBe(outcome.durationMs);
  });

  test("检索没带内部计时：outcome 不编 inner", async () => {
    const outcome = await runSagSearch(recorder().search, ["问题"]);

    expect(outcome.inner).toBeUndefined();
  });
});

describe("createSagTool", () => {
  async function execute(
    options: {
      readonly search: SagSearch;
      readonly canSearch?: () => boolean;
      readonly withOnCall?: boolean;
    },
    params: { readonly queries: string[]; readonly rounds?: 1 | 2 },
  ): Promise<{ readonly onCall: SagOutcome[]; readonly text: string; readonly details: unknown }> {
    const onCall: SagOutcome[] = [];
    const tool = createSagTool({
      search: options.search,
      ...(options.canSearch === undefined ? {} : { canSearch: options.canSearch }),
      ...(options.withOnCall === false ? {} : { onCall: (outcome) => onCall.push(outcome) }),
    });
    const result = await runnerOf(tool).execute(params);
    const block = result.content[0] as { readonly text?: string };

    return { onCall, text: block.text ?? "", details: result.details };
  }

  test("注册名与参数：名字是 sag_search，入参是 queries 数组", () => {
    const tool = createSagTool({ search: recorder().search });

    expect(tool.name).toBe("sag_search");
    expect(tool.description).toContain("通用");
    expect(tool.description).toContain("自然语言");
    expect(tool.description).toContain("跨文件");
    expect(tool.description).toContain("精确匹配");
    expect(tool.description).toContain("中英文等义表述");
    expect(tool.description).toContain("证据足够");
    expect(tool.description).toContain("换词");
    expect(tool.description).not.toContain("本书");
    expect(tool.description).not.toContain("书内");
    expect(tool.description).not.toContain("书里");
    expect(tool.description).toContain(describeOutput(tool.structuredOutputSchema as Schema));
    expect(tool.description).toContain("ok（boolean，必选）：检索是否成功");
    expect(tool.description).toContain("queries（string[]，必选）：一条检索查询");
    expect(tool.description).toContain("hits[].unitId（string，必选）：命中单元标识");
    expect(tool.description).toContain("evidenceIds（string[]，必选）：证据单元标识");
  });

  test("参数 schema：queries 必填、rounds 可选 1/2，且保持开放", () => {
    const tool = createSagTool({ search: recorder().search });
    const params = tool.parameters as {
      readonly required?: string[];
      readonly properties?: Record<
        string,
        { readonly type?: string; readonly anyOf?: { readonly const?: number }[] }
      >;
    };

    expect(params.required).toStrictEqual(["queries"]);
    expect(params.properties?.queries).toMatchObject({ type: "array", minItems: 1, maxItems: 8 });
    expect(params.properties?.rounds?.anyOf?.map((item) => item.const)).toStrictEqual([1, 2]);
    expect(Object.hasOwn(params, "additionalProperties")).toBe(false);
  });

  test("每次调用回调一次：loop 用它发 tool 事件与审计", async () => {
    const { onCall, text } = await execute({ search: recorder().search }, { queries: ["问题"] });

    expect(onCall).toHaveLength(1);
    expect(onCall[0]?.ok).toBe(true);
    expect(onCall[0]?.queries).toStrictEqual(["问题"]);
    expect(onCall[0]?.hits[0]?.unitId).toBe("u-1");
    expect(text).toContain("unitId=u-1");
  });

  test("onCall 缺省也可执行，details 仍带 ok 与 evidenceIds", async () => {
    const result = await execute(
      { search: recorder().search, withOnCall: false },
      { queries: ["问题"] },
    );

    expect(result.text).toContain("unitId=u-1");
    expect(result.details).toMatchObject({ ok: true, evidenceIds: ["u-1"] });
  });

  test("structuredOutput：schema 存在，返回值通过校验，字段形状与反例", async () => {
    const tool = createSagTool({ search: recorder().search });
    expect(tool.structuredOutputSchema).toBeDefined();
    const validator = compile(tool.structuredOutputSchema as object);
    const result = await runnerOf(tool).execute({ queries: ["问题"] });

    expect(result.structuredOutput).toStrictEqual({
      ok: true,
      queries: ["问题"],
      rounds: 2,
      hits: [{ unitId: "u-1", page: 42, score: 0.87 }],
      evidenceIds: ["u-1"],
    });
    expect(validator.check(result.structuredOutput)).toBe(true);
    expect(
      validator.check({ ...(result.structuredOutput as object), ok: "true" }),
    ).toBe(false);
    expect(
      validator.check({ ...(result.structuredOutput as object), hits: [{ unitId: "u-1" }] }),
    ).toBe(false);

    const failedTool = createSagTool({
      search: () => Promise.reject(new Error("索引崩了")),
    });
    const failed = await runnerOf(failedTool).execute({ queries: ["问题"] });

    expect(failed.structuredOutput).toStrictEqual({
      ok: false,
      queries: ["问题"],
      rounds: 2,
      hits: [],
      evidenceIds: [],
    });
    expect(validator.check(failed.structuredOutput)).toBe(true);
  });

  test("预算用完：不检索、回 BUDGET_TEXT，并标 withheld", async () => {
    const { search, calls } = recorder();
    const { onCall, text } = await execute(
      { search, canSearch: () => false },
      { queries: ["问题"] },
    );

    expect(calls).toHaveLength(0);
    expect(text).toBe(BUDGET_TEXT);
    expect(onCall[0]?.ok).toBe(false);
    expect(onCall[0]?.error).toBe(BUDGET_TEXT);
    expect(onCall[0]?.withheld).toBe(true);
  });

  test("details：内部计时透传，失败时带 error", async () => {
    const timing = { beforeJudgeMs: 2, judgeMs: 3, afterJudgeMs: 1, judgeCalls: 2 };
    const okTool = createSagTool({
      search: () => Promise.resolve({ ...resultOf([hit()]), timing }),
    });
    const ok = await runnerOf(okTool).execute({ queries: ["问题"] });

    expect(ok.details).toMatchObject({ ok: true, evidenceIds: ["u-1"] });
    expect(ok.details).toHaveProperty("inner");

    const failedTool = createSagTool({
      search: () => Promise.reject(new SearchUnavailableError(new Error("评判超时"))),
    });
    const failed = await runnerOf(failedTool).execute({ queries: ["问题"] });

    expect(failed.details).toMatchObject({ ok: false, error: "检索不可用：评判超时" });
  });
});
