# 12-07T11-20-mutate-cli-test-tsc-red 任务清单

## 任务组 1

- [ ] 1.1 清理 `packages/mutate/test/cli.test.ts` 里对 `WorktreePort` / `RoundOptions.worktree` 的残留引用（import、`silentWorktree` 常量、两处 `worktree:` 字段、文件头注释），跑通 `bunx tsc --noEmit` 与 `bun test packages/mutate`

## 交付前

- [ ] `bunx tsc --noEmit` 退出 0
- [ ] `bun test packages/mutate` 323 pass / 0 fail
