/**
 * 看护的**进程编排**：spawn、外置 `timeout`、RSS 采样、无进展计时器、信号、退出码推导。
 *
 * **非判据**：判据全在 `packages/mutate/src/watchdog.ts`，本文件只 import 后调用。它之所以不在 lcov
 * 里出现，是因为没有进程内的用例 import 它（用例都起子进程跑，覆盖率不跨进程）——不是被排除了：
 * `stryker.mutate.conf.json` 的 mutate glob 覆盖 `packages/mutate/src` 下的全部 `.ts`，含本文件。
 * 入口在 `./guard.ts`：两个日志常量也在那儿（宿主用例从那里 import），故此处反向 import。
 */
/**
 * 能不能对 pid 发信号：`pid <= 1` 一律拒绝。
 *
 * `pid = 1` 是 init，`pid = 0` 会被 `process.kill` 解释为「当前进程组广播」，都不能当普通目标。
 */
export declare function isSignalablePid(pid: number): boolean;
/**
 * 能不能对进程组发信号：`pgid <= 1` 一律拒绝。
 *
 * `sendGroup` 调的是 `process.kill(-pgid, …)`：`pgid = 1` 会变成 `kill(-1)` 全机广播，
 * `pgid = 0` 会变成 `kill(0)` 打到自己所在组。
 */
export declare function isSignalablePgid(pgid: number): boolean;
export declare function main(argv: readonly string[]): Promise<number>;
