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
import { type Schema, type Static } from "@earendil-works/pi-schema";
import { stream, type WebPostRequest, type WebRequest, type WebResult } from "./http.js";
export type { WebError, WebResponse, WebResult, WebStreamResponse, WebStreamResult, } from "./http.js";
/** 读：传 `schema` 时 `data` 是 `Static<S>`，不传时按泛型断言（老口径，运行时什么都不查）。 */
declare function webxGet<S extends Schema>(url: string, params: WebRequest & {
    readonly schema: S;
}): Promise<WebResult<Static<S>>>;
declare function webxGet<T>(url: string, params?: WebRequest): Promise<WebResult<T>>;
/** 写：同 `webxGet` 的 schema 口径，另带一个请求体。 */
declare function webxPost<S extends Schema>(url: string, params: WebPostRequest & {
    readonly schema: S;
}): Promise<WebResult<Static<S>>>;
declare function webxPost<T>(url: string, params?: WebPostRequest): Promise<WebResult<T>>;
/** 对外三个方法：`get` 读、`post` 写、`stream` 读写流（不提供 put / patch / delete）。 */
export declare const webx: {
    get: typeof webxGet;
    post: typeof webxPost;
    stream: typeof stream;
};
//# sourceMappingURL=webx.d.ts.map