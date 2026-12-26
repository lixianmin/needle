## 任务组 1

- [ ] 1.1 `git mv`：`packages/ai/index.ts` → `src/index.ts`、`agent-tools/` → `src/agent-tools/`、`providers/` → `src/providers/`；更新 `tsconfig.build.json`（rootDir src、include src），清旧 dist 重建。
- [ ] 1.2 更新 `packages/ai/test/*.ts` 的 import 到 `../src/...`；根 `tsconfig.json` 删 `packages/ai` 专门条目。
- [ ] 1.3 简化 `scripts/check-coverage.ts`（删 `packages/ai` 特例）与 `test/build-fresh.test.ts`（删无 `src` 包的回退分支）；跑 `bun run gates` 全绿、coverage 含 `packages/ai` ≥90%。

## 交付前

- [ ] 包根不再有 `index.ts` / `agent-tools/` / `providers/`；`src/` 含三者。
- [ ] `@needle/ai` 导出与行为不变、`dist` 与源码一致；`bun run gates` 全绿。
- [ ] 不改版本号；不改其它包逻辑；不改 `sag` 内核。
