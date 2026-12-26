import { type Failure } from "./result.js";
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
//# sourceMappingURL=http.d.ts.map