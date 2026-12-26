import { type FetchImpl, type FetchReceipt } from "./http.js";
/**
 * 抓一个 URL：手动跟跳（每跳校验），返回文本回执。
 * 来源标记取任一跳命中即标记（保守口径）；3xx 不读正文但流必须取消。
 */
export declare function fetchPage(fetchImpl: FetchImpl, rawUrl: string, maxChars: number, cancel?: AbortSignal): Promise<FetchReceipt>;
/** 入参的 maxChars 夹在 [1, MAX_MAX_CHARS]；未给用 DEFAULT_MAX_CHARS。 */
export declare function clampMaxChars(raw: number | undefined): number;
//# sourceMappingURL=page.d.ts.map