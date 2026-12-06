/**
 * 看护的**进程编排**：spawn、外置 `timeout`、采样定时器、信号、退出码推导。
 *
 * **非判据**：判据一律在 `orch/core/watchdog.ts`，本文件只 import 后调用——所以 `mutate` 排除了它
 * （`!orch/host/guard-main.ts`，行覆盖统计不到这里）；约束见 spec `11-27T15-05-guard-glue-split`。
 * 入口在 `./guard.ts`：两个日志常量也在那儿（宿主用例从那里 import），故此处反向 import。
 */
export declare function main(argv: readonly string[]): Promise<number>;
