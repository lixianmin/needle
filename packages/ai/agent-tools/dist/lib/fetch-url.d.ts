export type Failure = {
    readonly ok: false;
    readonly reason: string;
};
export type UrlCheck = {
    readonly ok: true;
    readonly url: string;
} | Failure;
export type HopDecision = {
    readonly kind: "final";
} | {
    readonly kind: "redirect";
    readonly url: string;
} | {
    readonly kind: "fail";
    readonly reason: string;
};
export declare const fail: (reason: string) => Failure;
export declare const MAX_REDIRECTS = 5;
export declare const FETCH_TIMEOUT_MS = 15000;
export declare const MAX_RESPONSE_BYTES: number;
export declare const DEFAULT_MAX_CHARS = 20000;
export declare const MAX_MAX_CHARS = 100000;
export declare const DEFAULT_SEARCH_COUNT = 5;
export declare const MAX_SEARCH_COUNT = 10;
export declare const DEEPSEEK_SEARCH_URL = "https://api.deepseek.com/v1/tools/search";
export declare const DEEPSEEK_KEY_ENV = "DEEPSEEK_API_KEY";
export declare const MISSING_KEY_REASON = "\u672A\u914D\u7F6E DEEPSEEK_API_KEY\uFF08web_search \u53EA\u8D70 DeepSeek \u641C\u7D22\uFF0C\u4E0D\u56DE\u843D\u5230\u522B\u7684\u641C\u7D22\u6E90\uFF09";
export declare function sourceMark(host: string): string;
/** 不回显原始串：它可能带 userinfo，而这个原因会被宿主原样打进日志。 */
export declare function redactUrl(raw: string): string;
/** 只允许 http/https 且不带凭据（user:pass@）：凭据不进日志。 */
export declare function urlCheck(raw: string): UrlCheck;
/**
 * 下一跳决策：3xx 才看 Location；每一跳目标都重新过 `urlCheck`。
 * 首跳合法不代表第二跳合法（可能 302 到 file:// 或带凭据的地址）。
 */
export declare function nextHop(current: string, status: number, location: string | null, followed: number): HopDecision;
//# sourceMappingURL=fetch-url.d.ts.map