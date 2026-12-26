/**
 * 协议客户端自己的 JSON POST 传输：超时、错误归一与 fetch 注入。
 *
 * 只服务 System One 客户端，不引入 teacher 的 `webx`，也不依赖 pi-schema。
 */
export type WebPostRequest = {
    readonly headers?: Record<string, string>;
    readonly body?: unknown;
    readonly timeout?: number;
    readonly retry?: number;
    readonly fetch?: typeof fetch;
};
export type WebResponse<T> = {
    readonly status: number;
    readonly headers: Headers;
    readonly data: T;
};
export type WebError = {
    readonly status: number | null;
    readonly kind: "http" | "network";
    readonly message: string;
    readonly timeout?: boolean;
    readonly url: string;
    readonly data: unknown;
};
type Attempted<T> = {
    readonly response: T;
    readonly error: null;
} | {
    readonly response: null;
    readonly error: WebError;
};
export type WebResult<T> = Attempted<WebResponse<T>>;
export declare function previewOf(data: unknown, max?: number): string;
/** 发一次 JSON POST：2xx 解析正文，其余按失败半边返回。 */
export declare function postJson<T>(url: string, params?: WebPostRequest): Promise<WebResult<T>>;
export {};
//# sourceMappingURL=http.d.ts.map