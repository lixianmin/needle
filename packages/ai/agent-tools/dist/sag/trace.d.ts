/**
 * SAG 检索内核的 trace → 通用对外形状：不依赖 teacher 的 chat trace 或业务配置。
 */
import type { SystemOneClientKind } from "./providers/system-one.js";
import type { SearchTrace } from "./search-trace.js";
/** 候选摘要的字数上限。 */
export declare const EXCERPT_CHARS = 80;
/** 段落 → 摘要：去首尾空白，按码点超 `EXCERPT_CHARS` 截断并补省略号。 */
export declare function excerptOf(text: string): string;
export type RetrievalCandidateTrace = {
    readonly unitId: string;
    readonly page: number;
    readonly bm25: number;
    readonly score: number | null;
    readonly excerpt?: string;
};
export type RetrievalRoundFailure = "deadline" | "timeout" | "error";
export type RetrievalRoundTrace = {
    readonly round: 1 | 2;
    readonly queryTokens: readonly string[];
    readonly seeds: readonly string[];
    readonly candidates: readonly RetrievalCandidateTrace[];
    readonly evidenceUnitIds: readonly string[];
    readonly skipped?: readonly string[];
    readonly durationMs: number;
    readonly reason?: RetrievalRoundFailure;
    readonly attempts?: number;
    readonly degraded?: boolean;
};
export type RetrievalTrace = {
    readonly scorer: "systemone" | "local";
    readonly degraded: boolean;
    readonly truncated: boolean;
    readonly queries: readonly string[];
    readonly rounds: readonly RetrievalRoundTrace[];
    readonly durationMs: number;
};
/** 证据门槛：`noul` 概率，≥ 门槛算证据。 */
export declare const EVIDENCE_THRESHOLDS: Record<SystemOneClientKind, number>;
export declare function evidenceThresholdOf(clientKind?: SystemOneClientKind, explicit?: string | number): number;
export declare function pageOf(position: string | undefined): number;
/** 一次检索的 trace → 通用形状的纯映射：不读配置，门槛由调用方传。 */
export declare function retrievalTraceOf(trace: SearchTrace, scorer: "systemone" | "local", threshold: number, truncated: boolean): RetrievalTrace;
//# sourceMappingURL=trace.d.ts.map