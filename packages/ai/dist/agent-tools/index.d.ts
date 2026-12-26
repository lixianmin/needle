/**
 * `@needle/ai` 对外入口：`web_search` / `web_fetch` 与通用 SAG 知识检索 `sag_search`。
 *
 * 检索内核在 `agent-tools/sag/`，工具壳在 `agent-tools/sag-search.ts`。
 */
import { type Registry } from "@earendil-works/pi-durable";
import { type WebToolDeps } from "./deps.js";
export { envDeps, type WebToolDeps } from "./deps.js";
export { clampCount, deepseekKey, searchRequest, searchWeb, shapeSearch, type SearchReceipt, type SearchRequest, type SearchResult, } from "./lib/deepseek-search.js";
export { contentKind, shapeFetch, type ContentKind } from "./lib/html.js";
export { type FetchImpl, type FetchReceipt } from "./lib/http.js";
export { DEEPSEEK_KEY_ENV, DEEPSEEK_SEARCH_URL, DEFAULT_MAX_CHARS, DEFAULT_SEARCH_COUNT, FETCH_TIMEOUT_MS, MAX_MAX_CHARS, MAX_REDIRECTS, MAX_RESPONSE_BYTES, MAX_SEARCH_COUNT, } from "./lib/limits.js";
export { clampMaxChars } from "./lib/page.js";
export { truncate } from "./lib/text.js";
export { nextHop, redactUrl, sourceMark, urlCheck } from "./lib/url.js";
export { BUDGET_TEXT, createSagSearch, createSagSearchTool, type CreateSagSearchOptions, type CreateSagSearchToolOptions, createSagTool, hitText, MAX_EVIDENCE_CHARS, MAX_QUERIES, MAX_QUERY_CHARS, pageOf, queryLabelOf, runSagSearch, SAG_DEADLINE_MS, SearchUnavailableError, type SagFailure, type SagHit, type SagInnerTiming, type SagOutcome, type SagRounds, type SagSearch, type SagSearchHit, type SagSearchResult, type SagToolOptions, searchSag, type SearchSagOptions, } from "./sag-search.js";
export { SAG_TOOL_NAME, WEB_FETCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME } from "./names.js";
export { fetchOf, type FetchOutcome, webFetchTool } from "./web-fetch.js";
export { MISSING_KEY_REASON, searchOf, searchTraceOf, type SearchOutcome, WEB_SNIPPET_CHARS, WEB_TRACE_LIMIT, webSearchTool, webTraceOf, type WebResultTrace, type WebTrace, } from "./web-search.js";
export { type AgenticResult, AgenticSearch, type AgenticSearchOptions, type Candidate, chunkOf, type ChunkOfInput, type ChoiceAnswer, CRITERION, DEFAULT_CHUNK_CHARS, DEFAULT_CONTEXT_TOKENS, DEFAULT_MODEL, DEFAULT_OVERLAP_CHARS, DEFAULT_RETRIEVAL, DEFAULT_RETRIES, DEFAULT_TIMEOUT_MS, DEFAULT_TOP_K, type DocumentInput, EN_STOPWORDS, EVIDENCE_THRESHOLDS, EvidenceJudge, evidenceThresholdOf, excerptOf, EXCERPT_CHARS, Expander, FALSE_CRITERION, FtsStore, type FtsStoreOptions, type HopFailure, type HopTrace, type IndexProgress, type IndexStatus, interleave, type Judge, type JudgeResult, LLM_LOG_KEEP_DAYS, LLM_LOG_ROOT, LlmLogStore, MAX_CHUNK_CHARS, mergeBest, MIN_CHUNK_CHARS, type NoulAnswer, OPENCODE_ENDPOINTS, OPENCODE_MODEL, OPENCODE_SESSION_HEADER, OPENCODE_SYSTEMONE_PATH, OpenCodeClient, type OpenCodeClientOptions, overlapCharsOf, type ParentTextResolver, parseRewriteQuery, type PreparedChunk, type PreparedDocument, rank, type RetrievalCandidateTrace, type RetrievalOptions, type RetrievalRoundFailure, type RetrievalRoundTrace, type RetrievalTrace, retrieve, retrieveShallow2, retrievalTraceOf, type RetrieveOptions, type RetrieveResult, type RetrieveShallow2Options, REWRITE_EVIDENCE_LIMIT, REWRITE_EVIDENCE_TEXT_CHARS, REWRITE_MAX_QUERY_CHARS, REWRITE_MAX_TOKENS, REWRITE_PROMPT_VERSION, REWRITE_SYSTEM_PROMPT, REWRITE_TIMEOUT_MS, type RewriteLlm, type RewriteLlmMessage, type RewriteLlmRequest, type RewriteLlmResult, type RewriteLlmUsage, type RewriteOptions, type RewriteOutcome, rewriteQueryFromLlm, rewriteUserMessageOf, type SagScorer, SCORE_NOTE, type ScoreAnswer, type SearchOptions, type SearchScope, SearchTrace, SiliconflowClient, type SiliconflowClientOptions, type StoredFile, SYSTEMONE_ENDPOINTS, SystemOneClient, type SystemOneClientKind, type SystemOneClientOptions, type SystemOneQuestion, type SystemOneQuestions, type SystemOneRequestOptions, systemOneClientKindOf, type Term, Tokenizer, TRUE_CRITERION, weightedTokenCount, ZH_STOPWORDS, } from "./sag/index.js";
/** 注册两个联网工具：一个函数，免得调用方记两条注册顺序（先 web_search 后 web_fetch）。 */
export declare function registerWebTools(registry: Registry, deps?: WebToolDeps): void;
//# sourceMappingURL=index.d.ts.map