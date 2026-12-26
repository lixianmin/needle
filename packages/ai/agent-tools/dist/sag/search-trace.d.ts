import type { Candidate, HopFailure, HopTrace, Term } from "./types.js";
/** 一次 agentic 检索的 trace：每轮的候选、评判细节与耗时，失败轮带原因。 */
export declare class SearchTrace {
    private readonly _hops;
    private readonly _queries;
    private readonly _queryTerms;
    private _judgeCalls;
    private readonly _startedAt;
    private _hopStartedAt;
    constructor(queries?: readonly string[], queryTerms?: readonly string[]);
    get hops(): readonly HopTrace[];
    get queries(): readonly string[];
    get queryTerms(): readonly string[];
    get judgeCalls(): number;
    get durationMs(): number;
    get skippedCount(): number;
    countJudgeCall(): void;
    record(hop: number, candidates: readonly Candidate[], terms: readonly Term[], evidence: readonly Candidate[], skipped: readonly string[], details: readonly Candidate[], attempts?: number): void;
    recordFailure(hop: number, reason: HopFailure, attempts?: number): void;
}
//# sourceMappingURL=search-trace.d.ts.map