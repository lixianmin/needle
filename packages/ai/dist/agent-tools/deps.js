import { deepseekKey } from "./web-search.js";
/** 默认依赖：key 从环境变量读，空串 = 没配。 */
export function envDeps(env = process.env) {
    return {
        keyOf: () => deepseekKey(env),
        fetchImpl: (url, init) => fetch(url, init),
    };
}
