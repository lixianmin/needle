/**
 * 通用检索入口：不带 teacher 的 ChatScope / UnitRow / DAO / viper。
 *
 * 调用方给 store、judge、queries 与可选作用域，返回命中、通用 trace、截断标记与三段计时。
 */
import { logo } from "@needle/logo";

import type { JevProviderKind } from "../../providers/index.js";
import { SearchUnavailableError } from "./errors.js";
import type { Judge, JudgeResult } from "./judge.js";
import {
  REWRITE_EVIDENCE_LIMIT,
  REWRITE_PROMPT_VERSION,
  REWRITE_TIMEOUT_MS,
  type RewriteLlm,
  type RewriteOutcome,
  rewriteQueryFromLlm,
} from "./rewrite.js";
import { AgenticSearch, rank, type SearchScope } from "./search.js";
import type { FtsStore } from "./store.js";
import {
  evidenceThresholdOf,
  type RetrievalTrace,
  retrievalTraceOf,
} from "./trace.js";
import type { Candidate, SagInnerTiming } from "./types.js";
import { DEFAULT_RETRIEVAL } from "./types.js";

/** 最终放进提示词的段落数。 */
export const DEFAULT_TOP_K = 8;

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

function withParentText(candidate: Candidate, resolver: ParentTextResolver | undefined): Candidate {
  if (resolver === undefined) {
    return candidate;
  }

  const text = resolver(candidate);
  return text === undefined ? candidate : { ...candidate, content: text };
}

/** 按父 unit 去重（先出现的留着），再截到 topK 段。 */
function wholeUnitsOf(
  hits: readonly Candidate[],
  resolver: ParentTextResolver | undefined,
  topK: number,
): Candidate[] {
  const seen = new Set<string>();
  const result: Candidate[] = [];
  for (const hit of hits) {
    if (seen.has(hit.parentUnitId)) {
      continue;
    }

    seen.add(hit.parentUnitId);
    result.push(withParentText(hit, resolver));
  }

  return result.slice(0, topK);
}

type JudgeTiming = { readonly beforeJudgeMs: number; readonly judgeMs: number; readonly judgeCalls: number };

function timedJudgeOf(
  judge: Judge,
  now: () => number,
  startedAt: number,
): {
  readonly judge: Judge;
  readonly timing: () => JudgeTiming;
} {
  let firstJudgeOffsetMs: number | null = null;
  let judgeDurationMs = 0;
  let judgeCalls = 0;
  const wrapped: Judge = {
    async judge(query, candidates, evidence, judgeOptions): Promise<JudgeResult> {
      if (firstJudgeOffsetMs === null) {
        firstJudgeOffsetMs = Math.max(0, now() - startedAt);
      }

      const judgeStartedAt = now();
      try {
        return await judge.judge(query, candidates, evidence, judgeOptions);
      } finally {
        judgeDurationMs += Math.max(0, now() - judgeStartedAt);
        judgeCalls += 1;
      }
    },
  };

  return {
    judge: wrapped,
    timing: () => ({
      beforeJudgeMs: firstJudgeOffsetMs === null ? 0 : firstJudgeOffsetMs,
      judgeMs: judgeDurationMs,
      judgeCalls,
    }),
  };
}

function timingOf(raw: JudgeTiming, totalMs: number): SagInnerTiming {
  const beforeJudgeMs = raw.judgeCalls === 0 ? totalMs : Math.max(0, Math.round(raw.beforeJudgeMs));
  const judgeMs = Math.max(0, Math.round(raw.judgeMs));

  return {
    beforeJudgeMs,
    judgeMs,
    afterJudgeMs: Math.max(0, totalMs - beforeJudgeMs - judgeMs),
    judgeCalls: raw.judgeCalls,
  };
}

function makeSearch(
  options: RetrieveOptions,
  judge: Judge,
  singleHop: boolean,
): AgenticSearch {
  const candidateK = options.candidateK ?? DEFAULT_RETRIEVAL.candidateK;

  return new AgenticSearch({
    store: options.store,
    judge,
    retrieval: {
      candidateK,
      topK: candidateK,
      ...(singleHop ? { maxHops: 0 } : {}),
    },
    ...(options.deadlineAt === undefined ? {} : { deadlineAt: options.deadlineAt }),
    ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
  });
}

function scopeOf(
  allowedIds: ReadonlySet<string> | undefined,
  excludeIds: ReadonlySet<string> | undefined,
): SearchScope {
  return {
    ...(allowedIds === undefined ? {} : { allowedIds }),
    ...(excludeIds === undefined ? {} : { excludeIds }),
  };
}

/** 跑一次检索，返回通用命中、trace、截断与三段计时。 */
export async function retrieve(options: RetrieveOptions): Promise<RetrieveResult> {
  const now = options.now ?? (() => performance.now());
  const startedAt = now();
  const timedJudge = timedJudgeOf(options.judge, now, startedAt);
  const topK = options.topK ?? DEFAULT_TOP_K;
  const threshold = evidenceThresholdOf(options.clientKind ?? "siliconflow", options.evidenceThreshold);

  try {
    const result = await makeSearch(options, timedJudge.judge, options.rounds === 1).search(
      options.queries,
      scopeOf(options.allowedIds, options.excludeIds),
    );
    const totalMs = Math.max(0, Math.round(now() - startedAt));

    return {
      hits: wholeUnitsOf(result.hits, options.parentTextOf, topK),
      trace: retrievalTraceOf(
        result.trace,
        options.scorer ?? "systemone",
        threshold,
        result.truncated,
      ),
      truncated: result.truncated,
      timing: timingOf(timedJudge.timing(), totalMs),
    };
  } catch (cause) {
    throw new SearchUnavailableError(cause);
  }
}

function combinedTraceOf(
  first: RetrievalTrace,
  second: RetrievalTrace,
  queries: readonly string[],
  durationMs: number,
): RetrievalTrace {
  return {
    scorer: first.scorer,
    degraded: first.degraded || second.degraded,
    truncated: first.truncated || second.truncated,
    queries,
    rounds: [
      ...first.rounds.map((round) => ({ ...round, round: 1 as const })),
      ...second.rounds.map((round) => ({ ...round, round: 2 as const })),
    ],
    durationMs,
  };
}

function rewriteLogOf(
  requestId: string | undefined,
  rewrite: RewriteOutcome,
): Record<string, unknown> {
  return {
    ...(requestId === undefined ? {} : { requestId }),
    fallback: rewrite.fallback,
    calls: rewrite.calls,
    durationMs: rewrite.durationMs,
    inputTokens: rewrite.inputTokens,
    outputTokens: rewrite.outputTokens,
    ...(rewrite.error === undefined ? {} : { error: rewrite.error }),
  };
}


/**
 * shallow-2：首轮 → 可选 LLM 改写 → 次轮排除首轮片段 → 合并排序去重取 topK。
 */
export async function retrieveShallow2(
  options: RetrieveShallow2Options,
): Promise<RetrieveResult> {
  const now = options.now ?? (() => performance.now());
  const startedAt = now();
  const timedJudge = timedJudgeOf(options.judge, now, startedAt);
  const topK = options.topK ?? DEFAULT_TOP_K;
  const threshold = evidenceThresholdOf(options.clientKind ?? "siliconflow", options.evidenceThreshold);
  const scatter = scopeOf(options.allowedIds, options.excludeIds);

  try {
    const first = await makeSearch(options, timedJudge.judge, true).search(
      options.queries,
      scatter,
    );
    let secondQueries = options.queries;
    let rewrite: RewriteOutcome = {
      query: options.question,
      fallback: true,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      durationMs: 0,
      error: "首轮没有召回证据",
    };
    if (first.hits.length > 0) {
      const evidence = first.hits
        .slice(0, REWRITE_EVIDENCE_LIMIT)
        .map((hit) => withParentText(hit, options.parentTextOf));
      const configured = options.rewriteTimeoutMs ?? REWRITE_TIMEOUT_MS;
      const remaining =
        options.deadlineAt === undefined ? configured : Math.max(0, options.deadlineAt - Date.now());
      const timeoutMs = Math.min(configured, remaining);
      if (timeoutMs <= 0) {
        rewrite = {
          ...rewrite,
          error: "改写超时：已到检索总时限",
        };
      } else {
        rewrite = await rewriteQueryFromLlm(options.llm, options.question, evidence, {
          ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
          timeoutMs,
        });
      }

      if (!rewrite.fallback) {
        secondQueries = [rewrite.query];
        logo.info("shallow2 改写完成", {
          ...rewriteLogOf(options.requestId, rewrite),
          promptVersion: REWRITE_PROMPT_VERSION,
          query: rewrite.query,
        });
      } else {
        logo.warn("shallow2 改写回退", rewriteLogOf(options.requestId, rewrite));
      }
    } else {
      logo.info("shallow2 改写跳过", rewriteLogOf(options.requestId, rewrite));
    }

    const excluded = new Set<string>(options.excludeIds ?? []);
    for (const hit of first.hits) {
      excluded.add(hit.id);
    }

    const second = await makeSearch(options, timedJudge.judge, true).search(
      secondQueries,
      scopeOf(options.allowedIds, excluded.size === 0 ? undefined : excluded),
    );
    const merged = rank([...first.hits, ...second.hits]);
    const hits = wholeUnitsOf(merged, options.parentTextOf, topK);
    const truncated = first.truncated || second.truncated;
    const totalMs = Math.max(0, Math.round(now() - startedAt));
    const trace = combinedTraceOf(
      retrievalTraceOf(first.trace, options.scorer ?? "systemone", threshold, first.truncated),
      retrievalTraceOf(second.trace, options.scorer ?? "systemone", threshold, second.truncated),
      [...new Set([...options.queries, ...secondQueries])],
      totalMs,
    );

    logo.info("shallow2 两轮检索", {
      ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
      firstHits: first.hits.length,
      secondHits: second.hits.length,
      mergedHits: hits.length,
      excludeCount: excluded.size,
      firstTruncated: first.truncated,
      secondTruncated: second.truncated,
      rewriteFallback: rewrite.fallback,
      rewriteDurationMs: rewrite.durationMs,
    });

    return {
      hits,
      trace,
      truncated,
      timing: timingOf(timedJudge.timing(), totalMs),
    };
  } catch (cause) {
    throw new SearchUnavailableError(cause);
  }
}
