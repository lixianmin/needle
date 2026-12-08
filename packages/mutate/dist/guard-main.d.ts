/**
 * 看护的**进程编排**：spawn、外置 `timeout`、RSS 采样、无进展计时器、信号、退出码推导。
 *
 * **非判据**：判据全在 `packages/mutate/src/watchdog.ts`，本文件只 import 后调用。它之所以不在 lcov
 * 里出现，是因为没有进程内的用例 import 它（用例都起子进程跑，覆盖率不跨进程）——不是被排除了：
 * `stryker.mutate.conf.json` 的 mutate glob 覆盖 `packages/mutate/src` 下的全部 `.ts`，含本文件。
 * 入口在 `./guard.ts`：两个日志常量也在那儿（宿主用例从那里 import），故此处反向 import。
 */
export declare function main(argv: readonly string[]): Promise<number>;
