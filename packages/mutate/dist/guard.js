#!/usr/bin/env bun
/**
 * 看护的 CLI 入口：总时长不限、内存锁死、卡住就放弃。
 *
 * 用法与判据全在 `watchdog.ts` 与 `guard-main.ts`：这里只做参数解析与进程退出。
 * 为什么要有外部看护：一轮 `bun test` 曾经涨到 36 GB，挤爆整机内存与 swap；
 * 变异要跑很久（几十分钟到几小时），所以**不设总时长上限**（`--timeout 0`），
 * 按整棵树 RSS 与「超过 `--stall-ms` 没有任何新输出」两条判据杀。
 */
import { main } from "./guard-main.js";
export { WATCHDOG_LOG_DIR, WATCHDOG_LOG_FILE } from "./guard-const.js";
// eslint-disable-next-line no-restricted-syntax -- CLI 入口判据，本文件只跑在 bun 下
if (import.meta.main) {
    // 用 `exitCode` 而不是 `process.exit()`：看护自己的 stdout 往往也是管道（`runStryker` 用 `spawnSync`
    // 收着），立刻退出会丢掉还没排空的写入，`logs/mutate-*.log` 的尾部因此被截断。
    process.exitCode = await main(process.argv.slice(2));
}
