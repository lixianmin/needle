# 12-28T16-16-remove-register-web-tools--1

## 第 1 轮

### 本轮做了什么

- 删除 `packages/ai/src/index.ts` 的 `registerWebTools` 及其不再使用的 import（`defineExtension`、`Registry`、`envDeps`、`WebToolDeps`、`webFetchTool`、`webSearchTool`）。
- 删除 `packages/ai/test/exports.test.ts` 中 `registerWebTools` 的 import、两处 `typeof` 断言与 `describe("registerWebTools")`，并移除随之不用的 `createRegistry`、`depsOf` import。
- 删除 `packages/ai/test/browser-entry.test.ts` 中 `root.registerWebTools` 的断言。
- 重建 `packages/ai/dist`。

### 关键判断与理由

- 只删被点名函数与其引用；`webSearchTool` / `webFetchTool` / `envDeps` / `agent-tools` barrel 保持不动。
- 历史 `docs/specs/*` 中的旧 `registerWebTools` 记录不改，验收 grep 针对源码、测试、构建产物与脚本目录。

### 没做成的事与原因

- 无。

### 门禁与测试结果

| 命令                                                                                   | 退出码 | 结果                                         |
| -------------------------------------------------------------------------------------- | ------ | -------------------------------------------- |
| `bun run build:ai`                                                                     | 0      | dist 重建成功                                |
| `bun run test packages/ai/test/exports.test.ts packages/ai/test/browser-entry.test.ts` | 0      | 6 pass / 0 fail（93 expect）                 |
| `bun run gates:fast`                                                                   | 0      | 1636 pass / 0 fail（4404 expect，110 files） |

交付 `HEAD` 短 sha：见 worktree 根的 `.delivered`。
