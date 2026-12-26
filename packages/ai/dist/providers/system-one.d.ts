import { LlmLogStore } from "./llm-log.js";
/** 缺省模型。 */
export declare const DEFAULT_MODEL = "Kev-4b";
/** 缺省上下文预算：32000。 */
export declare const DEFAULT_CONTEXT_TOKENS = 32000;
/** 同端点可重试失败退避重试次数（不含首次请求）：缺省 2 次。 */
export declare const DEFAULT_RETRIES = 2;
/** 单次请求超时。 */
export declare const DEFAULT_TIMEOUT_MS = 30000;
/** 厂商实现种类。 */
export type SystemOneClientKind = "siliconflow" | "opencode";
/** 配置值 → 实现种类：只认 `opencode`，其余都按 `siliconflow`。 */
export declare function systemOneClientKindOf(value: string): SystemOneClientKind;
/** 一条请求里的问题。 */
export type SystemOneQuestion = {
    type: "noul" | "choice" | "score";
    instructions?: Readonly<Record<string, unknown>>;
    criteria?: {
        readonly true: string;
        readonly false: string;
    };
    choices?: readonly string[];
};
/** 一批问题：键是答案的键（`answers.<key>`）。 */
export type SystemOneQuestions = Readonly<Record<string, SystemOneQuestion>>;
/** `noul` 的结果：键与「是」的概率。 */
export type NoulAnswer = {
    key: string;
    truth: number;
};
/** `choice` 的结果。 */
export type ChoiceAnswer = {
    key: string;
    choice: string;
    confidence: number;
    probabilities: Record<string, number>;
};
/** `score` 的结果。 */
export type ScoreAnswer = {
    key: string;
    value: number;
};
/** 构造参数：api key 必填，其余都有缺省。 */
export type SystemOneClientOptions = {
    readonly apiKey: string;
    readonly model?: string;
    readonly endpoints?: readonly string[];
    readonly timeoutMs?: number;
    readonly retries?: number;
    readonly retryDelayMs?: number;
    readonly contextTokens?: number;
    readonly batchLimit?: number;
    readonly fetchImpl?: typeof fetch;
    /** 外置日志的落点：只给测试换目录用。 */
    readonly logStore?: LlmLogStore;
};
export type SystemOneRequestOptions = {
    readonly deadlineAt?: number;
    readonly onAttempt?: () => void;
    readonly requestId?: string;
};
/** 协议客户端：具体实现只补端点拼法、请求头与批条数。 */
export declare abstract class SystemOneClient {
    protected readonly apiKey: string;
    private readonly _model;
    private readonly _endpoints;
    private readonly _timeoutMs;
    private readonly _retries;
    private readonly _retryDelayMs;
    private readonly _contextTokens;
    private readonly _batchLimit;
    private readonly _fetchImpl;
    private readonly _logStore;
    private readonly _calls;
    protected constructor(options: SystemOneClientOptions);
    protected abstract requestUrlOf(endpoint: string): string;
    protected abstract headersOf(): Record<string, string>;
    protected get batchLimit(): number;
    noul(questions: SystemOneQuestions, state: string, options?: SystemOneRequestOptions): Promise<NoulAnswer[]>;
    choice(questions: SystemOneQuestions, state: string): Promise<ChoiceAnswer[]>;
    score(questions: SystemOneQuestions, state: string): Promise<ScoreAnswer[]>;
    private _ask;
    private _batches;
    private _requestBatch;
    private _requestTimeoutMs;
    private _nextCall;
    private _logNoulRequest;
    private _logNoulResponse;
}
//# sourceMappingURL=system-one.d.ts.map