<!-- change-id: 12-07T11-20-mutate-cli-test-tsc-red created: 2026-12-07T11:20:00.743+08:00 -->

# 12-07T11-20-mutate-cli-test-tsc-red

## 现状

`main`（76d6f90）上 `bunx tsc --noEmit` 红，3 条错误全在 `packages/mutate/test/cli.test.ts`：

- `:15` TS2305 `../src/kick.js` 没有导出成员 `WorktreePort`
- `:168` / `:201` TS2353 `worktree` 不在 `RoundOptions` 里

根因：`092dbac`（refactor(mutate): kick 不再建变异树，直接在主仓跑 stryker）删掉了
`WorktreePort`、`gitWorktrees` 与 `RoundOptions.worktree`，但 `cli.test.ts` 没跟着改。
`bun test` 全绿（Bun 不做类型检查），所以这个漂移只被 `tsc` 抓到。

## 范围

只改 `packages/mutate/test/cli.test.ts`，把对已删除 API 的引用清掉：

1. `:15` 的 import 去掉 `type WorktreePort`，只留 `kickMain, runRound`。
2. 删除 `:101` 起的 `silentWorktree` 常量（`WorktreePort` 的唯一使用者）。
3. 删除 `runRound` 两个用例里 `:168` / `:201` 的 `worktree: silentWorktree,` 两行。
4. 文件头 `:2` 注释里的「假 worktree」同步去掉（注释已不成立）。

不改 `src/kick.ts`，不改任何断言与用例语义——这是纯类型/死引用清理，行为必须完全不变。

## 要求

- `bunx tsc --noEmit` 退出 0。
- `bun test packages/mutate` 仍全绿，用例数与断言数不变（323 pass）。
- 不动 `dist/`（构建产物由 `bun run build` 管，本单不涉及源码变更）。

## 验证

- 改前：`bunx tsc --noEmit` 复现上述 3 条错误（失败即基线）。
- 改后：`bunx tsc --noEmit` 0 错误；`bun test packages/mutate` 323 pass / 0 fail。
- 合并前跑根 `bun run gates`（全档，含 `example:typecheck` / `example:install`）。
