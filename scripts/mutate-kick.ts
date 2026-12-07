/**
 * `mutate:kick` 的入口：合并落地后由 foreman 的合并作业 detach 起一轮变异看护。
 *
 * **文件名与路径不能改**：foreman 的 `assertMutationKickRunnable` 同步检查的就是
 * `scripts/mutate-kick.ts` 在不在。判定与流程全在 `@needle/mutate` 里，这里只装宿主、转一次调用。
 */
import { cli } from "@needle/mutate";

import { makeHost } from "./mutate-host.js";

process.exit(await cli(makeHost(), ["kick"]));
