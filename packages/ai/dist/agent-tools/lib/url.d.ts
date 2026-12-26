import { type Failure } from "./result.js";
type UrlCheck = {
    readonly ok: true;
    readonly url: string;
} | Failure;
export declare function sourceMark(host: string): string;
/** 不回显原始串：它可能带 userinfo，而这个原因会被宿主原样打进日志。 */
export declare function redactUrl(raw: string): string;
/** 只允许 http/https 且不带凭据（user:pass@）：凭据不进日志。 */
export declare function urlCheck(raw: string): UrlCheck;
export {};
//# sourceMappingURL=url.d.ts.map