/** 一次 agentic 检索的 trace：每轮的候选、评判细节与耗时，失败轮带原因。 */
export class SearchTrace {
    _hops = [];
    _queries;
    _queryTerms;
    _judgeCalls = 0;
    _startedAt = Date.now();
    _hopStartedAt = this._startedAt;
    constructor(queries = [], queryTerms = []) {
        this._queries = [...queries];
        this._queryTerms = [...queryTerms];
    }
    get hops() {
        return this._hops;
    }
    get queries() {
        return this._queries;
    }
    get queryTerms() {
        return this._queryTerms;
    }
    get judgeCalls() {
        return this._judgeCalls;
    }
    get durationMs() {
        return Math.max(0, Date.now() - this._startedAt);
    }
    get skippedCount() {
        return this._hops.reduce((sum, hop) => sum + hop.skipped.length, 0);
    }
    countJudgeCall() {
        this._judgeCalls += 1;
    }
    record(hop, candidates, terms, evidence, skipped, details, attempts) {
        const now = Date.now();
        const durationMs = Math.max(0, now - this._hopStartedAt);
        this._hopStartedAt = now;
        this._hops.push({
            hop,
            candidates: candidates.map((candidate) => candidate.id),
            details: [...details],
            terms: [...terms],
            evidence: evidence.map((candidate) => candidate.id),
            skipped: [...skipped],
            durationMs,
            ...(attempts === undefined ? {} : { attempts }),
        });
    }
    recordFailure(hop, reason, attempts) {
        const now = Date.now();
        const durationMs = Math.max(0, now - this._hopStartedAt);
        this._hopStartedAt = now;
        this._hops.push({
            hop,
            candidates: [],
            details: [],
            terms: [],
            evidence: [],
            skipped: [],
            durationMs,
            reason,
            ...(attempts === undefined ? {} : { attempts }),
        });
    }
}
