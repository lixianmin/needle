import type { SystemOneRequestOptions } from "./providers/system-one.js";
import { Expander } from "./expander.js";
import type { Judge, JudgeResult } from "./judge.js";
import { compareIds, interleave, mergeBest, mergeById, rank } from "./search-merge.js";
import { SearchTrace } from "./search-trace.js";
import { FtsStore } from "./store.js";
import { type Candidate, DEFAULT_RETRIEVAL, type RetrievalOptions, type Term } from "./types.js";

export { interleave, mergeBest, rank } from "./search-merge.js";
export { SearchTrace } from "./search-trace.js";

/** 一次 agentic 检索的结果：最终命中、每轮 trace 与是否到点截断。 */
export type AgenticResult = { hits: readonly Candidate[]; trace: SearchTrace; truncated: boolean };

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

const PROTECTED_COUNT = 5;
const EVIDENCE_COUNT = 10;

function attemptsOf(error: unknown): number | undefined {
  const attempts = (error as { readonly attempts?: unknown } | null)?.attempts;
  return typeof attempts === "number" && Number.isFinite(attempts) ? attempts : undefined;
}

/**
 * 多轮 agentic 检索：首轮 BM25 召回 → 评判打分 → 扩展词再召回，直到 maxHops 或命中上限。
 * 到点提前收尾：已有结果按部分结果交出去，不把整轮当失败。
 */
export class AgenticSearch {
  private readonly _store: FtsStore;
  private readonly _judge: Judge;
  private readonly _expander: Expander;
  private readonly _retrieval: RetrievalOptions;
  private readonly _deadlineAt: number | undefined;
  private readonly _requestId: string | undefined;

  public constructor(options: AgenticSearchOptions) {
    this._store = options.store;
    this._judge = options.judge;
    this._expander = options.expander ?? new Expander(options.store);
    this._retrieval = { ...DEFAULT_RETRIEVAL, ...options.retrieval };
    this._deadlineAt = options.deadlineAt;
    this._requestId = options.requestId;
  }

  public async search(queries: readonly string[], scope: SearchScope = {}): Promise<AgenticResult> {
    const termLists = queries.map((query) => this._queryTerms(query));
    const queryTerms = [...new Set(termLists.flat())];
    const trace = new SearchTrace(queries, queryTerms);
    const queryText = queries.join("\n");
    let retained: Candidate[] = [];
    let frontier: Candidate[] = [];
    const expanded = new Set<string>();
    const seen = new Set<string>();
    const carried = new Map<string, Candidate>();
    const latest = new Map<string, Candidate>();
    let protectedIds = new Map<string, Candidate>();
    let truncated = false;
    for (let hop = 0; hop <= this._retrieval.maxHops; hop += 1) {
      let terms: Term[];
      let candidates: Candidate[];
      let pool: Candidate[];
      let evidence: Candidate[];
      if (hop === 0) {
        terms = [];
        candidates = this._recall(termLists, scope, seen);
        protectedIds = new Map(
          candidates.slice(0, PROTECTED_COUNT).map((candidate) => [candidate.id, candidate]),
        );
        pool = [...candidates];
        evidence = [];
      } else {
        if (this._expired()) {
          truncated = true;
          trace.recordFailure(hop, "deadline", 0);
          break;
        }

        if (frontier.length === 0) {
          break;
        }

        terms = this._expander.expand(queryText, frontier, this._retrieval.expansionTermLimit);
        if (terms.length === 0) {
          break;
        }

        candidates = this._expandRecall(termLists, terms, scope, seen);
        if (candidates.length === 0) {
          break;
        }

        for (const candidate of frontier) {
          carried.set(candidate.id, { ...candidate });
        }

        pool = mergeById([...protectedIds.values()], [...carried.values()], candidates);
        if (hop === 2) {
          const incoming = pool.filter((candidate) => !latest.has(candidate.id)).slice(0, 20);
          const previous = [...latest.values()].sort(
            (left, right) => right.score - left.score || compareIds(left.id, right.id),
          );
          const history = mergeById(
            pool.filter((candidate) => latest.has(candidate.id)),
            previous,
          );
          pool = [...history.slice(0, Math.max(0, pool.length - incoming.length)), ...incoming];
        }

        evidence =
          hop === 2
            ? retained
                .slice(0, EVIDENCE_COUNT)
                .map((candidate) => ({ ...candidate, previousScore: candidate.score }))
            : [...carried.values(), ...candidates.slice(0, this._retrieval.seedK)];
      }

      if (candidates.length === 0) {
        break;
      }

      trace.countJudgeCall();
      const judged = await this._judgePool(trace, hop, queryText, pool, evidence);
      if (judged === null) {
        truncated = true;
        break;
      }

      const scoredById = new Map(judged.candidates.map((candidate) => [candidate.id, candidate]));
      const details = candidates.flatMap((candidate) => {
        const scored = scoredById.get(candidate.id);
        return scored === undefined ? [] : [scored];
      });
      trace.record(hop, candidates, terms, evidence, judged.skipped, details, judged.attempts);
      retained = rank(judged.candidates);
      for (const candidate of retained) {
        seen.add(candidate.id);
        latest.set(candidate.id, candidate);
      }

      frontier = retained
        .filter((candidate) => !expanded.has(candidate.id))
        .slice(0, this._retrieval.seedK);
      for (const candidate of frontier) {
        expanded.add(candidate.id);
      }
    }

    return {
      hits: retained.slice(0, Math.min(this._retrieval.topK, this._retrieval.candidateK)),
      trace,
      truncated,
    };
  }

  private _expired(): boolean {
    return this._deadlineAt !== undefined && Date.now() >= this._deadlineAt;
  }

  private _judgeOptions(): SystemOneRequestOptions | undefined {
    const options: SystemOneRequestOptions = {
      ...(this._deadlineAt === undefined ? {} : { deadlineAt: this._deadlineAt }),
      ...(this._requestId === undefined ? {} : { requestId: this._requestId }),
    };
    return Object.keys(options).length === 0 ? undefined : options;
  }

  private async _judgePool(
    trace: SearchTrace,
    hop: number,
    queryText: string,
    pool: readonly Candidate[],
    evidence: readonly Candidate[],
  ): Promise<JudgeResult | null> {
    try {
      return await this._judge.judge(queryText, pool, evidence, this._judgeOptions());
    } catch (error) {
      const attempts = attemptsOf(error);
      if (this._expired()) {
        trace.recordFailure(hop, "timeout", attempts);
        return null;
      }

      trace.recordFailure(hop, "error", attempts);
      throw error;
    }
  }

  private _queryTerms(query: string): string[] {
    const terms = this._store.tokenizer.tokenizeQuery(query);
    return terms.length > 0 ? terms : this._store.tokenizer.tokenize(query);
  }

  private _excluded(scope: SearchScope, seen: ReadonlySet<string>): ReadonlySet<string> {
    if (scope.excludeIds === undefined || scope.excludeIds.size === 0) {
      return seen;
    }

    return new Set([...seen, ...scope.excludeIds]);
  }

  private _recall(
    termLists: readonly (readonly string[])[],
    scope: SearchScope,
    seen: ReadonlySet<string>,
  ): Candidate[] {
    const excludeIds = this._excluded(scope, seen);

    return mergeBest(
      termLists.map((terms) =>
        this._store.search(terms, {
          allowedIds: scope.allowedIds,
          excludeIds,
          limit: this._retrieval.candidateK,
        }),
      ),
      this._retrieval.candidateK,
    );
  }

  private _expandRecall(
    termLists: readonly (readonly string[])[],
    terms: readonly Term[],
    scope: SearchScope,
    seen: ReadonlySet<string>,
  ): Candidate[] {
    const excludeIds = this._excluded(scope, seen);
    const rankingTerms = [...terms.map((term) => term.term), ...termLists.flat()];
    const lists = terms.map((term) =>
      this._store.search(rankingTerms, {
        allowedIds: scope.allowedIds,
        excludeIds,
        requiredTerm: term.term,
        limit: this._retrieval.candidateK,
      }),
    );
    return interleave(lists, this._retrieval.candidateK);
  }
}
