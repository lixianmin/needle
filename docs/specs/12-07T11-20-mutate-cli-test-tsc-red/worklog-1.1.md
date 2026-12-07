# worklog 1.1 — 清理 `packages/mutate/test/cli.test.ts` 对已删 API 的残留引用

## 第 1 轮（2026-12-07）

做了什么：`packages/mutate/test/cli.test.ts` 里删掉 `type WorktreePort` import、`silentWorktree` 常量、
`runRound` 两个用例的 `worktree:` 字段、文件头注释里的「假 worktree」；顺手按 §14 把版本 0.3.98 → 0.3.99。

关键判断与理由：

- 只清死引用，不动断言与用例语义：`runRound` 的入参对象删掉一个已不存在于 `RoundOptions` 的键，
  其余字段与断言逐字未改，行为不变。
- 改前基线复现：`bunx tsc --noEmit` 报 146 行，其中本单相关的是 `cli.test.ts` 的 TS2305 ×1、TS2353 ×2；
  其余 143 行全是 `packages/honox/**` 的 `Cannot find module 'hono'`（新 worktree 未装依赖导致），
  `bun install` 之后消失，与本单无关。
- 保留了 `:112` / `:208` 两处「非主 worktree」的描述——它们说的是 `kickMain` 的 `isMainWorktree` 判定，
  仍然成立，不是被删 API 的残留。
- 版本 bump 按 §14 在分支内做：根 `package.json` + `bun run version:sync`（5 个 workspace 包）+ `bun install`
  更新 `bun.lock`，一个 change 只 +1 一次。

门禁与测试结果：

| 命令                           | 退出码 | 结果                                      |
| ------------------------------ | ------ | ----------------------------------------- |
| `bunx tsc --noEmit`（改前）    | 1      | 本单 3 条：TS2305 ×1、TS2353 ×2           |
| `bunx tsc --noEmit`（改后）    | 0      | 无输出                                    |
| `bun run test packages/mutate` | 0      | 323 pass / 0 fail，628 expect，17 files   |
| `bun run gates:fast`           | 0      | 1052 pass / 0 fail，2358 expect，84 files |

交付 `HEAD` 短 sha：`.delivered` 里记录的值。本轮唯一提交在 worklog 定稿前是 `1042519`，这份 worklog 随同一次
`git commit --amend` 进去后 sha 位移一次（内容差异只有本节这几行），以 `.delivered` 为准。
