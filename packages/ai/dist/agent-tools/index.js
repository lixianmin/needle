/**
 * `@needle/ai` 对外入口：`web_search` / `web_fetch` 与通用 SAG 知识检索 `sag_search`。
 *
 * 检索内核在 `agent-tools/sag/`，工具壳在 `agent-tools/sag-search.ts`。
 */
import { defineExtension } from "@earendil-works/pi-durable";
import { envDeps } from "./deps.js";
import { webFetchTool } from "./web-fetch.js";
import { webSearchTool } from "./web-search.js";
export { envDeps } from "./deps.js";
export { clampCount, deepseekKey, searchRequest, searchWeb, shapeSearch, } from "./lib/deepseek-search.js";
export { contentKind, shapeFetch } from "./lib/html.js";
export {} from "./lib/http.js";
export { DEEPSEEK_KEY_ENV, DEEPSEEK_SEARCH_URL, DEFAULT_MAX_CHARS, DEFAULT_SEARCH_COUNT, FETCH_TIMEOUT_MS, MAX_MAX_CHARS, MAX_REDIRECTS, MAX_RESPONSE_BYTES, MAX_SEARCH_COUNT, } from "./lib/limits.js";
export { clampMaxChars } from "./lib/page.js";
export { truncate } from "./lib/text.js";
export { nextHop, redactUrl, sourceMark, urlCheck } from "./lib/url.js";
export { BUDGET_TEXT, createSagSearch, createSagSearchTool, createSagTool, hitText, MAX_EVIDENCE_CHARS, MAX_QUERIES, MAX_QUERY_CHARS, pageOf, queryLabelOf, runSagSearch, SAG_DEADLINE_MS, SearchUnavailableError, searchSag, } from "./sag-search.js";
export { SAG_TOOL_NAME, WEB_FETCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME } from "./names.js";
export { fetchOf, webFetchTool } from "./web-fetch.js";
export { MISSING_KEY_REASON, searchOf, searchTraceOf, WEB_SNIPPET_CHARS, WEB_TRACE_LIMIT, webSearchTool, webTraceOf, } from "./web-search.js";
export { AgenticSearch, chunkOf, CRITERION, DEFAULT_CHUNK_CHARS, DEFAULT_CONTEXT_TOKENS, DEFAULT_MODEL, DEFAULT_OVERLAP_CHARS, DEFAULT_RETRIEVAL, DEFAULT_RETRIES, DEFAULT_TIMEOUT_MS, DEFAULT_TOP_K, EN_STOPWORDS, EVIDENCE_THRESHOLDS, EvidenceJudge, evidenceThresholdOf, excerptOf, EXCERPT_CHARS, Expander, FALSE_CRITERION, FtsStore, interleave, LLM_LOG_KEEP_DAYS, LLM_LOG_ROOT, LlmLogStore, MAX_CHUNK_CHARS, mergeBest, MIN_CHUNK_CHARS, OPENCODE_ENDPOINTS, OPENCODE_MODEL, OPENCODE_SESSION_HEADER, OPENCODE_SYSTEMONE_PATH, OpenCodeClient, overlapCharsOf, parseRewriteQuery, rank, retrieve, retrieveShallow2, retrievalTraceOf, REWRITE_EVIDENCE_LIMIT, REWRITE_EVIDENCE_TEXT_CHARS, REWRITE_MAX_QUERY_CHARS, REWRITE_MAX_TOKENS, REWRITE_PROMPT_VERSION, REWRITE_SYSTEM_PROMPT, REWRITE_TIMEOUT_MS, rewriteQueryFromLlm, rewriteUserMessageOf, SCORE_NOTE, SearchTrace, SiliconflowClient, SYSTEMONE_ENDPOINTS, SystemOneClient, systemOneClientKindOf, Tokenizer, TRUE_CRITERION, weightedTokenCount, ZH_STOPWORDS, } from "./sag/index.js";
/** 注册两个联网工具：一个函数，免得调用方记两条注册顺序（先 web_search 后 web_fetch）。 */
export function registerWebTools(registry, deps = envDeps()) {
    registry.install(defineExtension({
        name: "web-tools",
        tools: [webSearchTool(deps), webFetchTool(deps)],
    }));
}
