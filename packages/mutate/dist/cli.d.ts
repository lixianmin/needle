import type { Host } from "./host.js";
import { type KickDeps } from "./kick.js";
/** 参数里取出 `--host` 的值；没有返回 `undefined`。 */
declare function hostPathOf(argv: readonly string[]): string | undefined;
/** 动态加载宿主模块：`default` 可以是 `Host` 或返回 `Host` 的函数。 */
declare function loadHost(path: string): Promise<Host>;
/**
 * 跑一条子命令。
 *
 * `argv[0]` 是子命令（`mutate` / `kick`），其余按各自的解析器走（`mutate` 认 `--only` / `--diff`）。
 * `deps` 原样透传 `kickMain`：**这里不装配生产开单口子**（`ticketPorts`）——用例正是从 `cli` 进
 * `kick`，注入点放在这一层等于给变异体留了一条真发通知、真写 spec 的路。生产口子只在 `bin.ts` 装。
 */
export declare function cli(host: Host, argv: readonly string[], deps?: KickDeps): Promise<number>;
export { hostPathOf, loadHost };
