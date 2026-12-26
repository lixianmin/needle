/**
 * `src/webx` 对外入口：服务端用的 `webx`（传输层 + schema 校验）与它出纳的类型。
 *
 * **逐条明写，不用 `export *`**：`http.ts` 与 `webx.ts` 都导出 `WebError` / `WebResponse` /
 * `WebResult` / `WebStreamResponse` / `WebStreamResult`，`export *` 遇到重名会静默不导出，
 * 调用方的 `import type { WebError } from "./webx/index.ts"` 就断了。这里只从一处取这些类型。
 *
 * **不要在校验层引本文件**：它经 `webx.ts` 把 pi-schema 带进主 bundle；只引 `src/webx/http.ts`。
 * 本文件供服务端与测试使用。
 */
export type { WebError, WebResponse, WebResult, WebStreamResponse, WebStreamResult, } from "./http.js";
export { webx } from "./webx.js";
//# sourceMappingURL=index.d.ts.map