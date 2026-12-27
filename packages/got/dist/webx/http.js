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
/** 超时缺省值：10 秒是本仓口径，不按接口逐个配。 */
const DEFAULT_TIMEOUT_MS = 10_000;
/** 失败文案里最多带多少字正文：够认出是哪份响应，又不至于把整份 body 写进日志。 */
const MAX_PREVIEW = 120;
/**
 * 值得再发一次的状态码：408 请求超时 / 409 冲突 / 425 太早 / 429 限流 / 5xx 网关抖动。
 * 其余 4xx 重发也是白搭（参数或权限已经错了）。
 */
const RETRY_STATUS_CODES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
/** 正文进人读文案前的截断形式（`JSON.stringify(undefined)` 回 `undefined`，退成原文）。 */
export function previewOf(data, max = MAX_PREVIEW) {
    return (JSON.stringify(data) ?? String(data)).slice(0, max);
}
/** 把 `query` 合并进 URL 自带的查询串（同名键以 `query` 为准；`undefined` 的键不发）。 */
export function withQuery(url, query) {
    if (query === undefined) {
        return url;
    }
    const target = new URL(url);
    for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) {
            target.searchParams.set(key, typeof value === "string" ? value : JSON.stringify(value));
        }
    }
    return target.toString();
}
/** 数组与 plain object 当 JSON 发（`FormData` / `Blob` / `URLSearchParams` 不算）。 */
function isJsonSerializable(value) {
    if (Array.isArray(value)) {
        return true;
    }
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}
/** `fetch` 的 body：数组 / plain object 序列化成 JSON，其余原样交出去。 */
function bodyOf(body) {
    return isJsonSerializable(body) ? JSON.stringify(body) : body;
}
/** 响应体先按 JSON 解析，解析不出就把原文当文本（不退成 Blob：日志里要能读）。 */
async function parseBody(response) {
    const text = await response.text();
    try {
        return JSON.parse(text);
    }
    catch {
        return text;
    }
}
/** 没有拿到响应（网络 / 超时 / 中止）：`status` 为 `null`，`kind` 是 `network`。 */
function networkError(method, url, error, timedOut) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
        status: null,
        kind: "network",
        message: `[${method}] ${JSON.stringify(url)}: <no response> ${detail}`,
        url,
        data: null,
        ...(timedOut ? { timeout: true } : {}),
    };
}
/**
 * 失败是不是超时造成的：`AbortSignal.timeout` 的中止理由是 `DOMException("TimeoutError")`，
 * 调用方 signal 以同样原因中止也一样；fetch 把中止理由原样抛出来，所以看 `name` 就够了。
 */
function timedOutOf(error) {
    return error instanceof DOMException && error.name === "TimeoutError";
}
/** 拿到了非 2xx：文案四样齐全——方法、URL、状态码、截断正文。 */
function httpError(method, url, response, data) {
    const head = `[${method}] ${JSON.stringify(url)}: ${response.status} ${response.statusText}`;
    return {
        status: response.status,
        kind: "http",
        message: `${head.trimEnd()} ${previewOf(data)}`,
        url,
        data,
    };
}
/**
 * 发一次请求并按本文件的口径归一：2xx 那一半长什么样由 `onOk` 决定。
 *
 * `get` / `post` 的 `onOk` 把 body 读成 JSON 或文本；`stream` 的 `onOk` 直接把还没读的流交出去，
 * 挂在 `fetch` 上的同一条信号到点后也会中止后续读 `body`。
 */
async function run(url, method, params, body, onOk) {
    let retriesLeft = retriesOf(method, params.retry);
    let target;
    try {
        target = withQuery(url, params.query);
    }
    catch (error) {
        return { response: null, error: networkError(method, url, error, false) };
    }
    const headers = new Headers(params.headers);
    const payload = bodyOf(body);
    // 序列化出来的 JSON 才补 content-type；二进制 / 表单 body 的 type 由调用方 header 决定。
    if (typeof payload === "string" && !headers.has("content-type")) {
        headers.set("content-type", "application/json");
    }
    for (;;) {
        // 调用方自己给了 signal 就原样交给 fetch；没给才在每次尝试新建一个缺省超时信号。
        const signal = params.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
        try {
            // 每次尝试都在这里取一次：缺省是全局 `fetch`，调用方传了就用它自己的。
            const doFetch = params.fetch ?? fetch;
            const response = await doFetch(target, {
                method,
                headers,
                body: payload,
                signal,
            });
            if (!response.ok) {
                const data = await parseBody(response);
                if (retriesLeft > 0 && RETRY_STATUS_CODES.has(response.status)) {
                    retriesLeft -= 1;
                    continue;
                }
                return { response: null, error: httpError(method, target, response, data) };
            }
            return await onOk(response);
        }
        catch (error) {
            if (retriesLeft > 0) {
                retriesLeft -= 1;
                continue;
            }
            return { response: null, error: networkError(method, target, error, timedOutOf(error)) };
        }
    }
}
/** 缺省重试次数：读接口 1 次、写接口 0 次（写接口要幂等才允许调大）。 */
function retriesOf(method, retry) {
    return retry ?? (method === "GET" ? 1 : 0);
}
/** 2xx 的成功半边：解析出来的 body 直接当 `T`（这一层不校验形状）。 */
async function okOf(response) {
    const data = await parseBody(response);
    return {
        response: {
            status: response.status,
            headers: response.headers,
            url: response.url,
            data: data,
        },
        error: null,
    };
}
/** 读：正文按泛型 `T` 断言，运行时什么都不查（要校验正文引 `src/webx/index.ts`）。 */
export function get(url, params = {}) {
    return run(url, "GET", params, undefined, okOf);
}
/** 写：同 `get`，另带一个请求体。 */
export function post(url, params = {}) {
    const { body, ...rest } = params;
    return run(url, "POST", rest, body, okOf);
}
/**
 * 流式请求：2xx 时把还没读的 `body` 交出去，非 2xx 与网络失败照旧落 `error` 那半边。
 *
 * 超时由挂在 `fetch` 上的信号决定：缺省 10 秒或调用方信号到点后，后续读 `body` 也会被同一条
 * 信号中止。错误体只读成文本预览，不把整份流读进内存（非 2xx 的正文一般就是一小句错误信息）。
 */
export function stream(url, params = {}) {
    const { body, method = "POST", ...rest } = params;
    return run(url, method, rest, body, (response) => Promise.resolve({
        response: {
            status: response.status,
            headers: response.headers,
            url: response.url,
            body: response.body,
        },
        error: null,
    }));
}
