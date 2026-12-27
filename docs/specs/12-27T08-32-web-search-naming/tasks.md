## 任务组 1

- [ ] 1.1 合并 `lib/deepseek-search.ts` 进 `web-search.ts` 并删旧文件；更新 `deps.ts` / `index.ts` / 测试的 import。
- [ ] 1.2 改名：`SAG_TOOL_NAME` → `SAG_SEARCH_TOOL_NAME`；`WebResultTrace` + `SearchResult` → `WebSearchResult`；`WebTrace` → `WebSearchTrace`；`SearchReceipt` → `WebSearchReceipt`；`SearchEntry` → `WebSearchEntry`；`SearchOutcome` → `WebSearchOutcome`；`SearchParams` → `WebSearchParams`；`WEB_TRACE_LIMIT` → `WEB_SEARCH_TRACE_LIMIT`；`WEB_SNIPPET_CHARS` → `WEB_SEARCH_SNIPPET_CHARS`；更新 `index.ts` 导出与全部引用。
- [ ] 1.3 更新测试与注释；重建 `packages/ai/dist`；`bun run gates` 全绿。

## 交付前

- [ ] `lib/deepseek-search.ts` 已删、全仓无旧引用；旧类型/常量名除历史 docs 外无残留。
- [ ] 工具行为不变；`bun run gates` 全绿；不改版本号、不改 `sag` 内核、不改其它包。
