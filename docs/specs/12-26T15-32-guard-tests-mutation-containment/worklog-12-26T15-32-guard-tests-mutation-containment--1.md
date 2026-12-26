# worklog 12-26T15-32-guard-tests-mutation-containment / 1

## 本轮做了什么

1. `packages/mutate/test/guard-stall.test.ts`：
   - 所有真看护子进程改为独立进程组启动（`spawn(..., { detached: true })`），
     不再用不支持 `detached` 的 `spawnSync`。
   - 每个看护的临时目录里生成 `bin/ps` 包装脚本并前置到 `PATH`：调真实 `ps` 后只保留
     `process.pid` 的后代行，并排除测试进程自身；看护被变异成对全表发信号时，能看到的
     pid / pgid 也只属于测试自己的进程树，不会碰到 pid 1、launchd、Paseo 或其它工作区。
   - 保留原断言语义：无进展超时仍断言退出码 76、「已杀掉整棵树（N 个进程）」日志与耗时上界；
     `detached:false` 自身组回归仍断言看护存活、子树被杀、同组哨兵存活。
   - 新增护栏用例：包装 `ps` 注入 pid 0 / 1、pgid 0 / 1 与一个普通伪 pid；`--preload` 拦截
     `process.kill`，断言普通伪 pid 走到 kill 路径，而 0 / 1 / -1 一次都没被发给 `process.kill`。
2. `packages/mutate/src/guard-main.ts`：抽出并导出 `isSignalablePid` / `isSignalablePgid`
   （`> 1` 才放行）；`send` 拒绝 `pid <= 1`，`sendGroup` 拒绝 `pgid <= 1`。补了
   `guard-stall.test.ts` 里的直接单测（`-1 / 0 / 1` 拒绝、`2` 放行），以及 `main([])` 参数不合规
   直接返回 1、不起子进程的单测（补 `mutate` 包行覆盖）。
3. `packages/mutate/dist/guard-main.js` / `.d.ts`：用 `bun run build:mutate` 重建同步。
4. 复核其它真看护测试隔离面：全仓测试里只有 `guard-stall.test.ts` 会启动真实 `guard.ts`
   （`lock-run.test.ts` 与 `mutate-host.test.ts` 用的是临时假 guard 或只校验 guardPlan，不执行真实看护）。

## 关键判断与理由

- 隔离不能只靠生产护栏：变异可能改掉 `sendGroup` / `send` 的判断本身，所以测试侧必须在
  `ps` 可见范围上就把无关 pid / pgid 剪掉，并用独立进程组兜住 `kill(-ownPgid)`。
- 包装脚本只放行 `process.pid` 的后代且去掉测试根进程自身，避免测试根进程的 pgid 与外部
  shell / 宿主共享时被 `kill(-pgid)` 连带。
- 未改 `stryker.mutate.conf.json`、未改版本号；未跑任何变异 / stryker 命令。

## 没做成的事与原因

- 本机并发 worktree 共享同一个 `node_modules` 符号链接，别的 worktree 的 `bun install`
  会在测试期间改写 `node_modules/@needle/*` 指向，导致 `test/examples-app.test.ts` 偶发
  跨副本 `RequestError` 不匹配（500 而不是 400）。该失败与本次改动无关；本次改动相关测试
  与 `gates:fast` 均独立通过。

## 门禁与测试结果

- `bun test packages/mutate/test/guard-stall.test.ts`：9 pass / 0 fail（含新增护栏用例）。
- `bunx tsc --noEmit`：退出 0。
- `bun run build:mutate`：退出 0（dist 同步）。
- `bun run gates:fast`：1313 pass / 0 fail（93 files；rebase 到最新 main 后重跑）。
- `bun run coverage`：1313 pass / 0 fail，全部包行覆盖 ≥ 90%（`packages/mutate` 90.22%，2344/2598）。

## 交付 HEAD

见 worktree 根 `.delivered`。
