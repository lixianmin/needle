import { type Failure } from "./result.js";
export type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;
export type FetchReceipt = {
    readonly ok: true;
    readonly text: string;
    readonly url: string;
    readonly status: number;
    readonly bytes: number;
    readonly contentType: string;
    readonly local: boolean;
} | Failure;
/**
 * 抓一个 URL：首跳过 `urlCheck`，重定向交给 fetch 自动跟跳，返回文本回执。
 * 来源标记与最终 URL 取 `response.url`；响应体流式读取最多 5 MiB。
 */
export declare function fetchPage(fetchImpl: FetchImpl, rawUrl: string, maxChars: number, cancel?: AbortSignal, raw?: boolean): Promise<FetchReceipt>;
/** 入参的 maxChars 夹在 [1, MAX_MAX_CHARS]；未给用 DEFAULT_MAX_CHARS。 */
export declare function clampMaxChars(raw: number | undefined): number;
//# sourceMappingURL=page.d.ts.map