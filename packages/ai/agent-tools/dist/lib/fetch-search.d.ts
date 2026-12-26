import { type FetchImpl } from "./fetch-page.js";
import { type Failure } from "./fetch-url.js";
export type SearchRequest = {
    readonly url: string;
    readonly init: RequestInit;
};
export type SearchResult = {
    readonly title: string;
    readonly url: string;
    readonly snippet: string;
    readonly publishedAt?: string;
};
export type SearchReceipt = {
    readonly ok: true;
    readonly text: string;
    readonly results: readonly SearchResult[];
} | Failure;
export declare function clampCount(raw: number | undefined): number;
export declare function deepseekKey(env: Readonly<Record<string, string | undefined>>): string;
/** DeepSeek 搜索接口的请求：POST JSON，带 Bearer key 与 need_content。 */
export declare function searchRequest(key: string, query: string, count: number): SearchRequest;
/**
 * 把搜索响应裁成日志/工具可用的文本：返回结构化结果与拼接正文。
 * 不把响应正文拼进错误原因（可能是任意内容，也会把错误变噪声）。
 */
export declare function shapeSearch(payload: unknown, maxChars: number): SearchReceipt;
export declare function searchWeb(fetchImpl: FetchImpl, key: string, query: string, count: number, maxChars: number, cancel?: AbortSignal): Promise<SearchReceipt>;
//# sourceMappingURL=fetch-search.d.ts.map