/**
 * `@needle/agent-tools` 对外入口：`web_search` / `web_fetch` 与通用 SAG 知识检索 `sag_search` 三个可复用工具。
 *
 * 判定层（URL 白名单、重定向逐跳复验、2 MiB 上限、DeepSeek 搜索）在 `lib/fetch.ts`，
 * 工具文件只做参数夹取、日志与回执转发。
 */
import { defineExtension, type Registry } from "@earendil-works/pi-durable";

import { envDeps, type WebToolDeps } from "./deps.js";
import { webFetchTool } from "./web-fetch.js";
import { webSearchTool } from "./web-search.js";

export { envDeps, type WebToolDeps } from "./deps.js";
export {
  clampCount,
  clampMaxChars,
  contentKind,
  deepseekKey,
  DEEPSEEK_KEY_ENV,
  DEEPSEEK_SEARCH_URL,
  DEFAULT_MAX_CHARS,
  DEFAULT_SEARCH_COUNT,
  FETCH_TIMEOUT_MS,
  MAX_MAX_CHARS,
  MAX_REDIRECTS,
  MAX_RESPONSE_BYTES,
  MAX_SEARCH_COUNT,
  nextHop,
  redactUrl,
  searchRequest,
  searchWeb,
  shapeFetch,
  shapeSearch,
  sourceMark,
  truncate,
  urlCheck,
  type ContentKind,
  type FetchImpl,
  type FetchReceipt,
  type SearchReceipt,
  type SearchRequest,
  type SearchResult,
} from "./lib/fetch.js";
export {
  BUDGET_TEXT,
  createSagTool,
  hitText,
  MAX_EVIDENCE_CHARS,
  MAX_QUERIES,
  MAX_QUERY_CHARS,
  pageOf,
  queryLabelOf,
  runSagSearch,
  SAG_DEADLINE_MS,
  SearchUnavailableError,
  type SagFailure,
  type SagHit,
  type SagInnerTiming,
  type SagOutcome,
  type SagRounds,
  type SagSearch,
  type SagSearchHit,
  type SagSearchResult,
  type SagToolOptions,
} from "./sag.js";
export { SAG_TOOL_NAME, WEB_FETCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME } from "./names.js";
export { fetchOf, type FetchOutcome, webFetchTool } from "./web-fetch.js";
export {
  MISSING_KEY_REASON,
  searchOf,
  searchTraceOf,
  type SearchOutcome,
  WEB_SNIPPET_CHARS,
  WEB_TRACE_LIMIT,
  webSearchTool,
  webTraceOf,
  type WebResultTrace,
  type WebTrace,
} from "./web-search.js";

/** 注册两个联网工具：一个函数，免得调用方记两条注册顺序（先 web_search 后 web_fetch）。 */
export function registerWebTools(registry: Registry, deps: WebToolDeps = envDeps()): void {
  registry.install(
    defineExtension({
      name: "web-tools",
      tools: [webSearchTool(deps), webFetchTool(deps)],
    }),
  );
}
