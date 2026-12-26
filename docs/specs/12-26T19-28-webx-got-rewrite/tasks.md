## 任务组 1

- [ ] 1.1 `@needle/got` 新建 `src/webx/`（`http.ts` / `webx.ts` / `index.ts`），迁入 teacher `core/webx` 代码 + `webx.test.ts`；`WebResponse`/`WebStreamResponse` 补 `url` 字段；`got` 加 `@earendil-works/pi-schema` 依赖并从根入口导出 webx 与传输层 API。
- [ ] 1.2 providers 改走 webx：删 `providers/http.ts`，`system-one.ts` 用 `webx.post`；`packages/ai/package.json` 加 `@needle/got: workspace:*`。
- [ ] 1.3 web_search 改走 `webx.post`；删 `searchRequest`/`SearchRequest` 与 `lib/http.ts`、`readBodyCapped`、`requestOnce`、`nextHop`、`MAX_REDIRECTS` 及对应导出。
- [ ] 1.4 web_fetch 改用 `webx.stream`：自动跟跳、首跳 `urlCheck`、content-type 分流、流式读取上限 5 MiB（到顶 cancel 保留已读并注明）、最终 URL/来源标记按 `response.url`；更新 `FetchReceipt`（加 `contentType`）、日志、工具 description。
- [ ] 1.5 更新 `fetch.test.ts` / `web-fetch.test.ts` / `web-search.test.ts` / provider 测试；`bun install` 刷 `bun.lock`；重建 `packages/got/dist`、`packages/ai/dist`；`bun run gates` 全绿。

## 交付前

- [ ] `bun run gates` 全绿；`packages/got` 与 `packages/ai` 覆盖率 ≥90%。
- [ ] `packages/ai` 无 `providers/http.ts` / `agent-tools/lib/http.ts` / `nextHop` / `MAX_REDIRECTS`；providers / web_search / web_fetch 全部走 `@needle/got` 的 webx。
- [ ] web_fetch：自动跟跳、5 MiB 读取上限到顶保留已读、日志/回执带 url/status/bytes/contentType。
- [ ] 不改版本号、不改 teacher 仓、不改 `src/sag` 内核。
