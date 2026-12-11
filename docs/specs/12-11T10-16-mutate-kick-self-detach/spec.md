<!-- change-id: 12-11T10-16-mutate-kick-self-detach created: 2026-12-11T10:16:00.000+08:00 -->

# kick 自保：与起它的会话/作业脱钩，跑完 mutate 配置

## 现状（2026-12-11 实测）

- `merge` 落地后 detach 起 `bun run mutate:kick`，看护者随后跑五份配置。
- 两轮连续（2026-12-10 20:35:39 起、20:49:22 起）都是：四份配置靠 incremental 9 秒内出报告，`stryker.mutate.conf.json` 在变异阶段开始后 4–13 秒被 `SIGINT/SIGTERM` 打断（stryker 自己打印 `Saved a partial incremental report … after an unexpected interrupt`），整轮判「没跑成」。
- `logs/watchdog.log` 同期没有任何 RSS / stall 击杀记录：不是 guard 杀的。
- 对照：手动起的同一命令（pid 98155，2026-12-11 08:07 起）跑到 2 小时后仍在跑，没有被杀。
- 两轮被杀的时间点都紧接 merge 作业收尾（detach 起的进程仍留在 merge 作业的进程组 / 会话里）。

结论假设：kick 虽 detach，但没有脱离 merge 作业的进程组/会话；merge 收尾清理整组时把 `stryker.mutate` 一起 TERM 了。四份快配置跑完了，只有最慢的那份总被拦腰砍。

## 目标

`bun run mutate:kick` 的进程生命周期不再依赖起它的那个会话/作业：起它的那个进程被杀，看护者照常把五份配置跑完。

## 范围

### 1. 自我脱钩（唯一改动点）

- `scripts/mutate-kick.ts`：启动时若环境变量标记缺失，用 `spawn(process.execPath, [自身脚本, ...argv], { detached: true, stdio: "ignore" })` 重新起一个自己并立刻退出（父进程退出码 0）；带标记的那个实例才真正跑 `cli(makeHost(), ["kick"])`。
- 标记名与取值写进注释与 worklog（例如 `NEEDLE_MUTATE_KICK_CHILD=1`）。
- 不许改 `packages/mutate` 的判定逻辑，也不许改 foreman 侧。

### 2. 测试

- `scripts/` 下的脚本当前按 AGENTS §11.1 计入覆盖率（`bun run coverage`），新增分支必须有直接打到的测试。
- 可测的部分抽成纯函数（例如「该不该重新起自己」的判定：env 有标记 → false；无标记 → true），测试放 `scripts/` 或既有测试旁边；真正 `spawn` 的那一行用注释写明无法在单测里跑的理由。
- 至少一条用例证明：标记存在时不再二次 spawn（用一个假 spawn 注入）。

### 3. 验证

- 手动跑 `bun run mutate:kick`，前台下与后台下各一次，确认：
  - 起它的 shell 退出后看护者仍活着（`ps` 可见 pid，锁仍持有）；
  - 五份配置里 `stryker.mutate.conf.json` 跑出报告（或至少不再 4 秒被打断）。
- 把两次的 `kick.log` 时间线与 pid 写进 worklog。

## 不在范围

- 不改 `stryker.mutate.conf.json` 的范围与 `thresholds`（分数基线另案）。
- 不改 guard 的 RSS / stall 判据。
- 不改 foreman 的 merge 触发方式（它 detach 起我们，我们自保）。
- 不动版本号（merge 写）。

## 验收

1. 起 kick 的父 shell 退出后，看护者仍存活并跑完配置（worklog 带 `ps` 与 `kick.log` 证据）。
2. 无标记启动 → 重新起自己后父进程立即退出 0；有标记 → 直接跑，不二次 spawn（单测钉住）。
3. `bun run gates` 绿。
