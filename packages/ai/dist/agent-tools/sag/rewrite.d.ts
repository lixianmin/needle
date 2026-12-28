import type { Candidate } from "./types.js";
/** 固定改写参数。 */
export declare const REWRITE_MAX_QUERY_CHARS = 200;
export declare const REWRITE_EVIDENCE_LIMIT = 10;
export declare const REWRITE_EVIDENCE_TEXT_CHARS = 512;
export declare const REWRITE_MAX_TOKENS = 256;
export declare const REWRITE_TIMEOUT_MS = 30000;
export declare const REWRITE_PROMPT_VERSION = "shallow2-rewrite-v1";
/** 固定的系统提示词。 */
export declare const REWRITE_SYSTEM_PROMPT: string;
/** 改写 LLM 的最小客户端形状（不依赖 teacher 的 LlmClient）。 */
export type RewriteLlmMessage = {
    readonly role: "system" | "user" | "assistant";
    readonly content: string;
};
export type RewriteLlmRequest = {
    readonly messages: readonly RewriteLlmMessage[];
    readonly requestId?: string;
    readonly json?: boolean;
    readonly maxTokens?: number;
    readonly temperature?: number;
    readonly thinking?: "enabled" | "disabled";
    readonly signal?: AbortSignal;
};
export type RewriteLlmUsage = {
    readonly prompt_tokens: number;
    readonly completion_tokens: number;
    readonly reasoning_tokens?: number;
    readonly estimated?: boolean;
};
export type RewriteLlmResult = {
    readonly json: unknown;
    readonly usage: RewriteLlmUsage;
    readonly model?: string;
};
export declare class RewriteLlm {
    private readonly _model;
    private readonly _complete;
    constructor(options: {
        readonly model?: string;
        readonly complete: (request: RewriteLlmRequest) => Promise<RewriteLlmResult>;
    });
    get model(): string | undefined;
    complete(request: RewriteLlmRequest): Promise<RewriteLlmResult>;
}
export type RewriteOutcome = {
    readonly query: string;
    readonly fallback: boolean;
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly durationMs: number;
    readonly error?: string;
};
export type RewriteOptions = {
    readonly requestId?: string;
    readonly timeoutMs?: number;
};
/** 与评测同口径的加权 token 估算：ASCII 记 1/4，非 ASCII 记 1。 */
export declare function weightedTokenCount(text: string): number;
/** 证据列表 → 改写提示词正文：score / title / heading / text（截断 512 字）。 */
export declare function rewriteUserMessageOf(question: string, evidence: readonly Candidate[]): string;
/** 固定解析口径：JSON 对象 {"query": string}；空串 / 超 200 字 / 形状不对都算非法。 */
export declare function parseRewriteQuery(json: unknown): string | null;
/**
 * 调聊天模型生成下一跳 query。缺 key / 超时 / 非法输出 / 抛错都回退原问题；
 * 不抛出，调用方拿到结果后继续第二轮检索。
 */
export declare function rewriteQueryFromLlm(llm: RewriteLlm | null, question: string, evidence: readonly Candidate[], options?: RewriteOptions): Promise<RewriteOutcome>;
//# sourceMappingURL=rewrite.d.ts.map