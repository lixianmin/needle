/**
 * `web_search` 工具：key 检查、参数夹取、日志与 DeepSeek 搜索实现都在本文件。
 */
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, int, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { webx } from "@needle/got";
import { logo } from "@needle/logo";

import { envDeps, type WebToolDeps } from "./deps.js";
import {
  DEEPSEEK_KEY_ENV,
  DEEPSEEK_SEARCH_URL,
  DEFAULT_MAX_CHARS,
  DEFAULT_SEARCH_COUNT,
  FETCH_TIMEOUT_MS,
  MAX_SEARCH_COUNT,
  MISSING_KEY_REASON,
} from "./lib/limits.js";
import { describeOutput } from "./lib/describe-output.js";
import type { FetchImpl } from "./lib/page.js";
import { fail, type Failure } from "./lib/result.js";
import { truncate } from "./lib/text.js";
import { redactUrl } from "./lib/url.js";
import { WEB_SEARCH_TOOL_NAME } from "./names.js";

/** 工具名常量在这里也转出一份；`index.ts` 实际取 `names.ts`。 */
export { WEB_SEARCH_TOOL_NAME };

/** 缺 key 的唯一说法：不静默换源，也不发一次必然 401 的请求。 */
export { MISSING_KEY_REASON };

const SEARCH_PARAMS = obj(
  {
    query: str({ description: "搜索词" }),
    count: opt(int({ description: "返回条数（默认 5，上限 10）" })),
  },
  { open: true },
);

/** `web_search` 的入参。 */
type WebSearchParams = Static<typeof SEARCH_PARAMS>;

const WEB_SEARCH_RESULT_SCHEMA = obj({
  title: str({ description: "结果标题" }),
  url: str({ description: "结果链接" }),
  snippet: str({ description: "结果摘要" }),
  publishedAt: opt(str({ description: "发布时间（有则给出）" })),
});

const WEB_SEARCH_STRUCTURED_OUTPUT_SCHEMA = obj({
  count: int({ description: "接口返回的总条数" }),
  results: arr(WEB_SEARCH_RESULT_SCHEMA, { description: "前几条结果" }),
});

/** 一条搜索结果的形状：trace、回执与结果共用这一处定义。 */
export type WebSearchResult = {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly publishedAt?: string;
};

/** 一次搜索的 trace：总条数 + 前几条结果。 */
export interface WebSearchTrace {
  readonly count: number;
  readonly results: readonly WebSearchResult[];
}

/**
 * 思考过程最多列几条结果。
 *
 * 5 是「一眼看清搜到了什么」与体积的折中（单条消息的 trace 增量目标 < 2KB）：
 * 再多就变成把搜索结果搬家，想看全的点链接去原页面。
 */
export const WEB_SEARCH_TRACE_LIMIT = 5;

/**
 * 单条摘要的字数上限。
 *
 * 120 是「窄屏两行说清是哪条」的经验值；摘要再长就把 trace 撑成半篇正文，而正文不进 trace。
 */
export const WEB_SEARCH_SNIPPET_CHARS = 120;

/** 一次搜索的结果：`missingKey` 单列，因为缺 key 与调用失败的日志文案不同。 */
export type WebSearchOutcome =
  | { readonly ok: true; readonly text: string; readonly results: readonly WebSearchResult[] }
  | { readonly ok: false; readonly reason: string; readonly missingKey: boolean };

/** DeepSeek 搜索回执：成功的正文与结果，或失败原因。 */
export type WebSearchReceipt =
  | { readonly ok: true; readonly text: string; readonly results: readonly WebSearchResult[] }
  | Failure;

type WebSearchEntry = {
  readonly title: string;
  readonly url: string;
  readonly summary: string;
  readonly date: string;
};

export function clampCount(raw: number | undefined): number {
  return raw === undefined
    ? DEFAULT_SEARCH_COUNT
    : Math.min(Math.max(1, Math.trunc(raw)), MAX_SEARCH_COUNT);
}

export function deepseekKey(env: Readonly<Record<string, string | undefined>>): string {
  return (env[DEEPSEEK_KEY_ENV] ?? "").trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneLine(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function entryBody(item: Record<string, unknown>): string {
  return [item.summary, item.snippet, item.content].map(oneLine).find((text) => text !== "") ?? "";
}

function toEntry(item: unknown): WebSearchEntry | null {
  const record = isRecord(item);
  const url = record ? oneLine(item.url) : "";
  const title = record ? oneLine(item.title) : "";

  return record && url !== ""
    ? { title: title === "" ? url : title, url, summary: entryBody(item), date: oneLine(item.date) }
    : null;
}

function searchEntries(
  payload: unknown,
): { readonly ok: true; readonly entries: readonly WebSearchEntry[] } | Failure {
  if (!isRecord(payload)) {
    return fail("DeepSeek 返回的不是 JSON 对象");
  }

  const results = payload.results;
  if (!Array.isArray(results)) {
    return fail(
      results === undefined
        ? "DeepSeek 响应缺 results（接口形状变了，不猜）"
        : "DeepSeek 响应的 results 不是数组（接口形状变了，不猜）",
    );
  }

  const entries = results.map(toEntry).filter((entry): entry is WebSearchEntry => entry !== null);

  return { ok: true, entries };
}

function renderEntry(entry: WebSearchEntry, index: number): string {
  const extra = `${entry.summary === "" ? "" : `\n   摘要：${entry.summary}`}${entry.date === "" ? "" : `\n   时间：${entry.date}`}`;

  return `${index + 1}. ${entry.title}\n   ${entry.url}${extra}`;
}

function resultOf(entry: WebSearchEntry): WebSearchResult {
  return {
    title: entry.title,
    url: entry.url,
    snippet: entry.summary,
    ...(entry.date === "" ? {} : { publishedAt: entry.date }),
  };
}

/**
 * 把搜索响应裁成日志/工具可用的文本：返回结构化结果与拼接正文。
 * 不把响应正文拼进错误原因（可能是任意内容，也会把错误变噪声）。
 */
export function shapeSearch(payload: unknown, maxChars: number): WebSearchReceipt {
  const parsed = searchEntries(payload);
  if (!parsed.ok) {
    return parsed;
  }

  const results = parsed.entries.map(resultOf);

  return parsed.entries.length === 0
    ? { ok: true, text: "无结果（DeepSeek 搜索没有返回条目）", results }
    : { ok: true, text: truncate(parsed.entries.map(renderEntry).join("\n"), maxChars), results };
}

export async function searchWeb(
  fetchImpl: FetchImpl,
  key: string,
  query: string,
  count: number,
  maxChars: number,
  cancel?: AbortSignal,
): Promise<WebSearchReceipt> {
  // webx 在收到 signal 时不再挂自己的超时计时器：这里先合并取消与 15s 超时，两个都保留。
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const signal = cancel === undefined ? timeout : AbortSignal.any([cancel, timeout]);

  const result = await webx.post<unknown>(DEEPSEEK_SEARCH_URL, {
    headers: { Authorization: `Bearer ${key}` },
    body: { query, count, need_content: true },
    retry: 0,
    fetch: fetchImpl as typeof fetch,
    signal,
  });
  if (result.error !== null) {
    return fail(result.error.message);
  }

  const { data } = result.response;
  // webx 解析失败会退回原文字符串；沿用「返回的不是 JSON」这一句，不让它混成形状错误。
  if (typeof data === "string") {
    try {
      JSON.parse(data);
    } catch {
      return fail("DeepSeek 返回的不是 JSON");
    }
  }

  return shapeSearch(data, maxChars);
}

/** 按码点截断摘要，超长补「…」。只影响 trace：给模型的 `text` 用不截断的原文。 */
function clipSnippet(text: string): string {
  const chars = Array.from(text);

  return chars.length > WEB_SEARCH_SNIPPET_CHARS
    ? `${chars.slice(0, WEB_SEARCH_SNIPPET_CHARS).join("")}…`
    : text;
}

/**
 * 搜索结果 → 工具 `details` 里的 trace：前 {@link WEB_SEARCH_TRACE_LIMIT} 条，摘要截短，URL 脱敏。
 *
 * 脱敏是必须的：`details` 会随 `step` 帧出去、也会落 `chat_message.steps`，带 `user:pass@`
 * 的地址一旦落库就是永久的凭据泄漏（与日志同一个口径，见 `redactUrl`）。
 * `count` 保留接口返回的总条数，前端才能说「还有 N 条」。
 */
export function searchTraceOf(results: readonly WebSearchResult[]): WebSearchTrace {
  return {
    count: results.length,
    results: results.slice(0, WEB_SEARCH_TRACE_LIMIT).map((result): WebSearchResult => ({
      title: result.title,
      url: redactUrl(result.url),
      snippet: clipSnippet(result.snippet),
      ...(result.publishedAt === undefined ? {} : { publishedAt: result.publishedAt }),
    })),
  };
}

/**
 * 工具 `details` → trace：形状不对就不填（`web_fetch` 的 `details` 是空对象，旧帧也可能没有）。
 *
 * 判据只有「`count` 是数、`results` 是数组」两条：别的字段坏了只是少显示几行，不拓到整条回答。
 */
export function webTraceOf(details: unknown): WebSearchTrace | undefined {
  if (typeof details !== "object" || details === null) {
    return undefined;
  }

  const trace = details as Partial<WebSearchTrace>;

  return typeof trace.count === "number" && Array.isArray(trace.results)
    ? { count: trace.count, results: trace.results }
    : undefined;
}

/**
 * 搜一次，不抛也不打日志：只把入参夹取做完，日志留给 {@link webSearchTool}。
 *
 * 缺 key 早于任何请求：不静默换源，也不发一次必然 401 的请求。
 */
export async function searchOf(
  deps: WebToolDeps,
  params: WebSearchParams,
  signal?: AbortSignal,
): Promise<WebSearchOutcome> {
  const key = deps.keyOf();
  if (key === "") {
    return { ok: false, reason: MISSING_KEY_REASON, missingKey: true };
  }

  const receipt = await searchWeb(
    deps.fetchImpl,
    key,
    params.query,
    clampCount(params.count),
    DEFAULT_MAX_CHARS,
    signal,
  );

  return receipt.ok
    ? { ok: true, text: receipt.text, results: receipt.results }
    : { ok: false, reason: receipt.reason, missingKey: false };
}

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** 把 trace 收窄成纯 JSON 形状：字段逐项拷贝，不靠 `as never` 绕过类型检查。 */
function jsonDetailsOf(trace: WebSearchTrace): JsonValue {
  return {
    count: trace.count,
    results: trace.results.map((result) => ({
      title: result.title,
      url: result.url,
      snippet: result.snippet,
      ...(result.publishedAt === undefined ? {} : { publishedAt: result.publishedAt }),
    })),
  };
}

export function webSearchTool(
  deps: WebToolDeps = envDeps(),
): ToolRegistration<typeof SEARCH_PARAMS> {
  return defineTool({
    name: WEB_SEARCH_TOOL_NAME,
    description: `搜索网页获取相关结果：入参 query 是搜索词，count 是返回条数（默认 5，上限 10），结果整体会截断以控制长度。无结果时明确返回「无结果」，失败时返回可读的错误原因。出参：${describeOutput(WEB_SEARCH_STRUCTURED_OUTPUT_SCHEMA)}`,
    parameters: SEARCH_PARAMS,
    structuredOutputSchema: WEB_SEARCH_STRUCTURED_OUTPUT_SCHEMA,
    async execute(params: Static<typeof SEARCH_PARAMS>, _api, context) {
      const startedAt = performance.now();
      const outcome = await searchOf(deps, params, context.abortSignal);
      const durationMs = Math.round(performance.now() - startedAt);

      if (!outcome.ok) {
        if (outcome.missingKey) {
          logo.warn("web_search 缺 key", { tool: "web_search", url: DEEPSEEK_SEARCH_URL });
        } else {
          logo.warn("web_search 失败", {
            tool: "web_search",
            url: DEEPSEEK_SEARCH_URL,
            durationMs,
            reason: outcome.reason,
          });
        }

        throw new Error(outcome.reason);
      }

      // 搜索回执只有文本，没有 HTTP 状态与字节数；这两个字段只由 web_fetch 的日志给。
      logo.info("web_search", { tool: "web_search", url: DEEPSEEK_SEARCH_URL, durationMs });

      const trace = jsonDetailsOf(searchTraceOf(outcome.results));

      return {
        output: [{ type: "text" as const, text: outcome.text }],
        structuredOutput: trace,
        // 结果只进 details（思考过程 / 审计），不回灌模型上下文：`output` 一个字都没变
        details: trace,
      };
    },
  });
}
