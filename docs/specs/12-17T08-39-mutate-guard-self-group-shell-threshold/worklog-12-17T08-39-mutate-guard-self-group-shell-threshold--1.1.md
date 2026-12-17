# worklog 12-17T08-39-mutate-guard-self-group-shell-threshold / 1.1

## 本轮做了什么

1. `packages/mutate/src/guard-main.ts`：`main` 开头从 `psRows()` 取看护自身 pgid；`killTree` 的
   `send` 跳过 `process.pid`、`sendGroup` 跳过 `ownPgid`，`scan` 与 `sample` 收集 `groups` 时也排除
   `ownPgid`（否则 `killTargets` 会按组把同组上层进程展开成目标）。正常 `detached` 路径下
   `ownPgid` 不会进入 `groups`，三条判据、退出码与日志文本不变。
2. `packages/mutate/test/guard-stall.test.ts`：新增回归用例。用 `--preload` 临时脚本把 `spawn` 的
   `detached` 强制改成 `false`，看护以 `detached: true` 起在独立进程组里；另在看护同组起一个 8 秒哨兵。
   触发无进展杀树后断言：看护退出码 76、信号为 null、日志为「已杀掉整棵树（1 个进程）」、子树 pid
   已死、同组哨兵仍存活。已验证旧实现下该用例失败（`result.code` 收到 `null`，看护被自身组信号杀掉）。
3. `stryker.shell.conf.json`：thresholds 改为 `high 34 / low 33.3 / break 33.3`，`thresholds_comment`
   写明 12-10 收窄范围（排 `ui/**` 与 `responsex.ts`）后实测 33.64%（393 killed / 787 survived /
   6 timeout），按 spec `12-10T10-30` 允许下调一次，不是放水。
4. `packages/mutate/dist/guard-main.js`：用 `bun run build:mutate` 重建（跟踪产物，随源码同步）。

## 关键判断与理由

- 仅跳过 `sendGroup(ownPgid)` 与 `send(process.pid)` 不够：`groups` 若收进自身 pgid，
  `killTargets` 会把同组的上层进程（如测试 runner / Stryker）展开进逐 pid 目标。因此在收集
  `groups` 时就排除 `ownPgid`，从源头避免误杀自身所在组。
- 回归用例用 `--preload` 覆盖 `node:child_process.spawn` 强制 `detached:false`，比复制源码更直接地
  复现「detached 失效/被变异掉」；看护本身以独立进程组启动，旧实现失败时不会打掉跑测试的父进程。
- 未改 `stryker.mutate.conf.json`、未改版本号、未跑任何变异/stryker 命令。

## 没做成的事与原因

无。

## 门禁与测试结果

- `bun run test packages/mutate/test/guard-stall.test.ts`：6 pass / 0 fail。
- 旧实现反证：还原 `guard-main.ts` 后单跑新用例失败（退出码 null，预期 76），随后恢复修复并重建 dist。
- `bun run gates:fast`：1199 pass / 0 fail（88 files）。

## 交付 HEAD

见 worktree 根 `.delivered`（写本节时尚未提交）。
