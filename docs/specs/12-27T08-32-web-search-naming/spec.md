<!-- change-id: 12-27T08-32-web-search-naming created: 2026-12-27T08:32:00.000+08:00 -->

# web_search 命名统一：`SAG_SEARCH_TOOL_NAME`、`WebSearch*` 类型、deepseek-search 并入 web-search.ts

## 出处

人类 2026-12-27 指示：
1. `SAG_TOOL_NAME` 改名为 `SAG_SEARCH_TOOL_NAME`。
2. `WebResultTrace` 与 `SearchResult` 形状相同，去重后改名 `WebSearchResult`；`SearchReceipt` / `SearchEntry` / `WebTrace`
   等同类名字同步改名。
3. `packages/ai/src/agent-tools/lib/deepseek-search.ts` 只服务 web_search，与 `web-search.ts` 合并成一个文件。

## 现状（已核）

- `packages/ai/src/agent-tools/names.ts`：`WEB_SEARCH_TOOL_NAME`、`WEB_FETCH_TOOL_NAME`、`SAG_TOOL_NAME`（后者要改名）。
- `web-search.ts`（工具壳）与 `lib/deepseek-search.ts`（DeepSeek 搜索实现）分在两个文件：
  - `web-search.ts` 定义 `WebResultTrace`、`WebTrace`、`WEB_TRACE_LIMIT`、`WEB_SNIPPET_CHARS`、`SearchOutcome`、`SearchParams`；
  - `lib/deepseek-search.ts` 定义 `SearchResult`、`SearchReceipt`、`SearchEntry`（内部）与 `shapeSearch` / `searchWeb` 等；
  - `WebResultTrace` 与 `SearchResult` 字段完全一样（`title/url/snippet/publishedAt?`）。
- 引用方：`deps.ts`、`index.ts`、`test/fetch.test.ts` 从 `./lib/deepseek-search.js` import；`index.ts` 重导这些公开类型/常量；
  `test/exports.test.ts` 断言 `SAG_TOOL_NAME`；`test/web-search.test.ts` 用 `webTraceOf` 等函数名。

## 范围

### 1. 文件合并：`lib/deepseek-search.ts` → `web-search.ts`

- 把 `packages/ai/src/agent-tools/lib/deepseek-search.ts` 的全部实现（`clampCount` / `deepseekKey` / `shapeSearch` /
  `searchWeb` 及内部辅助）并入 `packages/ai/src/agent-tools/web-search.ts`，删除 `lib/deepseek-search.ts`。
- 更新引用：`deps.ts`、`index.ts`、`test/fetch.test.ts` 改从 `./web-search.js` / `../src/agent-tools/web-search.js` import。
- 合并后导出名保持最终改名后的集合（见下）；行为、日志、错误文案不变。

### 2. 命名统一

- `SAG_TOOL_NAME` → `SAG_SEARCH_TOOL_NAME`（`names.ts` 定义处、`sag-search.ts` 转出、`index.ts`、测试与其他引用全改）。
- `WebResultTrace` 与 `SearchResult` 合并为一个类型 `WebSearchResult`（只定义一处，供 Receipt / Trace / Outcome 共用）：
  `{ readonly title: string; readonly url: string; readonly snippet: string; readonly publishedAt?: string }`。
- 其余同类 web_search 类型/常量同步改名：
  - `WebTrace` → `WebSearchTrace`
  - `SearchReceipt` → `WebSearchReceipt`
  - `SearchEntry` → `WebSearchEntry`（内部类型）
  - `SearchOutcome` → `WebSearchOutcome`
  - `SearchParams` → `WebSearchParams`（内部类型）
  - `WEB_TRACE_LIMIT` → `WEB_SEARCH_TRACE_LIMIT`
  - `WEB_SNIPPET_CHARS` → `WEB_SEARCH_SNIPPET_CHARS`
- 函数名（`searchTraceOf` / `webTraceOf` / `searchOf` / `searchWeb` / `shapeSearch` / `clampCount` / `deepseekKey`）保持不改。
- `index.ts` 对外导出同步为改名后的名字（旧名不再导出）。

### 3. 测试与门禁

- 更新测试与注释中的旧名（`exports.test.ts`、`web-search.test.ts`、`fetch.test.ts` 等）；不删既有断言。
- 重建 `packages/ai/dist`；`bun run gates` 全绿（含覆盖率与 build-fresh）。
- 不改版本号；不改工具行为/schema/日志文案；不改 `sag` 内核逻辑；不改其它包。

## 验收

- `lib/deepseek-search.ts` 已删除；`web-search.ts` 同时包含工具壳与 DeepSeek 搜索实现；全仓无 `deepseek-search` 引用。
- 仓库内无 `SAG_TOOL_NAME`、`WebResultTrace`、`WebTrace`、`SearchResult`（仅剩 `WebSearchResult`）、`SearchReceipt`、`SearchEntry`、
  `SearchOutcome` 旧名（docs/specs 历史文件除外）。
- `bun run gates` 全绿；`@needle/ai` 的工具行为与导出覆盖不变（除改名）。
