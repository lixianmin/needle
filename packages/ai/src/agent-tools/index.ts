/**
 * 浏览器安全的 web 工具 barrel：只导出 deps、工具名、web-fetch / web-search 与 lib 辅助。
 *
 * Node/Bun 专属的 SAG 检索在 `src/node.ts` 导出。
 */
export { envDeps, type WebToolDeps } from "./deps.js";
export { describeOutput } from "./lib/describe-output.js";
export { type ContentKind, contentKind, shapeFetch } from "./lib/html.js";
export {
  DEEPSEEK_KEY_ENV,
  DEEPSEEK_SEARCH_URL,
  DEFAULT_MAX_CHARS,
  DEFAULT_SEARCH_COUNT,
  FETCH_TIMEOUT_MS,
  MAX_MAX_CHARS,
  MAX_RESPONSE_BYTES,
  MAX_SEARCH_COUNT,
} from "./lib/limits.js";
export { clampMaxChars, type FetchImpl, type FetchReceipt } from "./lib/page.js";
export { truncate } from "./lib/text.js";
export { redactUrl, sourceMark, urlCheck } from "./lib/url.js";
export { WEB_FETCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME } from "./names.js";
export { fetchOf, type FetchOutcome, webFetchTool } from "./web-fetch.js";
export {
  clampCount,
  deepseekKey,
  MISSING_KEY_REASON,
  searchOf,
  searchTraceOf,
  searchWeb,
  shapeSearch,
  WEB_SEARCH_SNIPPET_CHARS,
  WEB_SEARCH_TRACE_LIMIT,
  type WebSearchOutcome,
  type WebSearchReceipt,
  type WebSearchResult,
  webSearchTool,
  type WebSearchTrace,
  webTraceOf,
} from "./web-search.js";
