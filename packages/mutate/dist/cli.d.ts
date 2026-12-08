import type { Host } from "./host.js";
import { type KickDeps } from "./kick.js";
/** 参数里取出 `--host` 的值；没有返回 `undefined`。 */
declare function hostPathOf(argv: readonly string[]): string | undefined;
/** 动态加载宿主模块：`default` 可以是 `Host` 或返回 `Host` 的函数。 */
declare function loadHost(path: string): Promise<Host>;
/**
 * 生产装配：`kick` 的依赖（开单口子 `ticketPorts`）。
 *
 * 单独提成函数，是为了让用例能直接钉住「生产口子真的装上了」：装配挂在 `cli` 的缺省值上，就等于给
 * 变异体留了一条真发通知、真写 spec 的路。**只给进程入口 `bin.ts` 用**。
 */
export declare function kickDepsOf(host: Host): KickDeps;
/**
 * 进程入口：`bin.ts` 只读 argv、装宿主，然后调它。
 *
 * 生产开单口子在这里装，且调用方覆盖不了（`deps` 只给用例换锁与心跳）：`cli` 的缺省 `deps` 是空对象，
 * 用例从 `cli` 跑 `kick` 走的是 log-only。这一行装配自己也有用例钉着——删掉它，生产会静默退化成
 * 「不开单、不通知」，而其余用例照样绿。
 */
export declare function main(host: Host, argv: readonly string[], deps?: KickDeps): Promise<number>;
/**
 * 跑一条子命令。
 *
 * `argv[0]` 是子命令（`mutate` / `kick`），其余按各自的解析器走（`mutate` 认 `--only` / `--diff`）。
 * `deps` 原样透传 `kickMain`：**这里不装配生产开单口子**（用 `kickDepsOf`，只由 `main` 调用）——
 * 用例正是从 `cli` 进 `kick`，注入点放在这一层等于给变异体留了一条真发通知、真写 spec 的路。
 */
export declare function cli(host: Host, argv: readonly string[], deps?: KickDeps): Promise<number>;
export { hostPathOf, loadHost };
