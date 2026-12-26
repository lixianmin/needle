/**
 * 通用检索入口：不带 teacher 的 ChatScope / UnitRow / DAO / viper。
 *
 * 调用方给 store、judge、queries 与可选作用域，返回命中、通用 trace、截断标记与三段计时。
 */
import { logo } from "@needle/logo";
import { SearchUnavailableError } from "./errors.js";
import { REWRITE_EVIDENCE_LIMIT, REWRITE_PROMPT_VERSION, REWRITE_TIMEOUT_MS, rewriteQueryFromLlm, } from "./rewrite.js";
import { AgenticSearch, rank } from "./search.js";
import { evidenceThresholdOf, retrievalTraceOf, } from "./trace.js";
import { DEFAULT_RETRIEVAL } from "./types.js";
/** 最终放进提示词的段落数。 */
export const DEFAULT_TOP_K = 8;
function withParentText(candidate, resolver) {
    if (resolver === undefined) {
        return candidate;
    }
    const text = resolver(candidate);
    return text === undefined ? candidate : { ...candidate, content: text };
}
/** 按父 unit 去重（先出现的留着），再截到 topK 段。 */
function wholeUnitsOf(hits, resolver, topK) {
    const seen = new Set();
    const result = [];
    for (const hit of hits) {
        if (seen.has(hit.parentUnitId)) {
            continue;
        }
        seen.add(hit.parentUnitId);
        result.push(withParentText(hit, resolver));
    }
    return result.slice(0, topK);
}
function timedJudgeOf(judge, now, startedAt) {
    let firstJudgeOffsetMs = null;
    let judgeDurationMs = 0;
    let judgeCalls = 0;
    const wrapped = {
        async judge(query, candidates, evidence, judgeOptions) {
            if (firstJudgeOffsetMs === null) {
                firstJudgeOffsetMs = Math.max(0, now() - startedAt);
            }
            const judgeStartedAt = now();
            try {
                return await judge.judge(query, candidates, evidence, judgeOptions);
            }
            finally {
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
function timingOf(raw, totalMs) {
    const beforeJudgeMs = raw.judgeCalls === 0 ? totalMs : Math.max(0, Math.round(raw.beforeJudgeMs));
    const judgeMs = Math.max(0, Math.round(raw.judgeMs));
    return {
        beforeJudgeMs,
        judgeMs,
        afterJudgeMs: Math.max(0, totalMs - beforeJudgeMs - judgeMs),
        judgeCalls: raw.judgeCalls,
    };
}
function makeSearch(options, judge, singleHop) {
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
function scopeOf(allowedIds, excludeIds) {
    return {
        ...(allowedIds === undefined ? {} : { allowedIds }),
        ...(excludeIds === undefined ? {} : { excludeIds }),
    };
}
/** 跑一次检索，返回通用命中、trace、截断与三段计时。 */
export async function retrieve(options) {
    const now = options.now ?? (() => performance.now());
    const startedAt = now();
    const timedJudge = timedJudgeOf(options.judge, now, startedAt);
    const topK = options.topK ?? DEFAULT_TOP_K;
    const threshold = evidenceThresholdOf(options.clientKind ?? "siliconflow", options.evidenceThreshold);
    try {
        const result = await makeSearch(options, timedJudge.judge, options.rounds === 1).search(options.queries, scopeOf(options.allowedIds, options.excludeIds));
        const totalMs = Math.max(0, Math.round(now() - startedAt));
        return {
            hits: wholeUnitsOf(result.hits, options.parentTextOf, topK),
            trace: retrievalTraceOf(result.trace, options.scorer ?? "systemone", threshold, result.truncated),
            truncated: result.truncated,
            timing: timingOf(timedJudge.timing(), totalMs),
        };
    }
    catch (cause) {
        throw new SearchUnavailableError(cause);
    }
}
function combinedTraceOf(first, second, queries, durationMs) {
    return {
        scorer: first.scorer,
        degraded: first.degraded || second.degraded,
        truncated: first.truncated || second.truncated,
        queries,
        rounds: [
            ...first.rounds.map((round) => ({ ...round, round: 1 })),
            ...second.rounds.map((round) => ({ ...round, round: 2 })),
        ],
        durationMs,
    };
}
function rewriteLogOf(requestId, rewrite) {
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
export async function retrieveShallow2(options) {
    const now = options.now ?? (() => performance.now());
    const startedAt = now();
    const timedJudge = timedJudgeOf(options.judge, now, startedAt);
    const topK = options.topK ?? DEFAULT_TOP_K;
    const threshold = evidenceThresholdOf(options.clientKind ?? "siliconflow", options.evidenceThreshold);
    const scatter = scopeOf(options.allowedIds, options.excludeIds);
    try {
        const first = await makeSearch(options, timedJudge.judge, true).search(options.queries, scatter);
        let secondQueries = options.queries;
        let rewrite = {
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
            const remaining = options.deadlineAt === undefined ? configured : Math.max(0, options.deadlineAt - Date.now());
            const timeoutMs = Math.min(configured, remaining);
            if (timeoutMs <= 0) {
                rewrite = {
                    ...rewrite,
                    error: "改写超时：已到检索总时限",
                };
            }
            else {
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
            }
            else {
                logo.warn("shallow2 改写回退", rewriteLogOf(options.requestId, rewrite));
            }
        }
        else {
            logo.info("shallow2 改写跳过", rewriteLogOf(options.requestId, rewrite));
        }
        const excluded = new Set(options.excludeIds ?? []);
        for (const hit of first.hits) {
            excluded.add(hit.id);
        }
        const second = await makeSearch(options, timedJudge.judge, true).search(secondQueries, scopeOf(options.allowedIds, excluded.size === 0 ? undefined : excluded));
        const merged = rank([...first.hits, ...second.hits]);
        const hits = wholeUnitsOf(merged, options.parentTextOf, topK);
        const truncated = first.truncated || second.truncated;
        const totalMs = Math.max(0, Math.round(now() - startedAt));
        const trace = combinedTraceOf(retrievalTraceOf(first.trace, options.scorer ?? "systemone", threshold, first.truncated), retrievalTraceOf(second.trace, options.scorer ?? "systemone", threshold, second.truncated), [...new Set([...options.queries, ...secondQueries])], totalMs);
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
    }
    catch (cause) {
        throw new SearchUnavailableError(cause);
    }
}
