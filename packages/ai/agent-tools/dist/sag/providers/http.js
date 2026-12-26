/**
 * 协议客户端自己的 JSON POST 传输：超时、错误归一与 fetch 注入。
 *
 * 只服务 System One 客户端，不引入 teacher 的 `webx`，也不依赖 pi-schema。
 */
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_PREVIEW = 120;
const RETRY_STATUS_CODES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
export function previewOf(data, max = MAX_PREVIEW) {
    return (JSON.stringify(data) ?? String(data)).slice(0, max);
}
async function parseBody(response) {
    const text = await response.text();
    try {
        return JSON.parse(text);
    }
    catch {
        return text;
    }
}
function networkError(url, error, timedOut) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
        status: null,
        kind: "network",
        message: `[POST] ${JSON.stringify(url)}: <no response> ${detail}`,
        url,
        data: null,
        ...(timedOut ? { timeout: true } : {}),
    };
}
function timedOutOf(error) {
    return error instanceof DOMException && error.name === "TimeoutError";
}
function httpError(url, response, data) {
    const head = `[POST] ${JSON.stringify(url)}: ${response.status} ${response.statusText}`;
    return {
        status: response.status,
        kind: "http",
        message: `${head.trimEnd()} ${previewOf(data)}`,
        url,
        data,
    };
}
/** 发一次 JSON POST：2xx 解析正文，其余按失败半边返回。 */
export async function postJson(url, params = {}) {
    const timeoutMs = params.timeout ?? DEFAULT_TIMEOUT_MS;
    let retriesLeft = params.retry ?? 0;
    const headers = new Headers(params.headers);
    const payload = JSON.stringify(params.body);
    if (!headers.has("content-type")) {
        headers.set("content-type", "application/json");
    }
    for (;;) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new DOMException(`请求超过 ${timeoutMs}ms 未响应`, "TimeoutError")), timeoutMs);
        try {
            const doFetch = params.fetch ?? fetch;
            const response = await doFetch(url, {
                method: "POST",
                headers,
                body: payload,
                signal: controller.signal,
            });
            if (!response.ok) {
                const data = await parseBody(response);
                if (retriesLeft > 0 && RETRY_STATUS_CODES.has(response.status)) {
                    retriesLeft -= 1;
                    continue;
                }
                return { response: null, error: httpError(url, response, data) };
            }
            const data = await parseBody(response);
            return {
                response: { status: response.status, headers: response.headers, data: data },
                error: null,
            };
        }
        catch (error) {
            if (retriesLeft > 0) {
                retriesLeft -= 1;
                continue;
            }
            return { response: null, error: networkError(url, error, timedOutOf(error)) };
        }
        finally {
            clearTimeout(timer);
        }
    }
}
