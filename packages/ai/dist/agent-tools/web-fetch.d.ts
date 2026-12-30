/**
 * `web_fetch` 工具：判定层在 `lib/page.ts`，本文件只做参数夹取、日志与回执转发。
 */
import { type ToolRegistration } from "@earendil-works/pi-durable";
import { type Static } from "@earendil-works/pi-schema";
import { type WebToolDeps } from "./deps.js";
import { fetchPage } from "./lib/page.js";
import { WEB_FETCH_TOOL_NAME } from "./names.js";
export { WEB_FETCH_TOOL_NAME };
declare const FETCH_PARAMS: import("@earendil-works/pi-schema").Schema<{
    url: string;
    maxChars?: number | undefined;
    raw?: boolean | undefined;
}>;
/** `web_fetch` 的入参。 */
type FetchParams = Static<typeof FETCH_PARAMS>;
/** 一次抓取的回执：成功是「元信息 + 正文」，失败是一句可读原因（判定层不抛）。 */
export type FetchOutcome = Awaited<ReturnType<typeof fetchPage>>;
/** 抓一次，不抛也不打日志：参数夹取与判定都在 `lib/page.ts`，日志留给 {@link webFetchTool}。 */
export declare function fetchOf(deps: WebToolDeps, params: FetchParams, signal?: AbortSignal): Promise<FetchOutcome>;
export declare function webFetchTool(deps?: WebToolDeps): ToolRegistration<typeof FETCH_PARAMS>;
//# sourceMappingURL=web-fetch.d.ts.map