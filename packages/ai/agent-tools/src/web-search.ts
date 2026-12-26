/**
 * `web_search` 工具：判定层在 `lib/fetch.ts`，本文件只做 key 检查、参数夹取与日志。
 */
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { int, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { logo } from "@needle/logo";

import { envDeps, type WebToolDeps } from "./deps.js";
import {
  clampCount,
  DEEPSEEK_SEARCH_URL,
  DEFAULT_MAX_CHARS,
  MISSING_KEY_REASON,
  redactUrl,
  type SearchResult,
  searchWeb,
} from "./lib/fetch.js";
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
type SearchParams = Static<typeof SEARCH_PARAMS>;

/** 一条搜索结果的 trace 形状。 */
export interface WebResultTrace {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly publishedAt?: string;
}

/** 一次搜索的 trace：总条数 + 前几条结果。 */
export interface WebTrace {
  readonly count: number;
  readonly results: readonly WebResultTrace[];
}

/**
 * 思考过程最多列几条结果。
 *
 * 5 是「一眼看清搜到了什么」与体积的折中（单条消息的 trace 增量目标 < 2KB）：
 * 再多就变成把搜索结果搬家，想看全的点链接去原页面。
 */
export const WEB_TRACE_LIMIT = 5;

/**
 * 单条摘要的字数上限。
 *
 * 120 是「窄屏两行说清是哪条」的经验值；摘要再长就把 trace 撑成半篇正文，而正文不进 trace。
 */
export const WEB_SNIPPET_CHARS = 120;

/** 一次搜索的结果：`missingKey` 单列，因为缺 key 与调用失败的日志文案不同。 */
export type SearchOutcome =
  | { readonly ok: true; readonly text: string; readonly results: readonly SearchResult[] }
  | { readonly ok: false; readonly reason: string; readonly missingKey: boolean };

/** 按码点截断摘要，超长补「…」。只影响 trace：给模型的 `text` 用不截断的原文。 */
function clipSnippet(text: string): string {
  const chars = Array.from(text);

  return chars.length > WEB_SNIPPET_CHARS ? `${chars.slice(0, WEB_SNIPPET_CHARS).join("")}…` : text;
}

/**
 * 搜索结果 → 工具 `details` 里的 trace：前 {@link WEB_TRACE_LIMIT} 条，摘要截短，URL 脱敏。
 *
 * 脱敏是必须的：`details` 会随 `step` 帧出去、也会落 `chat_message.steps`，带 `user:pass@`
 * 的地址一旦落库就是永久的凭据泄漏（与日志同一个口径，见 `redactUrl`）。
 * `count` 保留接口返回的总条数，前端才能说「还有 N 条」。
 */
export function searchTraceOf(results: readonly SearchResult[]): WebTrace {
  return {
    count: results.length,
    results: results.slice(0, WEB_TRACE_LIMIT).map((result): WebResultTrace => ({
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
export function webTraceOf(details: unknown): WebTrace | undefined {
  if (typeof details !== "object" || details === null) {
    return undefined;
  }

  const trace = details as Partial<WebTrace>;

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
  params: SearchParams,
  signal?: AbortSignal,
): Promise<SearchOutcome> {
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
function jsonDetailsOf(trace: WebTrace): JsonValue {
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
    description:
      "走 DeepSeek 搜索（POST https://api.deepseek.com/v1/tools/search）搜一次网页：每条给标题 / URL / 正文 / 发布时间，正文按 summary → snippet → content 三级兜底，整体截断到 20000 字符（入参只有 query / count，条数夹在 1～10，不开放 maxChars，免得把上下文交给调用方随手放大）。密钥只从环境变量 DEEPSEEK_API_KEY 读、只进 Authorization 头，不进日志与回执；没配 key 直接报错，不回落到别的搜索源。空结果明确说「无结果」。",
    parameters: SEARCH_PARAMS,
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

      return {
        output: [{ type: "text" as const, text: outcome.text }],
        // 结果只进 details（思考过程 / 审计），不回灌模型上下文：`output` 一个字都没变
        details: jsonDetailsOf(searchTraceOf(outcome.results)),
      };
    },
  });
}
