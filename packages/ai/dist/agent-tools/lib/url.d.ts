import { type Failure } from "./result.js";
type UrlCheck = {
    readonly ok: true;
    readonly url: string;
} | Failure;
type HopDecision = {
    readonly kind: "final";
} | {
    readonly kind: "redirect";
    readonly url: string;
} | {
    readonly kind: "fail";
    readonly reason: string;
};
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
export {};
//# sourceMappingURL=url.d.ts.map