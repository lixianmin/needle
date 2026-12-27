/**
 * `web_search` 工具：key 检查、参数夹取、日志与 DeepSeek 搜索实现都在本文件。
 */
import { type ToolRegistration } from "@earendil-works/pi-durable";
import { type Static } from "@earendil-works/pi-schema";
import { type WebToolDeps } from "./deps.js";
import { MISSING_KEY_REASON } from "./lib/limits.js";
import type { FetchImpl } from "./lib/page.js";
import { type Failure } from "./lib/result.js";
import { WEB_SEARCH_TOOL_NAME } from "./names.js";
/** 工具名常量在这里也转出一份；`index.ts` 实际取 `names.ts`。 */
export { WEB_SEARCH_TOOL_NAME };
/** 缺 key 的唯一说法：不静默换源，也不发一次必然 401 的请求。 */
export { MISSING_KEY_REASON };
declare const SEARCH_PARAMS: import("@earendil-works/pi-schema").Schema<{
    query: string;
    count?: number | undefined;
}>;
/** `web_search` 的入参。 */
type WebSearchParams = Static<typeof SEARCH_PARAMS>;
/** 一条搜索结果的形状：trace、回执与结果共用这一处定义。 */
export type WebSearchResult = {
    readonly title: string;
    readonly url: string;
    readonly snippet: string;
    readonly publishedAt?: string;
};
/** 一次搜索的 trace：总条数 + 前几条结果。 */
export interface WebSearchTrace {
    readonly count: number;
    readonly results: readonly WebSearchResult[];
}
/**
 * 思考过程最多列几条结果。
 *
 * 5 是「一眼看清搜到了什么」与体积的折中（单条消息的 trace 增量目标 < 2KB）：
 * 再多就变成把搜索结果搬家，想看全的点链接去原页面。
 */
export declare const WEB_SEARCH_TRACE_LIMIT = 5;
/**
 * 单条摘要的字数上限。
 *
 * 120 是「窄屏两行说清是哪条」的经验值；摘要再长就把 trace 撑成半篇正文，而正文不进 trace。
 */
export declare const WEB_SEARCH_SNIPPET_CHARS = 120;
/** 一次搜索的结果：`missingKey` 单列，因为缺 key 与调用失败的日志文案不同。 */
export type WebSearchOutcome = {
    readonly ok: true;
    readonly text: string;
    readonly results: readonly WebSearchResult[];
} | {
    readonly ok: false;
    readonly reason: string;
    readonly missingKey: boolean;
};
/** DeepSeek 搜索回执：成功的正文与结果，或失败原因。 */
export type WebSearchReceipt = {
    readonly ok: true;
    readonly text: string;
    readonly results: readonly WebSearchResult[];
} | Failure;
export declare function clampCount(raw: number | undefined): number;
export declare function deepseekKey(env: Readonly<Record<string, string | undefined>>): string;
/**
 * 把搜索响应裁成日志/工具可用的文本：返回结构化结果与拼接正文。
 * 不把响应正文拼进错误原因（可能是任意内容，也会把错误变噪声）。
 */
export declare function shapeSearch(payload: unknown, maxChars: number): WebSearchReceipt;
export declare function searchWeb(fetchImpl: FetchImpl, key: string, query: string, count: number, maxChars: number, cancel?: AbortSignal): Promise<WebSearchReceipt>;
/**
 * 搜索结果 → 工具 `details` 里的 trace：前 {@link WEB_SEARCH_TRACE_LIMIT} 条，摘要截短，URL 脱敏。
 *
 * 脱敏是必须的：`details` 会随 `step` 帧出去、也会落 `chat_message.steps`，带 `user:pass@`
 * 的地址一旦落库就是永久的凭据泄漏（与日志同一个口径，见 `redactUrl`）。
 * `count` 保留接口返回的总条数，前端才能说「还有 N 条」。
 */
export declare function searchTraceOf(results: readonly WebSearchResult[]): WebSearchTrace;
/**
 * 工具 `details` → trace：形状不对就不填（`web_fetch` 的 `details` 是空对象，旧帧也可能没有）。
 *
 * 判据只有「`count` 是数、`results` 是数组」两条：别的字段坏了只是少显示几行，不拓到整条回答。
 */
export declare function webTraceOf(details: unknown): WebSearchTrace | undefined;
/**
 * 搜一次，不抛也不打日志：只把入参夹取做完，日志留给 {@link webSearchTool}。
 *
 * 缺 key 早于任何请求：不静默换源，也不发一次必然 401 的请求。
 */
export declare function searchOf(deps: WebToolDeps, params: WebSearchParams, signal?: AbortSignal): Promise<WebSearchOutcome>;
export declare function webSearchTool(deps?: WebToolDeps): ToolRegistration<typeof SEARCH_PARAMS>;
//# sourceMappingURL=web-search.d.ts.map