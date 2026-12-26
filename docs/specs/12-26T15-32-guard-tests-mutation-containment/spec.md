<!-- change-id: 12-26T15-32-guard-tests-mutation-containment created: 2026-12-26T15:32:00.000+08:00 -->

# 变异测试不得杀死本机其它进程（guard 测试隔离）

## 现状（已核）

- 2026-12-26 13:28:57 / 14:35:51 / 15:05:11 三个时刻，本机用户态进程被**成批发 SIGTERM**：
  `video.player` 日志显示 13:29:02 / 14:35:56 / 15:05:17 重启（launchd KeepAlive 拉起），
  Paseo Supervisor / Daemon（13:28:56、14:35:51、15:05:11）收到 `supervisor_received_SIGTERM` 后退出重启，
  仓库 `logs/watchdog.log` 同毫秒记录 `[guard] stryker 看护被中止（SIGTERM）`。
  三次都发生在 `stryker.mutate.conf.json` 变异运行期间（`packages/mutate/src` 自身在被变异）。
- 机制：`packages/mutate/test/guard-stall.test.ts` 会起真实看护子进程（`guard.ts`，模块来自
  `packages/mutate/src`，`runGuardArgv` 未隔离进程组）；变异把 `watchdog.ts` 的
  `killTargets`（`if (groups.has(row.pgid))`）或 `guard-main.ts` 的 `send`/`sendGroup` 改写后，
  测试里的看护会对真实 `ps` 全表发信号（含 `kill(-1)` / 向所有 pid 逐发 SIGTERM），
  于是把 Paseo daemon、launchd 服务、真实看护等一起杀掉。
- 第三次（15:05）之后机器在 15:19:26 重启。变异运行此前都被连带打断，`stryker.mutate.conf.json` 仍未出分。

## 范围

1. **测试隔离（必须）**：`packages/mutate/test/guard-stall.test.ts` 里所有真看护子进程只在受控范围内杀进程：
   - 看护进程以独立进程组（`detached: true`）启动，即使变异改写 `sendGroup`/ownPgid 判断也只能杀到测试自己的组；
   - 看护读到的 `ps` 只含测试自己那棵树的进程（用临时目录里的 `ps` 包装脚本 / PATH 前置过滤真实 `ps` 输出，
     或等价机制），不含机器上任何无关 pid / pgid（尤其 pid 1、launchd 服务、Paseo、其它 story 的进程）；
   - 保留现有断言语义：无进展超时杀树（退出码 76 + 日志）、`detached:false` 自组回归用例在旧实现下必须失败。
   - 其它会执行真实 `packages/mutate/src` 看护代码的测试同样适用。
2. **生产侧护栏（最小加固）**：`packages/mutate/src/guard-main.ts` 的 `sendGroup` 拒绝对 `pgid <= 1` 发信号
   （`kill(-1, …)` 是广播、`kill(0, …)` 会打到自己组），`send` 拒绝 `pid <= 1`。附带单测/用例。
3. **变异继续**：修复合并后重跑 `bun run mutate:kick`，确认 `stryker.mutate.conf.json` 完整出分、不再杀本机进程。

## 不做

- 不改 `stryker.mutate.conf.json` 的阈值/范围/并发。
- 不改 teacher 或其它仓库。
- 不改版本号（merge 写）。

## 验收

- `bun run gates` 全绿。
- 在隔离下跑 `bun test packages/mutate/test/guard-stall.test.ts` 与 `--config stryker.mutate.conf.json` 单文件变异
  不会向机器上的无关进程发信号（可用保护桩/日志核对）。
- 旧实现（不带 ownPgid 排除）下回归用例仍红；新实现下绿。
