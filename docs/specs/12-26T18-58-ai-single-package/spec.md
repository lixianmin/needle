<!-- change-id: 12-26T18-58-ai-single-package created: 2026-12-26T18:58:00.000+08:00 -->

# 合并 @needle/agent-tools 与 @needle/ai-providers 为单包 @needle/ai

## 出处

人类 2026-12-26 指示：`packages/ai` 本身就是一个 package（`ai`），`providers` 与 `agent-tools` 只是它的两个子目录。
已确认口径：
- 包名 `@needle/ai`，不再保留 `@needle/agent-tools` / `@needle/ai-providers` 两个包名。
- 对外导出只保留 `@needle/ai` 主入口（`exports` 只有 `"."`）。
- 源码直接放在 `packages/ai/agent-tools/` 与 `packages/ai/providers/`（不要 `src/` 中间层）。

## 现状（已核）

- `packages/ai/` 下是两个独立 workspace 包：
  - `packages/ai/agent-tools/`（`@needle/agent-tools`）：`package.json`、`tsconfig.build.json`、`src/`（`index.ts` / `deps.ts` / `names.ts` /
    `web-fetch.ts` / `web-search.ts` / `sag-search.ts` / `lib/` / `sag/`）、`test/`、`dist/`、`node_modules/`。
  - `packages/ai/providers/`（`@needle/ai-providers`）：`package.json`、`tsconfig.build.json`、`src/`（`index.ts` / `http.ts` /
    `llm-log.ts` / `opencode.ts` / `siliconflow.ts` / `system-one.ts`）、`test/`、`dist/`、`node_modules/`。
- 根 `package.json`：`workspaces = ["packages/*", "packages/ai/*"]`；`build:ai-providers` 与 `build:agent-tools` 两条脚本并串进 `build`；
  `devDependencies` 同时列 `@needle/agent-tools: workspace:*` 与 `@needle/ai-providers: workspace:*`。
- `test/build-fresh.test.ts` 的 `PACKAGES` 有 `["packages/ai/agent-tools", "bun run build:agent-tools"]` 与
  `["packages/ai/providers", "bun run build:ai-providers"]` 两条。
- `tsconfig.json` 的 `include` 用 `packages/*/src`、`packages/*/*/src` 等 glob 覆盖两个包的 `src/`。
- `scripts/check-coverage.ts` 按 `packages/<包>/src/` 识别包与源码；对 `packages/ai/agent-tools/...` 这类无 `/src/` 的路径会统计不到包。
- `packages/ai/agent-tools/src/sag/index.ts` 与 `agent-tools` 测试引用 `@needle/ai-providers` / `../src/...`；provider 的测试在
  `packages/ai/providers/test/` 与 `packages/ai/agent-tools/test/` 两边。

## 范围

### 1. 单包 `packages/ai`（`@needle/ai`）

目标布局：

```text
packages/ai/
  package.json        name "@needle/ai"，exports 仅 "." -> ./dist/index.js（types ./dist/index.d.ts）
  tsconfig.build.json rootDir "."、outDir dist，把入口与 agent-tools/、providers/ 编到 dist/
  index.ts            包入口（原 agent-tools 的对外导出 + registerWebTools 等，全部导出名保持不变）
  agent-tools/        原 packages/ai/agent-tools/src/* 直接放这里（去掉 src/ 这一层）
  providers/          原 packages/ai/providers/src/* 直接放这里（去掉 src/ 这一层）
  test/               原 agent-tools/test 与 providers/test 合并（import 改成新相对路径）
  dist/               重新构建（与源码一致）
```

- `packages/ai/package.json`：`name` = `@needle/ai`；`version` 与根一致（当前 `0.3.124`，不主动改版本号）；
  `exports` 只有 `"."`；`files: ["dist"]`；`dependencies` 合并原两包（`@earendil-works/pi-durable`、`@earendil-works/pi-schema`、
  `@needle/logo`、`html-to-text`、`jieba-wasm`、`p-timeout`），不得再含 `@needle/ai-providers`。
- 删除 `packages/ai/agent-tools/package.json`、`tsconfig.build.json`、`packages/ai/providers/package.json`、`tsconfig.build.json`；
  旧 `src/` 目录不保留。删除旧的两个包 `dist/`（由新包 `dist/` 替代）。
- `@needle/ai` 对外导出名与行为必须等于现 `@needle/agent-tools` 的导出（含 provider 类与常量、`registerWebTools`、
  `web_fetch` / `web_search` / `sag_search` 工具工厂等）；不改工具 schema、日志文案、错误文案与行为。
- 同包内引用改相对路径（例如 `agent-tools/sag/index.ts` 引 `../providers/index.js`；`providers/*.ts` 互相引相对路径不变），
  不再引用 `@needle/ai-providers` / `@needle/agent-tools`。

### 2. 根接线与构建 / 覆盖率脚本

- 根 `package.json`：
  - `workspaces` 改回 `["packages/*"]`（去掉 `"packages/ai/*"`）。
  - 删 `build:ai-providers`、`build:agent-tools`；新增 `build:ai`（`tsc -p packages/ai/tsconfig.build.json`），并在 `build`
    链里用它替代原来的两条（位置在 `build:logo` 之后、`build:ui` 之前）。
  - `devDependencies` 删 `@needle/agent-tools` 与 `@needle/ai-providers`，加 `"@needle/ai": "workspace:*"`。
- `test/build-fresh.test.ts`：`PACKAGES` 两条合并成 `["packages/ai", "bun run build:ai"]`。
- `tsconfig.json`：`include` 要覆盖 `packages/ai/index.ts`、`packages/ai/agent-tools`、`packages/ai/providers`、`packages/ai/test`
  （可调整 glob，但不要误伤其它包）。
- `scripts/check-coverage.ts`：适配新布局——把 `packages/ai/agent-tools/` 与 `packages/ai/providers/` 的源码归到 `packages/ai` 一个包统计，
  使它在覆盖率报告里出现并按同一 ≥90% 阈值校验（其余包规则不变；分母仍不含 `test/`、`dist/`、`*.generated.ts`）。
- `.githooks/pre-commit`：确认对 `packages/ai/package.json` 与 `packages/ai/dist` 生效。
- `bun install` 刷新 `bun.lock`；清理旧 workspace 链接（`node_modules/@needle/agent-tools`、`node_modules/@needle/ai-providers`
  不再存在），新增 `node_modules/@needle/ai`。
- 全仓对 `@needle/agent-tools` / `@needle/ai-providers` 的引用（若还有）改 `@needle/ai`。

### 3. 测试

- 现有测试全部保留并通过（原 agent-tools/test 与 providers/test 合并到 `packages/ai/test/`，import 指向新相对路径，
  或所有测试改为从 `@needle/ai` 导入；相对路径 import 打源码的约束不变）。
- 不新增无意义测试；不删既有断言。
- 重建 `packages/ai/dist`（`dist/index.js`、`dist/index.d.ts` 存在，且其余 `dist/...` 覆盖源码）。

## 验收

- `bun run gates` 全绿（含 `bun install`、`build`、`tsc --noEmit`、`test`、`coverage`、`example:typecheck`、smoke）。
- `packages/ai/package.json` 的 `name` 是 `@needle/ai`，`exports` 只有 `"."`；`@needle/agent-tools` 与 `@needle/ai-providers`
  在仓库里已无包定义与引用。
- `packages/ai/agent-tools/` 与 `packages/ai/providers/` 直接放源码（无 `src/` 层），且没有各自 `package.json`。
- `bun run coverage` 输出里有 `packages/ai` 行覆盖且 ≥90%。
- 对外导出名与行为不变；`registerWebTools` / 三个工具工厂仍可用。

## 不做

- 不改 `web_fetch` / `web_search` / `sag_search` 行为、schema、日志文案。
- 不改 `sag/` 内核逻辑；不改版本号（merge 才 bump）。
- 不保留旧包名（`@needle/agent-tools` / `@needle/ai-providers`）的兼容包或转发入口。
- 不动其它包（got/logo/honox/shell/mutate）与无关文件。
