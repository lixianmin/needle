# worklog：12-26T21-13-ai-src-layout / 1

## 第 1 轮

### 本轮做了什么

按 spec 与 tasks 1.1–1.3 完成：

1. `git mv` 把 `packages/ai/index.ts` → `packages/ai/src/index.ts`、`agent-tools/` → `src/agent-tools/`、
   `providers/` → `src/providers/`；`packages/ai/tsconfig.build.json` 改 `rootDir: "src"`、`include: ["src"]`；
   清旧 `packages/ai/dist` 后重建，产物路径保持 `dist/index.js`、`dist/agent-tools/...`、`dist/providers/...`。
2. `packages/ai/test/*.ts`（含 `test-doubles.ts`）的相对 import 改到 `../src/...`；根 `tsconfig.json`
   删掉 `packages/ai/index.ts`、`packages/ai/agent-tools`、`packages/ai/providers`、`packages/ai/test` 专用条目，
   由已有的 `packages/*/src` 与 `packages/*/test` 覆盖。
3. `scripts/check-coverage.ts` 删掉 `packages/ai` 特例：`packageNames` 只看 `src` 目录，
   覆盖统计只按 `packages/<包>/src/` 识别；`test/build-fresh.test.ts` 删掉无 `src` 包回退分支，
   只保留 `src/` 源码列表与 mtime 检查。
4. 包内 import 核对无需改动：`src/index.ts` 仍指向 `./agent-tools/index.js`，`src/agent-tools/sag/*`
   指向 `../../providers/index.js`；未改版本号、导出、行为与 `sag` 内核。

### 关键判断与理由

1. **先 rebase 到当时的 `main` 再动手。** 任务 worktree 起点停在旧提交 `63362f4`，`main` 已前进到
   `bb3267e`（含本单 spec/tasks 与单包化后的布局）；先 `git fetch . main && git rebase main`，
   避免基于旧布局做出与 `main` 冲突的改动。
2. **`dist/*.d.ts.map` 的 `sources` 随 `rootDir` 变更是预期 diff。** `rootDir` 从 `.` 变成 `src` 后，
   source map 里的相对路径由 `index.ts` 变为 `../src/index.ts`，产物 JS/d.ts 的入口与导出不变。
3. **`check-coverage.ts` 保持最小规则。** 删除包根 `index.ts` 探测与 `packageOf` 的 `ai` 分支后，
   `packages/ai/src/...` 直接命中通用正则，不再需要任何包级特例。

### 没做成的事与原因

- 没跑任何变异命令（`mutate*` / `stryker` 不在 worker 工具面，交由 `merge` 的 kick 轮验证）。
- 没改 `tasks.md`、版本号、`package.json` 的 `exports` / `name` / `workspaces` / `build:ai`，
  也未改其它包逻辑与 `sag` 内核。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test test/build-fresh.test.ts` → 279 pass / 0 fail（18 files），退出码 0。
- `bun run gates:fast` → 1515 pass / 0 fail（106 files），退出码 0。
- `bun run gates`（install / example:install / build / tsc / test / coverage / example:typecheck / smoke）
  → 1515 pass / 0 fail，退出码 0；覆盖率 `packages/ai` 98.96%（2676/2704），`got` 94.95%、`honox` 99.41%、
  `logo` 95.72%、`mutate` 90.22%、`shell` 91.03%，全部 ≥ 90%；`node smoke ok`。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1515 pass / 0 fail（106 files），退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。
