/**
 * `agent-tools/sag` 对外入口：存储、分词、扩展、评判、两轮检索与通用 retrieve。
 *
 * 本目录不依赖 pi-durable / pi-schema，工具壳与内核分开。
 */
export {
  type ChoiceAnswer,
  DEFAULT_CONTEXT_TOKENS,
  DEFAULT_MODEL,
  DEFAULT_RETRIES,
  DEFAULT_TIMEOUT_MS,
  LLM_LOG_KEEP_DAYS,
  LLM_LOG_ROOT,
  LlmLogStore,
  type NoulAnswer,
  OPENCODE_ENDPOINTS,
  OPENCODE_MODEL,
  OPENCODE_SESSION_HEADER,
  OPENCODE_SYSTEMONE_PATH,
  OpenCodeClient,
  type OpenCodeClientOptions,
  type ScoreAnswer,
  type StoredFile,
  SiliconflowClient,
  type SiliconflowClientOptions,
  SYSTEMONE_ENDPOINTS,
  SystemOneClient,
  type SystemOneClientKind,
  type SystemOneClientOptions,
  type SystemOneQuestion,
  type SystemOneQuestions,
  type SystemOneRequestOptions,
  systemOneClientKindOf,
} from "../../providers/index.js";
export {
  chunkOf,
  type ChunkOfInput,
  DEFAULT_CHUNK_CHARS,
  DEFAULT_OVERLAP_CHARS,
  MAX_CHUNK_CHARS,
  MIN_CHUNK_CHARS,
  overlapCharsOf,
} from "./chunker.js";
export { SearchUnavailableError } from "./errors.js";
export { Expander } from "./expander.js";
export {
  CRITERION,
  EvidenceJudge,
  FALSE_CRITERION,
  type Judge,
  type JudgeResult,
  SCORE_NOTE,
  TRUE_CRITERION,
} from "./judge.js";
export {
  DEFAULT_TOP_K,
  type ParentTextResolver,
  type RetrieveOptions,
  type RetrieveResult,
  type RetrieveShallow2Options,
  type SagScorer,
  retrieve,
  retrieveShallow2,
} from "./retrieve.js";
export {
  parseRewriteQuery,
  REWRITE_EVIDENCE_LIMIT,
  REWRITE_EVIDENCE_TEXT_CHARS,
  REWRITE_MAX_QUERY_CHARS,
  REWRITE_MAX_TOKENS,
  REWRITE_PROMPT_VERSION,
  REWRITE_SYSTEM_PROMPT,
  REWRITE_TIMEOUT_MS,
  type RewriteLlm,
  type RewriteLlmMessage,
  type RewriteLlmRequest,
  type RewriteLlmResult,
  type RewriteLlmUsage,
  type RewriteOptions,
  type RewriteOutcome,
  rewriteQueryFromLlm,
  rewriteUserMessageOf,
  weightedTokenCount,
} from "./rewrite.js";
export {
  type AgenticResult,
  AgenticSearch,
  type AgenticSearchOptions,
  interleave,
  mergeBest,
  rank,
  type SearchScope,
} from "./search.js";
export { SearchTrace } from "./search-trace.js";
export { EN_STOPWORDS, ZH_STOPWORDS } from "./stopwords.js";
export {
  FtsStore,
  type FtsStoreOptions,
  type IndexProgress,
  type IndexStatus,
  type PreparedChunk,
  type PreparedDocument,
  type SearchOptions,
} from "./store.js";
export { Tokenizer } from "./tokenizer.js";
export {
  EVIDENCE_THRESHOLDS,
  evidenceThresholdOf,
  excerptOf,
  EXCERPT_CHARS,
  pageOf,
  type RetrievalCandidateTrace,
  type RetrievalRoundFailure,
  type RetrievalRoundTrace,
  type RetrievalTrace,
  retrievalTraceOf,
} from "./trace.js";
export {
  type Candidate,
  type ChunkInput,
  DEFAULT_RETRIEVAL,
  type DocumentInput,
  type HopFailure,
  type HopTrace,
  type RetrievalOptions,
  type SagInnerTiming,
  type Term,
} from "./types.js";
