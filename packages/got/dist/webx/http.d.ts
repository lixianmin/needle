/**
 * HTTP 读写的传输层：基于原生 `fetch` 的 `get` / `post` / `stream`。
 *
 * 形状是一分为二：每次调用只拿到 `response` 或 `error` 其中一半，另一半必为 `null`
 * （`WebResult` 用可辨识联合表达，编译期就排掉「两半同时有值」）。
 * 调用方不必写 `try/catch`，也不会拿到「状态码 500 但没有异常」这种半截结果。
 *
 * 传输层是本仓自己写的六条口径，不要在这里加第二套：
 * - `query` 合并进 URL 自带的查询串（同名键以 `query` 为准）；
 * - 超时：没传 `signal` 时每次尝试用 `AbortSignal.timeout(10 秒)` 兜底；传了 `signal` 就原样交给 `fetch`，
 *   取消与超时都由调用方负责（可用 `AbortSignal.timeout` / `AbortSignal.any([...])` 组合）。超时中止落
 *   `error` 那半边、`status` 为 `null`、`kind: "network"`、`timeout: true`；
 * - 重试：GET 缺省 1 次、POST 缺省 0 次（写接口要幂等才允许调大），只对网络错误与
 *   408 / 409 / 425 / 429 / 500 / 502 / 503 / 504 重试；
 * - 请求体：plain object / 数组序列化成 JSON 并补 `content-type`；
 * - 响应体：先按 JSON 解析，解析不出退回文本；
 * - 错误归一：非 2xx 走 `error` 那半边，`data` 是解析后的错误体，文案带方法 / URL / 状态码 / 正文预览。
 *
 * **这一层不校验正文，也不 import pi-schema**：调用引 `src/webx/index.ts`，
 * 它在本层的成功半边之上再查一次。
 *
 * `stream` 是同一套口径的流式版本：2xx 时把**还没读**的 `body` 交出去，非 2xx 照旧落 `error`
 * （错误体只读成文本预览，不把整份流读进内存）。超时由挂在 `fetch` 上的信号决定：缺省 10 秒或
 * 调用方信号到点后，后续读 `body` 也会被同一条信号中止。
 */
/** get / post 共用的请求参数。 */
export interface WebRequest {
    /**
     * 查询串。读接口的参数只能走这里（本仓规矩：`GET /ledgers?id=x`，不把参数放路径）。
     * 也可以自带在 URL 里，两处会合并。
     */
    readonly query?: Record<string, string | number | boolean | null | undefined>;
    readonly headers?: Record<string, string>;
    /** 重试次数；缺省 GET 1 次、POST 0 次。 */
    readonly retry?: number;
    /**
     * 中止信号。没传时每次尝试用 `AbortSignal.timeout(10 秒)` 兜底；传了就原样交给 `fetch`，
     * webx 不挂任何计时器，取消与超时都由调用方负责（可用 `AbortSignal.timeout` /
     * `AbortSignal.any([...])` 组合）。
     */
    readonly signal?: AbortSignal;
    /**
     * 注入点：缺省读全局 `fetch`（调用时才读，测试可以直接替掉 `globalThis.fetch`）。
     * 已经有自己的 fetch 包装（例如打分器带测试用的假 fetch）时从这里传进来。
     */
    readonly fetch?: typeof fetch;
}
/** post 才有的请求体：plain object / 数组由本文件序列化成 JSON。 */
export interface WebPostRequest extends WebRequest {
    readonly body?: RequestInit["body"] | Record<string, unknown>;
}
/** stream 的请求参数：与 post 同一套，另加一个方法（缺省 POST）。 */
export interface WebStreamRequest extends WebPostRequest {
    /** 只有 GET 的重试缺省才是 1 次；流式调用点都是带请求体的 POST，所以缺省 POST。 */
    readonly method?: "GET" | "POST";
}
/** 成功的那半边：`data` 是解析后的 body（JSON 响应自动解析，解析不出就是文本）。 */
export interface WebResponse<T> {
    readonly status: number;
    readonly headers: Headers;
    /** 实际响应地址（自动跟跳后的最终地址）。 */
    readonly url: string;
    readonly data: T;
}
/** 失败的那半边：没有拿到响应（网络 / 超时 / 中止）时 `status` 为 `null`。 */
export interface WebError {
    readonly status: number | null;
    /**
     * 失败的种类：`network` = 没拿到响应；`http` = 拿到非 2xx；
     * `schema` = 拿到 2xx 但正文不符合传入的 schema（`status` 是那个 2xx，由 `src/webx/index.ts` 判）。
     * 调用方据此决定怎么拼文案：`schema` 的 `message` 已经自带 url 与截断后的正文。
     */
    readonly kind: "http" | "network" | "schema";
    readonly message: string;
    /**
     * 是不是超时叫停的：只有 `kind === "network"` 且中止理由是 `TimeoutError` 时为 `true`
     * （缺省 10 秒超时，或调用方 `signal` 以 `TimeoutError` 原因中止）。
     * 调用方据此决定要不要重发（超时值得重试，连接被掐、证书错重发也是白搭）。
     */
    readonly timeout?: boolean;
    /**
     * 实际请求的地址（含合并进去的查询串）。排查时要能单独拿到它：
     * `message` 里混着方法、状态码与正文预览，让调用方从文案里反解 URL 是件徒劳的事。
     */
    readonly url: string;
    /** 服务端错误体：解析得出就是解析结果，否则是原文；都没有时 `null`。 */
    readonly data: unknown;
}
/** 流式成功的那半边：`body` 是还没读的响应流（`204` 这类没有 body 的响应是 `null`）。 */
export interface WebStreamResponse {
    readonly status: number;
    readonly headers: Headers;
    /** 实际响应地址（自动跟跳后的最终地址）。 */
    readonly url: string;
    readonly body: ReadableStream<Uint8Array> | null;
}
/** 一分为二的通用形状：两个导出类型只差 `response` 那一半。 */
type Attempted<T> = {
    readonly response: T;
    readonly error: null;
} | {
    readonly response: null;
    readonly error: WebError;
};
/** 一次调用的结果：`response` 与 `error` 恰好一个有值。 */
export type WebResult<T> = Attempted<WebResponse<T>>;
/** 流式调用的结果：同样一分为二，成功那半边换成可读的 body。 */
export type WebStreamResult = Attempted<WebStreamResponse>;
/** 正文进人读文案前的截断形式（`JSON.stringify(undefined)` 回 `undefined`，退成原文）。 */
export declare function previewOf(data: unknown, max?: number): string;
/** 把 `query` 合并进 URL 自带的查询串（同名键以 `query` 为准；`undefined` 的键不发）。 */
export declare function withQuery(url: string, query: WebRequest["query"]): string;
/** 读：正文按泛型 `T` 断言，运行时什么都不查（要校验正文引 `src/webx/index.ts`）。 */
export declare function get<T>(url: string, params?: WebRequest): Promise<WebResult<T>>;
/** 写：同 `get`，另带一个请求体。 */
export declare function post<T>(url: string, params?: WebPostRequest): Promise<WebResult<T>>;
/**
 * 流式请求：2xx 时把还没读的 `body` 交出去，非 2xx 与网络失败照旧落 `error` 那半边。
 *
 * 超时由挂在 `fetch` 上的信号决定：缺省 10 秒或调用方信号到点后，后续读 `body` 也会被同一条
 * 信号中止。错误体只读成文本预览，不把整份流读进内存（非 2xx 的正文一般就是一小句错误信息）。
 */
export declare function stream(url: string, params?: WebStreamRequest): Promise<WebStreamResult>;
export {};
//# sourceMappingURL=http.d.ts.map