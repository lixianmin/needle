# worklog：12-27T08-32-web-search-naming / 1

## 第 1 轮

### 本轮做了什么

1. 把 `packages/ai/src/agent-tools/lib/deepseek-search.ts` 的全部实现（`clampCount` / `deepseekKey` /
   `shapeSearch` / `searchWeb` 及内部辅助）并入 `packages/ai/src/agent-tools/web-search.ts`，删除旧文件。
2. 按 spec 改名：`SAG_TOOL_NAME` → `SAG_SEARCH_TOOL_NAME`；`WebResultTrace` 与 `SearchResult` 合并为
   `WebSearchResult`（只定义一处）；`WebTrace` → `WebSearchTrace`、`SearchReceipt` → `WebSearchReceipt`、
   `SearchEntry` → `WebSearchEntry`、`SearchOutcome` → `WebSearchOutcome`、`SearchParams` → `WebSearchParams`、
   `WEB_TRACE_LIMIT` → `WEB_SEARCH_TRACE_LIMIT`、`WEB_SNIPPET_CHARS` → `WEB_SEARCH_SNIPPET_CHARS`。
   函数名保持不变。更新 `index.ts` 导出、`deps.ts` / `sag-search.ts` 引用与注释。
3. 更新 `test/fetch.test.ts` 的 import 与 `test/exports.test.ts` 的常量断言，不删任何既有断言。
4. 重建 `packages/ai/dist`，并删除 `dist` 里旧的 `lib/deepseek-search.*` 产物。

### 关键判断与理由

1. **合成一个文件后只保留一套公开类型。** `WebSearchResult` 同时供 `WebSearchTrace` /
   `WebSearchReceipt` / `WebSearchOutcome` 使用，避免两份同形声明。
2. **`SearchEntry` / `SearchParams` 仍在 `web-search.ts` 内部。** spec 只要求改名并要求 `SAG_SEARCH_TOOL_NAME`、
   各类型/常量从 `index.ts` 导出；内部辅助类型不新增对外导出。
3. **`dist` 旧产物手工清掉。** `tsc -p packages/ai/tsconfig.build.json` 只写新文件不删旧文件，
   `lib/deepseek-search.*` 不删会留下过期的 `import` 目标。
4. **不改版本号、不改工具行为与 `sag` 内核。** 均为任务范围外。

### 没做成的事与原因

- 没跑任何变异命令（`mutate*` / `stryker` 不在 worker 工具面，交由 `merge` 的 kick 轮验证）。
- 没改 `tasks.md`、版本号、teacher 仓、`sag` 内核与工具参数 schema。

### 门禁与测试结果

- `bun run build:ai` → 退出码 0。
- `bun run test packages/ai/test/fetch.test.ts packages/ai/test/web-search.test.ts packages/ai/test/exports.test.ts`
  → 74 pass / 0 fail，退出码 0。
- `bun run gates:fast` → 首次运行 1514 pass / 1 fail：唯一失败是 `test/examples-app.test.ts > 示例登录 >
参数类型不对回 400`（实际收到 500）。原因是本 worktree 的 `node_modules` 软链到主仓，被其他 worktree 的
  `bun install` 改写成指向 `rad-gorilla`，`@needle/honox` 两个模块实例导致 `RequestError instanceof` 失败；
  重跑 `bun install` 把软链指回本 worktree 后该文件 5 pass / 0 fail，与本单改动无关。写完 worklog 后复跑结果见下。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1515 pass / 0 fail，退出码 0。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run test test/build-fresh.test.ts` → 11 pass / 0 fail，退出码 0。
- `bunx prettier --check` 本 worklog → 退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。
