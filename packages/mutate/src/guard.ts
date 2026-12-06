#!/usr/bin/env bun
/**
 * 看护的 CLI 入口：时间不限、内存锁死。
 *
 * 用法与判据全在 `watchdog.ts` 与 `guard-main.ts`：这里只做参数解析与进程退出。
 * 为什么要有外部看护：一轮 `bun test` 曾经涨到 36 GB，挤爆整机内存与 swap；
 * 变异要跑很久（几十分钟到几小时），所以**不设时间上限**（`--timeout 0`），只按整棵树 RSS 杀。
 */
import { main } from "./guard-main.js";

export { WATCHDOG_LOG_DIR, WATCHDOG_LOG_FILE } from "./guard-const.js";

// eslint-disable-next-line no-restricted-syntax -- CLI 入口判据，本文件只跑在 bun 下
if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
