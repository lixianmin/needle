## 任务组 1

- [ ] 1.1 在 `packages/ai/` 建 `@needle/ai` 单包：`package.json`、`tsconfig.build.json`、入口 `index.ts`；把原 `agent-tools/src/*` 移到 `packages/ai/agent-tools/`，原 `providers/src/*` 移到 `packages/ai/providers/`；删旧两包的 package.json / tsconfig.build.json / src / dist；同包引用改相对路径并保持全部对外导出名。
- [ ] 1.2 合并两包测试到 `packages/ai/test/`（更新 import 路径）；重建 `packages/ai/dist`。
- [ ] 1.3 根接线：`package.json`（workspaces、`build:ai`、依赖）、`test/build-fresh.test.ts`、`tsconfig.json` include、`scripts/check-coverage.ts`（归到 `packages/ai` 统计）、`.githooks/pre-commit` 确认、`bun install` 刷 `bun.lock`、清理旧 workspace 链接、全仓旧包名引用改 `@needle/ai`。

## 交付前

- [ ] `bun run gates` 全绿；`bun run coverage` 输出含 `packages/ai` 且 ≥90%。
- [ ] `packages/ai/package.json` name=`@needle/ai`、exports 仅 `"."`；`agent-tools/` 与 `providers/` 直接放源码且无各自 package.json。
- [ ] 全仓无 `@needle/agent-tools` / `@needle/ai-providers` 残留；对外导出与行为不变；不改版本号、不改 sag 内核。
