import type { JevProviderKind } from "../../providers/index.js";
import type { Judge } from "./judge.js";
import { type RewriteLlm } from "./rewrite.js";
import type { FtsStore } from "./store.js";
import { type RetrievalTrace } from "./trace.js";
import type { Candidate, SagInnerTiming } from "./types.js";
/** 最终放进提示词的段落数。 */
export declare const DEFAULT_TOP_K = 8;
export type SagScorer = "systemone" | "local";
export type ParentTextResolver = (hit: Candidate) => string | undefined;
export type RetrieveOptions = {
    readonly store: FtsStore;
    readonly judge: Judge;
    readonly queries: readonly string[];
    /** 跑几轮：缺省 2；1 = 只跑第一轮。 */
    readonly rounds?: 1 | 2;
    /** 一轮送进评判的候选上限。 */
    readonly candidateK?: number;
    /** 去重后最终返回的段数（缺省 8）。 */
    readonly topK?: number;
    /** 允许命中的文档 id 集合（由 `FtsStore.documentIdsOf(docKeys)` 得到；作用域过滤）。 */
    readonly allowedIds?: ReadonlySet<string>;
    /** 作用域外的排除片段 id 集合。 */
    readonly excludeIds?: ReadonlySet<string>;
    /** 整轮检索的截止时刻（`Date.now()` 口径）。 */
    readonly deadlineAt?: number;
    readonly scorer?: SagScorer;
    /** 证据门槛（0～1）；缺省按 clientKind 取 0.5 / 0.16。 */
    readonly evidenceThreshold?: number;
    readonly clientKind?: JevProviderKind;
    /** 候选片段的父正文解析：给了就用它回填整段正文，缺省用候选自身 content。 */
    readonly parentTextOf?: ParentTextResolver;
    readonly requestId?: string;
    /** 计时时钟：缺省 `performance.now()`。 */
    readonly now?: () => number;
};
export type RetrieveResult = {
    readonly hits: readonly Candidate[];
    readonly trace: RetrievalTrace;
    readonly truncated: boolean;
    readonly timing: SagInnerTiming;
};
export type RetrieveShallow2Options = RetrieveOptions & {
    /** 用户本轮原始问题：改写提示词与回退都用它。 */
    readonly question: string;
    /** 改写 LLM；缺 key 时为 null（回退原 query，不阻塞检索）。 */
    readonly llm: RewriteLlm | null;
    readonly rewriteTimeoutMs?: number;
};
/** 跑一次检索，返回通用命中、trace、截断与三段计时。 */
export declare function retrieve(options: RetrieveOptions): Promise<RetrieveResult>;
/**
 * shallow-2：首轮 → 可选 LLM 改写 → 次轮排除首轮片段 → 合并排序去重取 topK。
 */
export declare function retrieveShallow2(options: RetrieveShallow2Options): Promise<RetrieveResult>;
//# sourceMappingURL=retrieve.d.ts.map