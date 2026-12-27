<!-- change-id: 12-27T09-59-ai-browser-node-exports created: 2026-12-27T09:59:00.000+08:00 -->

# `@needle/ai` 按导出能力拆分：根入口浏览器安全，sag_search 迁到 `@needle/ai/node`

## 出处

人类 2026-12-27 指示：先按导出能力重构；`sag_search` 相关代码转到 `@needle/ai/node`，先不支持浏览器里的 sag_search；
先保证 `@needle/ai` 根入口下的所有东西能正常导出给 Chrome 用。

## 现状（已核）

- `packages/ai/package.json` 只有一个出口 `"."` → `dist/index.js`。
- `src/index.ts` 仅 `export * from "./agent-tools/index.js"`，而 `agent-tools/index.ts` 把 web 工具、providers 与 SAG 内核
  （`FtsStore` → `bun:sqlite`、`Tokenizer` → `jieba-wasm`、`LlmLogStore` → `node:fs/crypto/path`）全挂在根入口。
  浏览器打包会直接撞 `bun:sqlite`，并可能带入 16MB 的 `jieba-wasm`。
- 纯浏览器安全的部分：`agent-tools/web-fetch.ts`、`web-search.ts`、`deps.ts`、`names.ts`、`lib/*`（webx/got + 纯 JS）、
  `providers/*`（pi-ai 薄集成）。
- 浏览器不可用（Node/Bun 专属）：`agent-tools/sag-search.ts`、`agent-tools/sag/*`（`bun:sqlite` / `jieba-wasm` /
  `node:fs`/`crypto`/`path` 等）。

## 范围

### 1. 双入口

- `@needle/ai`（`"."` → `dist/index.js`）：只导出浏览器安全的东西——`web_search` / `web_fetch` 工具与全部辅助
  （`webSearchTool` / `webFetchTool` / `registerWebTools` / `envDeps` / `WebToolDeps` / `fetchOf` / `searchOf` /
  `WebSearch*` 类型与常量 / `lib` 里的 URL、内容类型、截断、限制常量等）以及 `providers` 的全部公开导出
  （`createJevModels` / `createSiliconflowJevProvider` / `jevModelOf` / `jevKindOf` / 模型与 provider 常量 / `JevProviderKind`）。
- `@needle/ai/node`（`"./node"` → `dist/node.js`）：Node/Bun 入口。重新导出根入口的全部导出，再导出原
  `agent-tools/index.ts` 里属于 SAG 的全部导出（`sag_search` 工具壳：`createSagSearch` / `createSagSearchTool` /
  `createSagTool` / `searchSag` / `runSagSearch` / `SAG_SEARCH_TOOL_NAME` / `SAG_DEADLINE_MS` / `BUDGET_TEXT` /
  `SearchUnavailableError` / `Sag*` 类型等；`sag/` 内核：`FtsStore` / `Tokenizer` / `AgenticSearch` / `retrieve` /
  `retrieveShallow2` / `EvidenceJudge` / `JevClassifier` / `Expander` / `LlmLogStore` / `chunkOf` / `rewrite*` /
  `SearchTrace` 等现有全部导出）。
- `packages/ai/package.json` 的 `exports` 增加 `"./node": { "types": "./dist/node.d.ts", "default": "./dist/node.js" }`；
  `files: ["dist"]`、`sideEffects: false` 不变。

### 2. 源码组织（按能力分入口）

- `src/agent-tools/index.ts` 收窄为**浏览器安全的 web 工具 barrel**：只保留 deps / names / web-fetch / web-search /
  lib 导出，去掉 SAG/sag-search 与 SAG 内核导出与 `registerWebTools`?（`registerWebTools` 可放 `src/index.ts`）。
- `src/index.ts`：浏览器安全根入口——导出 `agent-tools/index.js` 的内容 + `registerWebTools` + `providers/index.js` 的全部导出。
- 新增 `src/node.ts`：`export * from "./index.js"`，再导出 `./agent-tools/sag-search.js` 与 `./agent-tools/sag/index.js`
  的现有 SAG 导出（逐条明写，不放 SAG 之外的与 root 重复/冲突项；避免重名冲突可显式列出）。
- 根入口的静态依赖图里不得出现 `bun:*`、`node:*`、`jieba-wasm`、`sag/`、`sag-search.ts`、`llm-log.ts`。
- 不改 SAG 内核逻辑与工具行为。

### 3. 测试与验收

- 新增浏览器构建验证（例如 `packages/ai/test/browser-entry.test.ts`）：用 `Bun.build({ entrypoints: ["src/index.ts"]
  (或 dist/index.js), target: "browser", write: false })` 打包必须成功，且产物不含 `bun:sqlite` / `jieba` / `node:` 导入；
  同时断言根入口存在 `webSearchTool` / `webFetchTool` / `registerWebTools` / `createJevModels` 等，且不含
  `createSagSearch` / `FtsStore` / `SAG_SEARCH_TOOL_NAME` 等 SAG 导出。
- 更新 `packages/ai/test/exports.test.ts`：`exports` 映射断言 `"."` 与 `"./node"` 两个入口指向存在 dist 文件；
  `@needle/ai` 与 `@needle/ai/node` 按上述清单断言（node 入口包含根的全部 + SAG）。
- 更新所有测试里的 import：需要 SAG 的改从 `../src/node.js` 或 `@needle/ai/node`；web 相关仍从 `../src/index.js` /
  `@needle/ai`。不删无关断言。
- 重建 `packages/ai/dist`；`bun run gates` 全绿（`packages/ai` 覆盖率 ≥90%）；不改版本号；不改 teacher、工具行为与 SAG 内核逻辑。

## 验收

- `@needle/ai` 根入口可在 `target: "browser"` 打包成功，不含 Node/Bun 内置模块与 jieba-wasm；导出全部 web 工具与 providers。
- `@needle/ai/node` 导出根入口全部 + 全部 `sag_search`/SAG 内核导出；`exports` 有 `.` 与 `./node`。
- `bun run gates` 全绿；行为不变。

## 不做

- 暂不做浏览器里的 `sag_search`（不引入浏览器 store/tokenizer）。
- 不改工具行为/文案、不改 SAG 内核与 providers 逻辑；不改版本号、不改 teacher。
