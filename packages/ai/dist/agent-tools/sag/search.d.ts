import { Expander } from "./expander.js";
import type { Judge } from "./judge.js";
import { SearchTrace } from "./search-trace.js";
import { FtsStore } from "./store.js";
import { type Candidate, type RetrievalOptions } from "./types.js";
export { interleave, mergeBest, rank } from "./search-merge.js";
export { SearchTrace } from "./search-trace.js";
/** 一次 agentic 检索的结果：最终命中、每轮 trace 与是否到点截断。 */
export type AgenticResult = {
    hits: readonly Candidate[];
    trace: SearchTrace;
    truncated: boolean;
};
export type AgenticSearchOptions = {
    readonly store: FtsStore;
    readonly judge: Judge;
    readonly expander?: Expander;
    readonly retrieval?: Partial<RetrievalOptions>;
    readonly deadlineAt?: number;
    readonly requestId?: string;
};
export type SearchScope = {
    readonly allowedIds?: ReadonlySet<string>;
    readonly excludeIds?: ReadonlySet<string>;
};
/**
 * 多轮 agentic 检索：首轮 BM25 召回 → 评判打分 → 扩展词再召回，直到 maxHops 或命中上限。
 * 到点提前收尾：已有结果按部分结果交出去，不把整轮当失败。
 */
export declare class AgenticSearch {
    private readonly _store;
    private readonly _judge;
    private readonly _expander;
    private readonly _retrieval;
    private readonly _deadlineAt;
    private readonly _requestId;
    constructor(options: AgenticSearchOptions);
    search(queries: readonly string[], scope?: SearchScope): Promise<AgenticResult>;
    private _expired;
    private _judgeOptions;
    private _judgePool;
    private _queryTerms;
    private _excluded;
    private _recall;
    private _expandRecall;
}
//# sourceMappingURL=search.d.ts.map