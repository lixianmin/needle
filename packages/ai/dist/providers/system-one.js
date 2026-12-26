/**
 * System One 协议的抽象客户端：只做协议，不判断业务含义。
 *
 * 负责端点数组、按 token 预算与条数上限分批、同端点可重试失败退避重试、换下一个端点、解析 `answers.<key>`。
 * key 只从构造参数传：不读环境变量、不进配置、不落日志。
 */
import { webx } from "@needle/got";
import { logo } from "@needle/logo";
import { LlmLogStore } from "./llm-log.js";
/** 缺省模型。 */
export const DEFAULT_MODEL = "Kev-4b";
/** 缺省上下文预算：32000。 */
export const DEFAULT_CONTEXT_TOKENS = 32_000;
/** 同端点可重试失败退避重试次数（不含首次请求）：缺省 2 次。 */
export const DEFAULT_RETRIES = 2;
/** 退避起点：每次重试翻倍，200ms → 400ms。 */
const DEFAULT_RETRY_DELAY_MS = 200;
/** 可重试 HTTP 状态：限流、超时、网关抖动。 */
const RETRYABLE_HTTP_STATUSES = new Set([408, 409, 425, 429, 499, 500, 502, 503, 504, 529]);
/** 单次请求超时。 */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** 单次请求的条数上限缺省值：32 条。 */
const DEFAULT_BATCH_LIMIT = 32;
/** 每条 question 的固定开销。 */
const QUESTION_OVERHEAD_TOKENS = 64;
/** 记住最近多少个 requestId 的评判次数。 */
const CALL_WINDOW = 64;
/** 外置日志的文件名前缀：`judge-<call>.json` 与 `judge-<call>-answer.json`。 */
const JUDGE_LOG_PREFIX = "judge";
/** state 之外的固定开销。 */
const STATE_OVERHEAD_TOKENS = 1024;
/** 配置值 → 实现种类：只认 `opencode`，其余都按 `siliconflow`。 */
export function systemOneClientKindOf(value) {
    return value.trim().toLowerCase() === "opencode" ? "opencode" : "siliconflow";
}
function estimateTokens(value) {
    return Math.ceil(JSON.stringify(value).length / 4);
}
function numberField(value, where) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`systemone 的 ${where} 不是有限数字`);
    }
    return value;
}
function answersOf(payload) {
    if (payload === null || typeof payload !== "object") {
        throw new Error("systemone 响应不是对象");
    }
    const answers = payload.answers;
    if (answers === undefined || answers === null || typeof answers !== "object") {
        throw new Error("systemone 响应缺少 answers");
    }
    return answers;
}
function answerOf(answers, key) {
    const answer = answers[key];
    if (answer === undefined) {
        throw new Error(`systemone 响应缺少 answers.${key}`);
    }
    return answer;
}
function typeOf(answer, key, expected) {
    if (answer.type !== expected) {
        throw new Error(`systemone 的 answers.${key}.type 不是 ${expected}`);
    }
}
function probabilityOf(value, where) {
    const number = numberField(value, where);
    if (number < 0 || number > 1) {
        throw new Error(`systemone 的 ${where} 不在 0～1`);
    }
    return number;
}
function probabilitiesOf(value, where) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`systemone 的 ${where} 不是对象`);
    }
    const probabilities = {};
    for (const [key, entry] of Object.entries(value)) {
        probabilities[key] = numberField(entry, `${where}.${key}`);
    }
    return probabilities;
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function jsonTextOf(value) {
    try {
        return JSON.stringify(value) ?? "";
    }
    catch {
        return "";
    }
}
function messageOf(cause) {
    return cause instanceof Error ? cause.message : String(cause);
}
function attemptsOf(cause) {
    const attempts = cause?.attempts;
    return typeof attempts === "number" && Number.isFinite(attempts) ? attempts : 0;
}
class SystemOneRequestError extends Error {
    attempts;
    constructor(message, attempts) {
        super(message);
        this.name = "SystemOneRequestError";
        this.attempts = attempts;
    }
}
/** 协议客户端：具体实现只补端点拼法、请求头与批条数。 */
export class SystemOneClient {
    apiKey;
    _model;
    _endpoints;
    _timeoutMs;
    _retries;
    _retryDelayMs;
    _contextTokens;
    _batchLimit;
    _fetchImpl;
    _logStore;
    _calls = new Map();
    constructor(options) {
        const apiKey = options.apiKey.trim();
        if (apiKey === "") {
            throw new Error("缺少 systemone api key：只从构造参数传，不读环境变量");
        }
        const endpoints = options.endpoints ?? [];
        if (endpoints.length === 0) {
            throw new Error("systemone 端点数组为空");
        }
        this.apiKey = apiKey;
        this._model = options.model ?? DEFAULT_MODEL;
        this._endpoints = endpoints;
        this._timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        this._retries = options.retries ?? DEFAULT_RETRIES;
        this._retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
        this._contextTokens = options.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
        this._batchLimit = options.batchLimit ?? DEFAULT_BATCH_LIMIT;
        this._fetchImpl = options.fetchImpl;
        this._logStore = options.logStore ?? new LlmLogStore();
    }
    get batchLimit() {
        return this._batchLimit;
    }
    async noul(questions, state, options) {
        const requestId = options?.requestId;
        const call = requestId === undefined ? 0 : this._nextCall(requestId);
        const startedAt = Date.now();
        if (requestId !== undefined) {
            this._logNoulRequest(requestId, call, questions, state);
        }
        let outcome = null;
        try {
            const asked = await this._ask(questions, state, options);
            outcome = asked;
            const answers = asked.sent.map((key) => {
                const answer = answerOf(asked.answers, key);
                typeOf(answer, key, "noul");
                return { key, truth: probabilityOf(answer.noul, `answers.${key}.noul`) };
            });
            if (requestId !== undefined) {
                const stored = this._logStore.write(requestId, `${JUDGE_LOG_PREFIX}-${String(call)}-answer.json`, jsonTextOf(asked.answers));
                this._logNoulResponse(requestId, call, {
                    status: asked.status,
                    ttfbMs: Date.now() - startedAt,
                    attempts: asked.attempts,
                    ...(stored.ok ? {} : { answerWriteFailed: true }),
                });
            }
            return answers;
        }
        catch (cause) {
            if (requestId !== undefined) {
                this._logNoulResponse(requestId, call, {
                    status: outcome === null ? null : outcome.status,
                    ttfbMs: Date.now() - startedAt,
                    attempts: outcome === null ? attemptsOf(cause) : outcome.attempts,
                    error: messageOf(cause),
                });
            }
            throw cause;
        }
    }
    async choice(questions, state) {
        const { answers, sent } = await this._ask(questions, state, undefined);
        return sent.map((key) => {
            const answer = answerOf(answers, key);
            typeOf(answer, key, "choice");
            if (typeof answer.choice !== "string") {
                throw new Error(`systemone 的 answers.${key}.choice 不是字符串`);
            }
            return {
                key,
                choice: answer.choice,
                confidence: probabilityOf(answer.confidence, `answers.${key}.confidence`),
                probabilities: probabilitiesOf(answer.probabilities, `answers.${key}.probabilities`),
            };
        });
    }
    async score(questions, state) {
        const { answers, sent } = await this._ask(questions, state, undefined);
        return sent.map((key) => {
            const answer = answerOf(answers, key);
            typeOf(answer, key, "score");
            return { key, value: numberField(answer.score, `answers.${key}.score`) };
        });
    }
    async _ask(questions, state, options) {
        const merged = {};
        const sent = [];
        let status = null;
        let attempts = 0;
        for (const batch of this._batches(questions, state)) {
            const outcome = await this._requestBatch(batch, state, options, attempts);
            attempts = outcome.attempts;
            status = outcome.status;
            Object.assign(merged, outcome.answers);
            sent.push(...Object.keys(batch.questions));
        }
        return { answers: merged, sent, status, attempts };
    }
    _batches(questions, state) {
        const base = estimateTokens(state) + STATE_OVERHEAD_TOKENS;
        if (base + QUESTION_OVERHEAD_TOKENS > this._contextTokens) {
            throw new Error("systemone 的 state 已超过上下文预算：请减少上一轮证据");
        }
        const batches = [];
        let current = {};
        let size = base;
        for (const [key, question] of Object.entries(questions)) {
            const questionSize = estimateTokens(question) + QUESTION_OVERHEAD_TOKENS;
            if (base + questionSize > this._contextTokens) {
                logo.warn("跳过超过单候选上下文预算的 systemone 问题", { key });
                continue;
            }
            if (Object.keys(current).length >= this.batchLimit ||
                size + questionSize > this._contextTokens) {
                batches.push({ questions: current });
                current = {};
                size = base;
            }
            size += questionSize;
            current[key] = question;
        }
        if (Object.keys(current).length > 0) {
            batches.push({ questions: current });
        }
        return batches;
    }
    async _requestBatch(batch, state, options, attemptsSoFar) {
        const body = { model: this._model, state, questions: batch.questions };
        let lastError;
        let newAttempts = 0;
        try {
            for (const endpoint of this._endpoints) {
                for (let attempt = 0; attempt <= this._retries; attempt += 1) {
                    const timeoutMs = this._requestTimeoutMs(options);
                    const startedAt = Date.now();
                    newAttempts += 1;
                    options?.onAttempt?.();
                    const result = await webx.post(this.requestUrlOf(endpoint), {
                        headers: this.headersOf(),
                        body,
                        retry: 0,
                        signal: AbortSignal.timeout(timeoutMs),
                        fetch: this._fetchImpl,
                    });
                    if (result.error === null) {
                        return {
                            answers: answersOf(result.response.data),
                            attempts: attemptsSoFar + newAttempts,
                            status: result.response.status,
                        };
                    }
                    lastError = result.error.message;
                    logo.warn("systemone 尝试失败", {
                        attempt: attemptsSoFar + newAttempts,
                        timeoutMs,
                        durationMs: Math.max(0, Date.now() - startedAt),
                        timeout: result.error.timeout === true,
                        error: result.error.kind,
                    });
                    const retryable = result.error.timeout === true ||
                        result.error.kind === "network" ||
                        (result.error.kind === "http" &&
                            result.error.status !== null &&
                            RETRYABLE_HTTP_STATUSES.has(result.error.status));
                    if (!retryable) {
                        break;
                    }
                    if (attempt < this._retries) {
                        await sleep(this._retryDelayMs * 2 ** attempt);
                    }
                }
            }
        }
        catch (cause) {
            throw new SystemOneRequestError(messageOf(cause), attemptsSoFar + newAttempts);
        }
        throw new SystemOneRequestError(`systemone 请求失败：${lastError ?? "没有可用端点"}`, attemptsSoFar + newAttempts);
    }
    _requestTimeoutMs(options) {
        const deadlineAt = options?.deadlineAt;
        if (deadlineAt === undefined) {
            return this._timeoutMs;
        }
        const remaining = deadlineAt - Date.now();
        if (remaining <= 0) {
            throw new Error("systemone 已达本轮检索的总时限，不再发请求");
        }
        return Math.min(this._timeoutMs, remaining);
    }
    _nextCall(requestId) {
        const call = (this._calls.get(requestId) ?? 0) + 1;
        this._calls.delete(requestId);
        this._calls.set(requestId, call);
        if (this._calls.size > CALL_WINDOW) {
            const oldest = this._calls.keys().next();
            if (!oldest.done) {
                this._calls.delete(oldest.value);
            }
        }
        return call;
    }
    _logNoulRequest(requestId, call, questions, state) {
        const stored = this._logStore.write(requestId, `${JUDGE_LOG_PREFIX}-${String(call)}.json`, jsonTextOf({ model: this._model, state, questions }));
        logo.info("llm.request", {
            requestId,
            call,
            kind: "noul",
            model: this._model,
            messages: Object.keys(questions).length,
            payloadBytes: stored.bytes,
            payloadSha256: stored.sha256,
            ...(stored.ok ? {} : { payloadWriteFailed: true }),
        });
    }
    _logNoulResponse(requestId, call, fields) {
        logo.info("llm.response", {
            requestId,
            call,
            status: fields.status,
            ttfbMs: Math.max(0, fields.ttfbMs),
            attempts: fields.attempts,
            ...(fields.error === undefined ? {} : { error: fields.error }),
            ...(fields.answerWriteFailed === true ? { answerWriteFailed: true } : {}),
        });
    }
}
