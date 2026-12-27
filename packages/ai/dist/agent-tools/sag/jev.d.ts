/**
 * SAG 判分胶水：分批、token 预算、重试退避、deadline、链路日志，基于 pi-ai 的 jev 模型。
 */
import type { ClassifierBoolAnswer, ClassifierContext } from "@earendil-works/pi-ai";
import { type JevProviderKind } from "../../providers/index.js";
import { LlmLogStore } from "./llm-log.js";
import type { JevRequestOptions } from "./types.js";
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
export declare class JevClassifier {
    private readonly _apiKey;
    private readonly _kind;
    private readonly _session;
    private readonly _model;
    private readonly _models;
    private readonly _timeoutMs;
    private readonly _retries;
    private readonly _retryDelayMs;
    private readonly _contextTokens;
    private readonly _batchLimit;
    private readonly _fetchImpl;
    private readonly _logStore;
    private readonly _calls;
    constructor(options: JevClassifierOptions);
    noul(context: ClassifierContext, options?: JevRequestOptions): Promise<Record<string, ClassifierBoolAnswer>>;
    private _ask;
    private _batches;
    private _requestBatch;
    private _requestTimeoutMs;
    private _nextCall;
    private _logNoulRequest;
    private _logNoulResponse;
}
//# sourceMappingURL=jev.d.ts.map