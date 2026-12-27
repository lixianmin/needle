# worklog：12-27T09-59-ai-browser-node-exports / 1

## 第 1 轮

### 本轮做了什么

1. `packages/ai/src/agent-tools/index.ts` 收窄为浏览器安全 web barrel：只导出 `deps`、`names` 中的
   `WEB_SEARCH_TOOL_NAME` / `WEB_FETCH_TOOL_NAME`、`web-fetch`、`web-search` 与 `lib` 辅助；去掉全部
   `sag-search` / `sag` 导出。
2. `packages/ai/src/index.ts` 改为浏览器安全根入口：`export * from "./agent-tools/index.js"` +
   `export * from "./providers/index.js"`，并把 `registerWebTools` 放到这里。
3. 新增 `packages/ai/src/node.ts`：`export * from "./index.js"`，再逐条导出 `sag-search.js` 与
   `sag/index.js` 的现有 SAG 导出（含 `SAG_SEARCH_TOOL_NAME`、`createSagSearchTool`、`FtsStore`、
   `LlmLogStore`、`SearchTrace` 等）。
4. `packages/ai/package.json` 的 `exports` 增加 `"./node"`（`types: ./dist/node.d.ts`、
   `default: ./dist/node.js`）；其余字段与版本号未动。
5. 更新测试：`sag-entries.test.ts` 改从 `../src/node.js` 导入；`web-fetch.test.ts`、`web-search.test.ts`、
   `test-doubles.ts` 改从 `../src/index.js` 导入（其余直接打子模块的测试保持相对路径不变）。
   `exports.test.ts` 断言 `.` 与 `./node` 两个出口、根入口只有 web + providers、node 入口包含根全部导出与
   SAG。新增 `browser-entry.test.ts` 用 `Bun.build({ target: "browser" })` 验证产物无 `bun:sqlite` /
   `jieba` / `node:` 导入，且 metafile 输入不含 `sag/` / `sag-search.ts` / `llm-log.ts`。
6. `bun run build:ai` 重建 `packages/ai/dist`（新增 `dist/node.js` / `.d.ts` / `.d.ts.map`）。
7. 未改版本号、工具行为、SAG 内核与 teacher；未改 `spec.md` / `tasks.md`。

### 关键判断与理由

1. **`registerWebTools` 放 `src/index.ts`。** spec 给了「可放 `src/index.ts`」选项，放这里后
   `agent-tools/index.ts` 只做纯导出 barrel，不依赖 `pi-durable` 的 `defineExtension`。
2. **`SagInnerTiming` 同名冲突取 `sag-search.js` 的那份。** `sag-search.ts` 与 `sag/types.ts` 各有一个
   不同的 `SagInnerTiming`，原根入口导出的是 `sag-search.ts` 的；`node.ts` 保持原口径并从 `sag/index.js`
   清单里省掉同名项。`pageOf` / `SearchUnavailableError` 只在 `sag/index.js` 导出一遍。
3. **浏览器构建测试不传 `write: false`。** 本机 Bun 1.4.4 的 `bun-types` `BuildConfig` 已无 `write`
   选项（传入过不了 `tsc`）；不传 `outdir` 时 `Bun.build` 默认返回内存产物，仓库 `logo` / `shell` 的
   `browser-safety.test.ts` 也走同一写法。测试另用 `metafile` 核对静态输入图不含 SAG / llm-log。
4. **只改被 barrel 拆分打断的测试 import。** 其余测试直接从 `../src/agent-tools/sag/*.js` 等子模块导入，
   未受入口拆分影响，保持原相对路径以继续直接打源码。

### 没做成的事与原因

- 未跑任何变异命令（`merge` 的 kick 轮负责验证）。
- 未改 `spec.md` / `tasks.md`；未改版本号、工具行为、SAG 内核与 teacher。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test/browser-entry.test.ts packages/ai/test/exports.test.ts
packages/ai/test/sag-entries.test.ts packages/ai/test/web-fetch.test.ts
packages/ai/test/web-search.test.ts` → 27 pass / 0 fail，退出码 0。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run gates`（install / example:install / build / tsc / test / coverage / example:typecheck / smoke）
  → 1519 pass / 0 fail，`packages/ai` 行覆盖 98.49%（2669/2710），`node smoke ok`，退出码 0。
- `bun run gates:fast`（写 worklog 前）→ 1519 pass / 0 fail（107 files），退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1519 pass / 0 fail（107 files），退出码 0。
