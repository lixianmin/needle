<!-- change-id: 12-28T16-16-remove-register-web-tools created: 2026-12-28T16:16:00+08:00 -->

# 12-28T16-16-remove-register-web-tools

## 需求
删掉 `packages/ai/src/index.ts` 导出的 `registerWebTools(registry, deps)`。

## 理由（人类 2026-12-28 判断）
- 工具定义出来之后外面怎么用是未知的：调用方可能自己挂 extension、加 beforeTool / afterTool hook 或 wrap。
- `registerWebTools` 把 extension 名（`web-tools`）与两条工具的注册顺序写死在一个函数里，反而限制调用方。
- 两个工具本身（`webSearchTool` / `webFetchTool`）已经导出，调用方自己 `defineExtension` + `registry.install` 即可。

## 现状
- `packages/ai/src/index.ts` 里定义并导出 `registerWebTools`，是仓内唯一调用 `defineExtension` 的地方；仓内没有任何生产调用方，只有导出测试引用。
- 引用点：`packages/ai/test/exports.test.ts`（import、两处 typeof 断言、`describe("registerWebTools")`）、`packages/ai/test/browser-entry.test.ts`。

## 范围
- `packages/ai/src/index.ts`：删 `registerWebTools`，顺手删掉因此不再使用的 import（`defineExtension`、`Registry` 若只此处使用）。
- 删掉上面两个测试文件里对它的引用；剩余导出断言保留。
- 重建 `packages/ai/dist`。

## 验收
1. 仓内 grep 不到 `registerWebTools` 与 `web-tools`（extension 名）。
2. `bun run build:ai`、`bun run gates`、`bun run lint` 通过。

## 不做
- 不动 `webSearchTool` / `webFetchTool` 与 `agent-tools` barrel。
