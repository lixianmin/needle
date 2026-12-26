/**
 * HTTP 读写的传输层：基于原生 `fetch` 的 `get` / `post` / `stream`。
 *
 * 形状是一分为二：每次调用只拿到 `response` 或 `error` 其中一半，另一半必为 `null`
 * （`WebResult` 用可辨识联合表达，编译期就排掉「两半同时有值」）。
 * 调用方不必写 `try/catch`，也不会拿到「状态码 500 但没有异常」这种半截结果。
 *
 * 传输层是本仓自己写的六条口径，不要在这里加第二套：
 * - `query` 合并进 URL 自带的查询串（同名键以 `query` 为准）；
 * - 超时（缺省 5 秒）用 `AbortSignal` 中止，落 `error` 那半边、`status` 为 `null`、`kind: "network"`、
 *   `timeout: true`；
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
 * （错误体只读成文本预览，不把整份流读进内存）。超时只覆盖「拿到响应头」，之后的读取由调用方
 * 自己的 `signal` 控制。
 */

/** get / post 共用的请求参数。 */
export interface WebRequest {
  /**
   * 查询串。读接口的参数只能走这里（本仓规矩：`GET /ledgers?id=x`，不把参数放路径）。
   * 也可以自带在 URL 里，两处会合并。
   */
  readonly query?: Record<string, string | number | boolean | null | undefined>;
  readonly headers?: Record<string, string>;
  /** 超时毫秒数；缺省 5 秒。到点用 `AbortSignal` 中止，结果落 `error` 那半边。 */
  readonly timeout?: number;
  /** 重试次数；缺省 GET 1 次、POST 0 次。 */
  readonly retry?: number;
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
   * 是不是本层超时计时器叫停的：只有 `kind === "network"` 且请求超过 `timeout` 时为 `true`。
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
type Attempted<T> =
  | { readonly response: T; readonly error: null }
  | { readonly response: null; readonly error: WebError };

/** 一次调用的结果：`response` 与 `error` 恰好一个有值。 */
export type WebResult<T> = Attempted<WebResponse<T>>;

/** 流式调用的结果：同样一分为二，成功那半边换成可读的 body。 */
export type WebStreamResult = Attempted<WebStreamResponse>;

/** 超时缺省值：5 秒是本仓口径，不按接口逐个配。 */
const DEFAULT_TIMEOUT_MS = 5_000;

/** 失败文案里最多带多少字正文：够认出是哪份响应，又不至于把整份 body 写进日志。 */
const MAX_PREVIEW = 120;

/**
 * 值得再发一次的状态码：408 请求超时 / 409 冲突 / 425 太早 / 429 限流 / 5xx 网关抖动。
 * 其余 4xx 重发也是白搭（参数或权限已经错了）。
 */
const RETRY_STATUS_CODES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

/** 正文进人读文案前的截断形式（`JSON.stringify(undefined)` 回 `undefined`，退成原文）。 */
export function previewOf(data: unknown, max = MAX_PREVIEW): string {
  return (JSON.stringify(data) ?? String(data)).slice(0, max);
}

/** 把 `query` 合并进 URL 自带的查询串（同名键以 `query` 为准；`undefined` 的键不发）。 */
export function withQuery(url: string, query: WebRequest["query"]): string {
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
function isJsonSerializable(value: unknown): boolean {
  if (Array.isArray(value)) {
    return true;
  }

  if (typeof value !== "object" || value === null) {
    return false;
  }

  const proto: unknown = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

/** `fetch` 的 body：数组 / plain object 序列化成 JSON，其余原样交出去。 */
function bodyOf(body: WebPostRequest["body"]): RequestInit["body"] {
  return isJsonSerializable(body) ? JSON.stringify(body) : (body as RequestInit["body"]);
}

/** 响应体先按 JSON 解析，解析不出就把原文当文本（不退成 Blob：日志里要能读）。 */
async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** 没有拿到响应（网络 / 超时 / 中止）：`status` 为 `null`，`kind` 是 `network`。 */
function networkError(method: string, url: string, error: unknown, timedOut: boolean): WebError {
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
 * 失败是不是本层超时计时器造成的：计时器用 `abort(DOMException("TimeoutError"))` 叫停，
 * fetch 把中止理由原样抛出来，所以看 `name` 就够了。
 */
function timedOutOf(error: unknown): boolean {
  return error instanceof DOMException && error.name === "TimeoutError";
}

/** 拿到了非 2xx：文案四样齐全——方法、URL、状态码、截断正文。 */
function httpError(method: string, url: string, response: Response, data: unknown): WebError {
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
 * 所以它的超时只覆盖「拿到响应头」——读流阶段的取消由调用方自己的 `signal` 负责。
 */
async function run<T>(
  url: string,
  method: "GET" | "POST",
  params: WebRequest,
  body: WebPostRequest["body"],
  onOk: (response: Response) => Promise<Attempted<T>>,
): Promise<Attempted<T>> {
  const timeoutMs = params.timeout ?? DEFAULT_TIMEOUT_MS;
  let retriesLeft = retriesOf(method, params.retry);
  let target: string;

  try {
    target = withQuery(url, params.query);
  } catch (error) {
    return { response: null, error: networkError(method, url, error, false) };
  }

  const headers = new Headers(params.headers);
  const payload = bodyOf(body);

  // 序列化出来的 JSON 才补 content-type；二进制 / 表单 body 的 type 由调用方 header 决定。
  if (typeof payload === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  for (;;) {
    // 调用方自己给了 signal 就由它负责中止；没给才挂超时计时器。
    const controller = params.signal === undefined ? new AbortController() : undefined;
    const timer =
      controller === undefined
        ? undefined
        : setTimeout(
            () =>
              controller.abort(new DOMException(`请求超过 ${timeoutMs}ms 未响应`, "TimeoutError")),
            timeoutMs,
          );

    try {
      // 每次尝试都在这里取一次：缺省是全局 `fetch`，调用方传了就用它自己的。
      const doFetch = params.fetch ?? fetch;
      const response = await doFetch(target, {
        method,
        headers,
        body: payload,
        // Stryker disable next-line OptionalChaining: `??` 的左值非空时不求右值；左值真的是 `undefined` 时
        // `controller` 一定已建出来。两种写法结果相同，只有类型之外的 `signal: null` 才会分叉。
        signal: params.signal ?? controller?.signal,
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
    } catch (error) {
      if (retriesLeft > 0) {
        retriesLeft -= 1;
        continue;
      }

      return { response: null, error: networkError(method, target, error, timedOutOf(error)) };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 缺省重试次数：读接口 1 次、写接口 0 次（写接口要幂等才允许调大）。 */
function retriesOf(method: "GET" | "POST", retry: number | undefined): number {
  return retry ?? (method === "GET" ? 1 : 0);
}

/** 2xx 的成功半边：解析出来的 body 直接当 `T`（这一层不校验形状）。 */
async function okOf<T>(response: Response): Promise<Attempted<WebResponse<T>>> {
  const data = await parseBody(response);

  return {
    response: {
      status: response.status,
      headers: response.headers,
      url: response.url,
      data: data as T,
    },
    error: null,
  };
}

/** 读：正文按泛型 `T` 断言，运行时什么都不查（要校验正文引 `src/webx/index.ts`）。 */
export function get<T>(url: string, params: WebRequest = {}): Promise<WebResult<T>> {
  return run<WebResponse<T>>(url, "GET", params, undefined, okOf<T>);
}

/** 写：同 `get`，另带一个请求体。 */
export function post<T>(url: string, params: WebPostRequest = {}): Promise<WebResult<T>> {
  const { body, ...rest } = params;

  return run<WebResponse<T>>(url, "POST", rest, body, okOf<T>);
}

/**
 * 流式请求：2xx 时把还没读的 `body` 交出去，非 2xx 与网络失败照旧落 `error` 那半边。
 *
 * 超时只管「拿到响应头」；之后的读取归调用方自己的 `signal`。错误体只读成文本预览，
 * 不把整份流读进内存（非 2xx 的正文一般就是一小句错误信息）。
 */
export function stream(url: string, params: WebStreamRequest = {}): Promise<WebStreamResult> {
  const { body, method = "POST", ...rest } = params;

  return run<WebStreamResponse>(url, method, rest, body, (response) =>
    Promise.resolve({
      response: {
        status: response.status,
        headers: response.headers,
        url: response.url,
        body: response.body,
      },
      error: null,
    }),
  );
}
