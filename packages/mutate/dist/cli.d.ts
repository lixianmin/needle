import type { Host } from "./host.js";
/** 参数里取出 `--host` 的值；没有返回 `undefined`。 */
declare function hostPathOf(argv: readonly string[]): string | undefined;
/** 动态加载宿主模块：`default` 可以是 `Host` 或返回 `Host` 的函数。 */
declare function loadHost(path: string): Promise<Host>;
/**
 * 跑一条子命令。
 *
 * `argv[0]` 是子命令（`mutate` / `kick`），其余按各自的解析器走（`mutate` 认 `--only` / `--diff`）。
 */
export declare function cli(host: Host, argv: readonly string[]): Promise<number>;
export { hostPathOf, loadHost };
