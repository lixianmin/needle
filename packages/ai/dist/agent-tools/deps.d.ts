import type { FetchImpl } from "./lib/http.js";
export interface WebToolDeps {
    readonly keyOf: () => string;
    readonly fetchImpl: FetchImpl;
}
/** 默认依赖：key 从环境变量读，空串 = 没配。 */
export declare function envDeps(env?: Readonly<Record<string, string | undefined>>): WebToolDeps;
//# sourceMappingURL=deps.d.ts.map