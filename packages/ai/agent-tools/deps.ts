/**
 * 两个联网工具的注入点：key 读取与 `fetch`。
 *
 * 生产依赖默认只读环境变量 `DEEPSEEK_API_KEY`（空串 = 没配）与全局 `fetch`；
 * 需要别的来源（例如配置中心）时由调用方自己传 deps。
 */
import { deepseekKey } from "./lib/deepseek-search.js";
import type { FetchImpl } from "./lib/http.js";

export interface WebToolDeps {
  readonly keyOf: () => string;
  readonly fetchImpl: FetchImpl;
}

/** 默认依赖：key 从环境变量读，空串 = 没配。 */
export function envDeps(
  env: Readonly<Record<string, string | undefined>> = process.env,
): WebToolDeps {
  return {
    keyOf: () => deepseekKey(env),
    fetchImpl: (url, init) => fetch(url, init),
  };
}
