## 任务组 1

- [ ] 1.1 建 `packages/ai/agent-tools` 包骨架（package.json、tsconfig.build.json）并接入根 workspaces/build/tsconfig/lock。
- [ ] 1.2 移植判定层 `src/lib/*`（fetch-url / fetch-html / fetch-page / fetch-search / fetch）与 `names.ts`、`deps.ts`。
- [ ] 1.3 实现 `web-fetch.ts` 与 `web-search.ts` 工具壳（pi-durable + pi-schema + logo）。
- [ ] 1.4 实现泛化的 `sag.ts`（最小 SagSearch 接口、SearchUnavailableError、pageOf、runSagSearch、createSagTool）。
- [ ] 1.5 `index.ts` 导出全部 API 与 `registerWebTools`。
- [ ] 1.6 更新 `scripts/workspaces.ts`（跳过没有 package.json 的目录）、`scripts/check-coverage.ts`、`test/build-fresh.test.ts`、`.githooks/pre-commit` 支持嵌套包。
- [ ] 1.7 移植测试并补 exports 测试，新包行覆盖 ≥90%。

## 交付前

- [ ] `bun run gates` 全绿。
- [ ] 新包出现在 coverage 逐包报告里且 ≥90%。
- [ ] 不改 teacher、不改版本号。
