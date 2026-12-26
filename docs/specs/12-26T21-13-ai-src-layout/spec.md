<!-- change-id: 12-26T21-13-ai-src-layout created: 2026-12-26T21:13:00.000+08:00 -->

# `@needle/ai` 加回 `src/` 层：`agent-tools/` 与 `providers/` 收到 `src/` 下

## 出处

人类 2026-12-26 指示：在 `packages/ai/` 下先建 `src/` 目录，再把 `providers/` 与 `agent-tools/` 移进去。

## 现状（已核）

- `packages/ai/` 当前：`index.ts`、`agent-tools/`、`providers/`、`test/`、`dist/`、`package.json`、`tsconfig.build.json`（无 `src/` 层）。
- `packages/ai/tsconfig.build.json`：`rootDir: "."`，`include: ["index.ts", "agent-tools", "providers"]`；输出到 `dist/`（`dist/index.js`、`dist/agent-tools/...`、`dist/providers/...`）。
- 根 `tsconfig.json` include 里为 `packages/ai` 单独列了 `packages/ai/index.ts`、`packages/ai/agent-tools`、`packages/ai/providers`、`packages/ai/test`。
- `scripts/check-coverage.ts` 为 `packages/ai` 写了特例：识别 `packages/ai/index.ts` 与 `packages/ai/(agent-tools|providers)/`；包发现逻辑也接受包根 `index.ts`。
- `test/build-fresh.test.ts` 的 `sourceFiles` / `sourceMtime` 为「无 src 层的包」写了回退到包根的分支。
- `packages/ai/test/*.ts` 用 `../agent-tools/...`、`../providers/...`、`../index.js` 相对路径 import。

## 范围

1. 目录移动（`git mv`，保留历史）：
   - `packages/ai/index.ts` → `packages/ai/src/index.ts`
   - `packages/ai/agent-tools/` → `packages/ai/src/agent-tools/`
   - `packages/ai/providers/` → `packages/ai/src/providers/`
   - `packages/ai/test/` 保持在包根（`packages/ai/test/`）。
2. 代码与配置适配：
   - `packages/ai/tsconfig.build.json`：`rootDir: "src"`，`include: ["src"]`；清旧 `dist/` 重建，产物路径保持 `dist/index.js`、`dist/index.d.ts`、`dist/agent-tools/...`、`dist/providers/...`（包 `exports` 不变）。
   - 包内相对 import 同步（`src/index.ts` 仍 `export * from "./agent-tools/index.js"`；`agent-tools/sag/index.ts` 仍指向 `../../providers/index.js`，因两个目录一起移动路径不变，核对即可）。
   - `packages/ai/test/*.ts` 的 import 改到 `../src/agent-tools/...`、`../src/providers/...`、`../src/index.js`。
   - 根 `tsconfig.json`：去掉 `packages/ai` 的专门条目（`packages/*/src`、`packages/*/test` 已覆盖 `packages/ai/src` 与 `packages/ai/test`）。
   - `scripts/check-coverage.ts`：删掉 `packages/ai` 特例（常规 `packages/<包>/src/` 规则即可覆盖 `packages/ai/src/...`；包发现只按 `src` 目录即可）。
   - `test/build-fresh.test.ts`：既然所有包都有 `src/`，简化掉「无 src 层」的回退分支与注释（保留 mtime/映射两层检查）。
   - `.githooks/pre-commit` / 根 `package.json` 的 `build:ai` / `workspaces` 无需改动；核对即可。
3. 测试与门禁：重建 `packages/ai/dist`；现有测试全绿；`bun run gates` 全绿；`bun run coverage` 仍输出 `packages/ai` 且 ≥90%。

## 验收

- `packages/ai/` 下只有 `src/`（内含 `index.ts`、`agent-tools/`、`providers/`）、`test/`、`dist/`、`package.json`、`tsconfig.build.json` 等；包根不再有 `index.ts`、`agent-tools/`、`providers/`。
- `bun run gates` 全绿；`@needle/ai` 对外导出与行为不变；覆盖率报告含 `packages/ai`。
- 不改版本号；不改工具行为与 `sag` 内核。

## 不做

- 不改任何导出名、行为、工具 schema、`sag/` 内核。
- 不改 `packages/ai` 之外包的代码逻辑（仅允许前述测试/脚本/根配置适配）。
- 不改 `package.json` 版本号、不改 `package.json` 的 `exports`/`name`。
