/**
 * HTTP 读写的 schema 版本：传输层在 `src/webx/http.ts`，本文件只在 2xx 的成功半边
 * 之上多查一次 pi-schema `schema`。
 *
 * 传 `schema` 时正文不符就落 `error` 那半边（`kind: "schema"`，`status` 照实是那个 2xx）、
 * 不抛；对上的话 `data` 的类型就是 `Static<typeof schema>`。不传 schema 的调用与纯传输层
 * 逐字一致（泛型只是编译期断言，运行时什么都不查）。
 *
 * **不要在校验层引本文件**：只引 `src/webx/http.ts`，否则 pi-schema 会进主 bundle。
 * 本文件供服务端与测试使用。
 */

import { compile, type Schema, type Static } from "@earendil-works/pi-schema";

import {
  get,
  post,
  previewOf,
  stream,
  type WebError,
  type WebPostRequest,
  type WebRequest,
  type WebResponse,
  type WebResult,
  withQuery,
} from "./http.js";

export type {
  WebError,
  WebResponse,
  WebResult,
  WebStreamResponse,
  WebStreamResult,
} from "./http.js";

/** 请求参数 + 一个要校验正文的 schema（不放进 `WebRequest`：泛型版不收它）。 */
type WebRequestWithSchema = WebRequest & { readonly schema?: Schema };

/**
 * 2xx 的正文不符合 schema：不是异常，落 `error` 那半边。
 * 文案带 url 与截断后的正文，`data` 是解析出来的原样正文（调用方可以自己再读一遍）。
 */
function schemaError(schema: Schema, url: string, response: WebResponse<unknown>): WebError | null {
  if (compile(schema).check(response.data)) {
    return null;
  }

  return {
    status: response.status,
    kind: "schema",
    message: `响应正文不符合约定形状（${url}）：${previewOf(response.data)}`,
    url,
    data: response.data,
  };
}

/** `schema` 报错里的地址：用合并 query 之后的那一个，与 `httpError` / `networkError` 同一口径。 */
function targetOf(url: string, query: WebRequest["query"]): string {
  try {
    return withQuery(url, query);
  } catch {
    // 地址本身解析不了：`get` / `post` 那边会把同一个失败折成 network 错误，这里退回原样即可
    return url;
  }
}

/** 传输层的结果再按 schema 判一次：失败那一半原样放行，只有成功那一半需要查。 */
function checked<T>(url: string, schema: Schema | undefined, result: WebResult<T>): WebResult<T> {
  if (result.error !== null) {
    return result;
  }

  const error = schema === undefined ? null : schemaError(schema, url, result.response);

  return error === null ? result : { response: null, error };
}

/** 读：传 `schema` 时 `data` 是 `Static<S>`，不传时按泛型断言（老口径，运行时什么都不查）。 */
function webxGet<S extends Schema>(
  url: string,
  params: WebRequest & { readonly schema: S },
): Promise<WebResult<Static<S>>>;
function webxGet<T>(url: string, params?: WebRequest): Promise<WebResult<T>>;
async function webxGet(url: string, params: WebRequestWithSchema = {}): Promise<WebResult<never>> {
  const { schema, ...options } = params;

  return checked<never>(targetOf(url, options.query), schema, await get<never>(url, options));
}

/** 写：同 `webxGet` 的 schema 口径，另带一个请求体。 */
function webxPost<S extends Schema>(
  url: string,
  params: WebPostRequest & { readonly schema: S },
): Promise<WebResult<Static<S>>>;
function webxPost<T>(url: string, params?: WebPostRequest): Promise<WebResult<T>>;
async function webxPost(
  url: string,
  params: WebPostRequest & { readonly schema?: Schema } = {},
): Promise<WebResult<never>> {
  const { schema, ...options } = params;

  return checked<never>(targetOf(url, options.query), schema, await post<never>(url, options));
}

/** 对外三个方法：`get` 读、`post` 写、`stream` 读写流（不提供 put / patch / delete）。 */
export const webx = {
  get: webxGet,
  post: webxPost,
  stream,
};
