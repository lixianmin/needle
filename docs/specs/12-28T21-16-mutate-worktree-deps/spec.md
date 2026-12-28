<!-- change-id: 12-28T21-16-mutate-worktree-deps created: 2026-12-28T21:16:00+08:00 -->

# 12-28T21-16-mutate-worktree-deps

## 现状
变异看护已改在独立 detached worktree 里跑（`12-28T12-31-mutate-detached-worktree`），但这棵树只检出源码，
没有 `node_modules`。`scripts/mutate-host.ts` 的 `prepareTree` 只调 `prepareExampleDeps`（装
`examples/honox-app` 的依赖），不装工作区根的依赖。

12-28 13:05 的 kick 因此没跑成：`stryker.conf.json`（honox）干跑就报
`Cannot find package 'hono' from .git/needle-mutation/<sha>/packages/honox/test/trace.test.ts`。
同一轮 `stryker.got.conf.json` 还因 RSS 8230 MB 触发 8192 MB 护栏被杀（另一件事，见「不做」）。

## 需求
变异 worktree 在跑 stryker 前装好自己的依赖（与主仓 `bun run gates` 的 `bun install` 同口径），
不碰主仓的 `node_modules`（不能软链到主仓——那会让 worktree 的 `bun install` 改写主仓
`node_modules/@needle/*` 链接，12-28 16:31 的合并失败即此）。

## 范围
- `scripts/mutate-host.ts`：`prepareTree`（现在指向 `prepareExampleDeps`）扩展为两段：
  1) worktree 根没有 `node_modules` 时在该树跑 `bun install --frozen-lockfile`（失败抛，带 stderr 片段）；
  2) 再跑现有 `prepareExampleDeps`（示例 app 依赖）。
  命名与导出按现文件风格；主仓已有 `node_modules` 的正常路径不受影响。
- `test/mutate-host.test.ts` 补用例：worktree 无 `node_modules` 时在传入路径上跑 `bun install --frozen-lockfile`；
  已有（或 stub 掉）时不重复跑；装失败抛原因。
- 相关 worklog 记录；不涉及 `packages/mutate` 包本体。

## 不做
- 不改 `stryker*.conf.json`（含 got 的 concurrency / 护栏阈值；RSS 8230 MB 偶发另案）。
- 不改主仓的 `bun install` 流程，不给 worktree 做软链。

## 验收
1. 单测覆盖上面三条；`bun run gates`、`bun run lint` 通过。
2. 修完后手动跑一次 `bun run mutate:kick`（编排者或人类执行）能过 honox 配置的干跑（不再报 Cannot find package 'hono'）。
