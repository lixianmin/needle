<!-- change-id: 12-17T08-39-mutate-guard-self-group-shell-threshold created: 2026-12-17T08:39:00.000+08:00 -->

# 看护杀树不得杀自身进程组；shell 变异门槛按收窄后实测重定

## 现状（已核）

- `packages/mutate/src/guard-main.ts` 的 `killTree`：`scan(child.pid)` 把命中目标所在 `pgid` 收集进 `groups`，
  再对 `new Set([termRoot, ...groups])` 调 `sendGroup(pgid, SIGTERM/SIGKILL)`，对目标 pid 也逐个发信号。
  当子进程没有脱离看护的进程组（`detached` 失效、或被变异掉）时，`groups` 里就是看护自己的 pgid：
  `sendGroup` 把看护自身、同组的上层进程一起杀掉。
- 实证（2026-12-16 排查）：mutate 配置自测 `packages/mutate` 时，每次进入变异阶段约 6 秒后 Stryker 收到
  SIGTERM、打 `unexpected interrupt`、退出 143。抓运行中 `__STRYKER_ACTIVE_MUTANT__` 为 451/463/464/465，
  全是 `guard-main.ts` 里 `spawn(..., { stdio, detached: true })` 的选项变异体；测试里起的看护子进程
  `detached` 丢失 → stall 测试触发 `killTree` → `sendGroup` 打到共享进程组 → Stryker 主进程被连带杀掉。
- `stryker.shell.conf.json`：`break/low 63.4 / high 64` 来自 12-07 收窄前首轮 63.75。12-10 收窄范围
  （排 `ui/**` 与 `web/responsex.ts`）后实测分数 33.64%（393 killed / 787 survived / 6 timeout）；
  `docs/specs/12-10T10-30-mutate-baseline-round/tasks.md` 的 2.2「按实测重定 thresholds」没做，门槛仍是 63.4。

## 范围

1. **看护杀树排除自身**（`packages/mutate/src/guard-main.ts`）：
   - 收集到自身进程组（看护自己 pid 所在 pgid）时不得对它 `sendGroup`；逐 pid 发送时排除看护自身 pid。
   - 正常路径（子进程已 `detached`）行为不变：RSS / 无进展 / 外部超时三条判据、退出码与日志文本不变。
2. **补回归测试**：覆盖「子进程与看护同组」时触发杀树，验证看护本身存活、子树被杀、不会打到自己所在组。
3. **shell 门槛按实测重定**（`stryker.shell.conf.json`）：
   - `thresholds` 改为实测 33.64 略下方（建议 `break 33.3 / low 33.3 / high 34`）；
   - `thresholds_comment` 写明「12-10 收窄 mutate 范围（排 ui/** 与 responsex.ts）后实测 33.64%，按 spec
     12-10T10-30 允许下调一次」，不是放水；
   - 不改 `mutate` 范围，不动其它配置。

## 不做

- 不改 `stryker.mutate.conf.json` 的 `break 0` 占位（修复后由编排面跑一轮实测再定）。
- 不补 787 个 shell 存活突变体的断言（另开单）。
- worker 不跑任何 stryker / 变异命令。

## 验收

- `bun run gates` 全绿；新增用例在旧实现上会失败（复现误杀自身组），修复后通过。
- `stryker.shell.conf.json` 可解析且 thresholds 与注释符合上面口径。
- 不改版本号。
