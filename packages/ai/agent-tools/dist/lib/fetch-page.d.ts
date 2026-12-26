import { type Failure } from "./fetch-url.js";
export type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;
export type FetchReceipt = {
    readonly ok: true;
    readonly text: string;
    readonly url: string;
    readonly status: number;
    readonly bytes: number;
    readonly local: boolean;
} | Failure;
export declare function requestOnce(fetchImpl: FetchImpl, url: string, init: RequestInit, cancel: AbortSignal | undefined): Promise<{
    readonly ok: true;
    readonly response: Response;
} | Failure>;
/** 读响应体：超过 MAX_RESPONSE_BYTES 立即取消并拒整份读取；3xx 的 body 不读也要显式 cancel。 */
export declare function readBodyCapped(response: Response): Promise<{
    readonly ok: true;
    readonly bytes: Uint8Array;
} | Failure>;
/**
 * 抓一个 URL：手动跟跳（每跳校验），返回文本回执。
 * 来源标记取任一跳命中即标记（保守口径）；3xx 不读正文但流必须取消。
 */
export declare function fetchPage(fetchImpl: FetchImpl, rawUrl: string, maxChars: number, cancel?: AbortSignal): Promise<FetchReceipt>;
/** 入参的 maxChars 夹在 [1, MAX_MAX_CHARS]；未给用 DEFAULT_MAX_CHARS。 */
export declare function clampMaxChars(raw: number | undefined): number;
//# sourceMappingURL=fetch-page.d.ts.map