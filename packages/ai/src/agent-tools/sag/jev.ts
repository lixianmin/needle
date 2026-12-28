/**
 * SAG 判分胶水：分批、token 预算、重试退避、deadline、链路日志，基于 pi-ai 的 jev 模型。
 */
import type {
  ClassifierAnswer,
  ClassifierBoolAnswer,
  ClassifierContext,
  ClassifierQuestion,
  ClassifierResult,
  JsonObject,
} from "@earendil-works/pi-ai";
import { logo } from "@needle/logo";

import {
  createJevModels,
  jevModelOf,
  type JevProviderKind,
} from "../../providers/index.js";
import { LlmLogStore } from "./llm-log.js";
import type { JevRequestOptions } from "./types.js";

/** 缺省上下文预算：32000。 */
const DEFAULT_CONTEXT_TOKENS = 32_000;

/** 同端点可重试失败退避重试次数（不含首次请求）：缺省 2 次。 */
const DEFAULT_RETRIES = 2;

/** 退避起点：每次重试翻倍，200ms → 400ms。 */
const DEFAULT_RETRY_DELAY_MS = 200;

/** 单次请求超时。 */
const DEFAULT_TIMEOUT_MS = 30_000;

/** 单次请求的条数上限缺省值：32 条。 */
const DEFAULT_BATCH_LIMIT = 32;

/** 每条 question 的固定开销。 */
const QUESTION_OVERHEAD_TOKENS = 64;

/** state 之外的固定开销。 */
const STATE_OVERHEAD_TOKENS = 1024;

/** 记住最近多少个 requestId 的评判次数。 */
const CALL_WINDOW = 64;

/** 外置日志的文件名前缀：`judge-<call>.json` 与 `judge-<call>-answer.json`。 */
const JUDGE_LOG_PREFIX = "judge";

/** 可重试 HTTP 状态：限流、超时、网关抖动。 */
const RETRYABLE_HTTP_STATUSES = new Set([408, 409, 425, 429, 499, 500, 502, 503, 504, 529]);

type Asked = {
  answers: Record<string, ClassifierAnswer>;
  sent: string[];
  status: number | null;
  attempts: number;
};

type Batch = { questions: Record<string, ClassifierQuestion> };

/** SAG 判分的装配参数：api key 必填，其余都有缺省。 */
export type JevClassifierOptions = {
  readonly apiKey: string;
  readonly clientKind?: JevProviderKind;
  readonly session?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly retries?: number;
  readonly retryDelayMs?: number;
  readonly contextTokens?: number;
  readonly batchLimit?: number;
  readonly fetchImpl?: typeof fetch;
  readonly logStore?: LlmLogStore;
};

/** 协议适配：分批、重试、deadline、外置日志都留在这一层。 */
export class JevClassifier {
  private readonly _apiKey: string;
  private readonly _kind: JevProviderKind;
  private readonly _session: string | undefined;
  private readonly _model: ReturnType<typeof jevModelOf>;
  private readonly _models: ReturnType<typeof createJevModels>;
  private readonly _timeoutMs: number;
  private readonly _retries: number;
  private readonly _retryDelayMs: number;
  private readonly _contextTokens: number;
  private readonly _batchLimit: number;
  private readonly _fetchImpl: typeof fetch | undefined;
  private readonly _logStore: LlmLogStore;
  private readonly _calls = new Map<string, number>();

  public constructor(options: JevClassifierOptions) {
    const apiKey = options.apiKey.trim();
    if (apiKey === "") {
      throw new Error("缺少 systemone api key：只从构造参数传，不读环境变量");
    }

    this._kind = options.clientKind ?? "siliconflow";
    if (this._kind === "opencode" && (options.session ?? "").trim() === "") {
      throw new Error("缺少 opencode 会话 id：x-opencode-session 由装配层传入");
    }

    this._apiKey = apiKey;
    this._session = this._kind === "opencode" ? (options.session ?? "").trim() : undefined;
    this._models = createJevModels();
    const base = jevModelOf(this._models, this._kind);
    this._model = options.model === undefined ? base : { ...base, id: options.model };
    this._timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this._retries = options.retries ?? DEFAULT_RETRIES;
    this._retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this._contextTokens = options.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
    this._batchLimit = options.batchLimit ?? DEFAULT_BATCH_LIMIT;
    this._fetchImpl = options.fetchImpl;
    this._logStore = options.logStore ?? new LlmLogStore();
  }

  public async noul(
    context: ClassifierContext,
    options?: JevRequestOptions,
  ): Promise<Record<string, ClassifierBoolAnswer>> {
    const requestId = options?.requestId;
    const call = requestId === undefined ? 0 : this._nextCall(requestId);
    const startedAt = Date.now();
    if (requestId !== undefined) {
      this._logNoulRequest(requestId, call, context);
    }

    let outcome: Asked | null = null;
    try {
      const asked = await this._ask(context, options);
      outcome = asked;
      const answers: Record<string, ClassifierBoolAnswer> = {};
      for (const key of asked.sent) {
        const answer = answerOf(asked.answers, key);
        if (answer.type !== "bool") {
          throw new Error(`systemone 的 answers.${key}.type 不是 bool`);
        }

        answers[key] = {
          type: "bool",
          probability: probabilityOf(answer.probability, `answers.${key}.probability`),
        };
      }

      if (requestId !== undefined) {
        const stored = this._logStore.write(
          requestId,
          `${JUDGE_LOG_PREFIX}-${String(call)}-answer.json`,
          jsonTextOf(answers),
        );
        this._logNoulResponse(requestId, call, {
          status: asked.status,
          ttfbMs: Date.now() - startedAt,
          attempts: asked.attempts,
          ...(stored.ok ? {} : { answerWriteFailed: true }),
        });
      }

      return answers;
    } catch (cause) {
      if (requestId !== undefined) {
        this._logNoulResponse(requestId, call, {
          status: outcome === null ? statusOf(cause) : outcome.status,
          ttfbMs: Date.now() - startedAt,
          attempts: outcome === null ? attemptsOf(cause) : outcome.attempts,
          error: messageOf(cause),
        });
      }

      throw cause;
    }
  }

  private async _ask(
    context: ClassifierContext,
    options: JevRequestOptions | undefined,
  ): Promise<Asked> {
    const merged: Record<string, ClassifierAnswer> = {};
    const sent: string[] = [];
    let status: number | null = null;
    let attempts = 0;
    for (const batch of this._batches(context.questions, context.state)) {
      const outcome = await this._requestBatch(batch, context.state, options, attempts);
      attempts = outcome.attempts;
      status = outcome.status;
      Object.assign(merged, outcome.answers);
      sent.push(...Object.keys(batch.questions));
    }

    return { answers: merged, sent, status, attempts };
  }

  private _batches(
    questions: Record<string, ClassifierQuestion>,
    state: JsonObject,
  ): Batch[] {
    const base = estimateTokens(state) + STATE_OVERHEAD_TOKENS;
    if (base + QUESTION_OVERHEAD_TOKENS > this._contextTokens) {
      throw new Error("systemone 的 state 已超过上下文预算：请减少上一轮证据");
    }

    const batches: Batch[] = [];
    let current: Record<string, ClassifierQuestion> = {};
    let size = base;
    for (const [key, question] of Object.entries(questions)) {
      const questionSize = estimateTokens(question) + QUESTION_OVERHEAD_TOKENS;
      if (base + questionSize > this._contextTokens) {
        logo.warn("跳过超过单候选上下文预算的 systemone 问题", { key });

        continue;
      }

      if (
        Object.keys(current).length >= this._batchLimit ||
        size + questionSize > this._contextTokens
      ) {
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

  private async _requestBatch(
    batch: Batch,
    state: JsonObject,
    options: JevRequestOptions | undefined,
    attemptsSoFar: number,
  ): Promise<{ answers: Record<string, ClassifierAnswer>; attempts: number; status: number | null }> {
    const context: ClassifierContext = { state, questions: batch.questions };
    let lastError: string | undefined;
    let lastStatus: number | null = null;
    let newAttempts = 0;
    try {
      for (let attempt = 0; attempt <= this._retries; attempt += 1) {
        const timeoutMs = this._requestTimeoutMs(options);
        const startedAt = Date.now();
        newAttempts += 1;
        options?.onAttempt?.();
        const signal = AbortSignal.timeout(timeoutMs);
        let status: number | null = null;
        const result = await this._models.classify(this._model, context, {
          apiKey: this._apiKey,
          ...(this._session === undefined ? {} : { sessionId: this._session }),
          ...(this._fetchImpl === undefined ? {} : { fetch: this._fetchImpl }),
          signal,
          maxRetries: 0,
          onResponse: (response) => {
            status = response.status;
          },
        });
        // retry 时每次都要刷新，最后一次尝试的状态会随错误抛出。
        // eslint-disable-next-line sonarjs/no-redundant-assignments -- 每次重试都要刷新 lastStatus，抛错时带出最后一次尝试状态
        lastStatus = status;
        if (result.stopReason === "stop") {
          return {
            answers: result.answers,
            attempts: attemptsSoFar + newAttempts,
            status,
          };
        }

        lastError = result.errorMessage ?? "未知错误";
        const timeout = timeoutOf(result, signal, status);
        logo.warn("systemone 尝试失败", {
          attempt: attemptsSoFar + newAttempts,
          timeoutMs,
          durationMs: Math.max(0, Date.now() - startedAt),
          timeout,
          error: status === null ? "network" : "http",
        });
        const retryable =
          status === null || timeout || RETRYABLE_HTTP_STATUSES.has(status);
        if (!retryable) {
          break;
        }

        if (attempt < this._retries) {
          await sleep(this._retryDelayMs * 2 ** attempt);
        }
      }
    } catch (cause) {
      throw new SystemOneRequestError(messageOf(cause), attemptsSoFar + newAttempts, lastStatus);
    }

    throw new SystemOneRequestError(
      `systemone 请求失败：${lastError ?? "没有可用端点"}`,
      attemptsSoFar + newAttempts,
      lastStatus,
    );
  }

  private _requestTimeoutMs(options: JevRequestOptions | undefined): number {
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

  private _nextCall(requestId: string): number {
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

  private _logNoulRequest(
    requestId: string,
    call: number,
    context: ClassifierContext,
  ): void {
    const model = this._model.id;
    const stored = this._logStore.write(
      requestId,
      `${JUDGE_LOG_PREFIX}-${String(call)}.json`,
      jsonTextOf({ model, state: context.state, questions: context.questions }),
    );
    logo.info("llm.request", {
      requestId,
      call,
      kind: "noul",
      model,
      messages: Object.keys(context.questions).length,
      payloadBytes: stored.bytes,
      payloadSha256: stored.sha256,
      ...(stored.ok ? {} : { payloadWriteFailed: true }),
    });
  }

  private _logNoulResponse(
    requestId: string,
    call: number,
    fields: {
      status: number | null;
      ttfbMs: number;
      attempts: number;
      error?: string;
      answerWriteFailed?: boolean;
    },
  ): void {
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

class SystemOneRequestError extends Error {
  public readonly attempts: number;
  public readonly responseStatus: number | null;

  public constructor(message: string, attempts: number, responseStatus: number | null) {
    super(message);
    this.name = "SystemOneRequestError";
    this.attempts = attempts;
    this.responseStatus = responseStatus;
  }
}

/** 与评测同口径：ASCII 记 1/4，非 ASCII 记 1。 */
function estimateTokens(value: unknown): number {
  let total = 0;
  for (const char of jsonTextOf(value)) {
    total += (char.codePointAt(0) ?? 0) <= 0x7f ? 0.25 : 1;
  }

  return Math.ceil(total);
}

function numberField(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`systemone 的 ${where} 不是有限数字`);
  }

  return value;
}

function answerOf(answers: Record<string, ClassifierAnswer>, key: string): ClassifierAnswer {
  const answer = answers[key];
  if (answer === undefined) {
    throw new Error(`systemone 响应缺少 answers.${key}`);
  }

  return answer;
}

function probabilityOf(value: unknown, where: string): number {
  const number = numberField(value, where);
  if (number < 0 || number > 1) {
    throw new Error(`systemone 的 ${where} 不在 0～1`);
  }

  return number;
}

function timeoutOf(
  result: ClassifierResult,
  signal: AbortSignal,
  status: number | null,
): boolean {
  if (status !== null) {
    return false;
  }

  const reason = signal.aborted ? (signal.reason as { readonly name?: unknown } | undefined) : undefined;
  if (reason?.name === "TimeoutError") {
    return true;
  }

  return /TimeoutError|timed out|未响应|timeout/iu.test(result.errorMessage ?? "");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jsonTextOf(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function attemptsOf(cause: unknown): number {
  const attempts = (cause as { readonly attempts?: unknown } | null)?.attempts;

  return typeof attempts === "number" && Number.isFinite(attempts) ? attempts : 0;
}

function statusOf(cause: unknown): number | null {
  const status = (cause as { readonly responseStatus?: unknown } | null)?.responseStatus;

  return typeof status === "number" && status >= 200 && status < 300 ? status : null;
}
