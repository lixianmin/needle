/**
 * `@needle/ai/node` 入口：根入口的全部导出 + Node/Bun 专属的 `sag_search` 工具壳与 SAG 检索内核。
 */
export { AgenticSearch, chunkOf, CRITERION, DEFAULT_CHUNK_CHARS, DEFAULT_OVERLAP_CHARS, DEFAULT_RETRIEVAL, DEFAULT_TOP_K, EN_STOPWORDS, EVIDENCE_THRESHOLDS, EvidenceJudge, evidenceThresholdOf, EXCERPT_CHARS, excerptOf, Expander, FALSE_CRITERION, FtsStore, interleave, JevClassifier, LLM_LOG_KEEP_DAYS, LLM_LOG_ROOT, LlmLogStore, MAX_CHUNK_CHARS, mergeBest, MIN_CHUNK_CHARS, overlapCharsOf, pageOf, parseRewriteQuery, rank, retrievalTraceOf, retrieve, retrieveShallow2, REWRITE_EVIDENCE_LIMIT, REWRITE_EVIDENCE_TEXT_CHARS, REWRITE_MAX_QUERY_CHARS, REWRITE_MAX_TOKENS, REWRITE_PROMPT_VERSION, REWRITE_SYSTEM_PROMPT, REWRITE_TIMEOUT_MS, rewriteQueryFromLlm, rewriteUserMessageOf, SCORE_NOTE, SearchTrace, SearchUnavailableError, Tokenizer, TRUE_CRITERION, weightedTokenCount, ZH_STOPWORDS, } from "./agent-tools/sag/index.js";
export { BUDGET_TEXT, createSagSearch, createSagSearchTool, createSagTool, hitText, MAX_EVIDENCE_CHARS, MAX_QUERIES, MAX_QUERY_CHARS, queryLabelOf, runSagSearch, SAG_DEADLINE_MS, SAG_SEARCH_TOOL_NAME, searchSag, } from "./agent-tools/sag-search.js";
export * from "./index.js";
