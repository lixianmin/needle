import type { Candidate, HopFailure, HopTrace, Term } from "./types.js";

/** 一次 agentic 检索的 trace：每轮的候选、评判细节与耗时，失败轮带原因。 */
export class SearchTrace {
  private readonly _hops: HopTrace[] = [];
  private readonly _queries: readonly string[];
  private readonly _queryTerms: readonly string[];
  private _judgeCalls = 0;
  private readonly _startedAt = Date.now();
  private _hopStartedAt = this._startedAt;

  public constructor(queries: readonly string[] = [], queryTerms: readonly string[] = []) {
    this._queries = [...queries];
    this._queryTerms = [...queryTerms];
  }

  public get hops(): readonly HopTrace[] {
    return this._hops;
  }

  public get queries(): readonly string[] {
    return this._queries;
  }

  public get queryTerms(): readonly string[] {
    return this._queryTerms;
  }

  public get judgeCalls(): number {
    return this._judgeCalls;
  }

  public get durationMs(): number {
    return Math.max(0, Date.now() - this._startedAt);
  }

  public get skippedCount(): number {
    return this._hops.reduce((sum, hop) => sum + hop.skipped.length, 0);
  }

  public countJudgeCall(): void {
    this._judgeCalls += 1;
  }

  public record(
    hop: number,
    candidates: readonly Candidate[],
    terms: readonly Term[],
    evidence: readonly Candidate[],
    skipped: readonly string[],
    details: readonly Candidate[],
    attempts?: number,
  ): void {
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

  public recordFailure(hop: number, reason: HopFailure, attempts?: number): void {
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
