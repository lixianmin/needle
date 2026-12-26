<!-- change-id: 12-26T19-28-webx-got-rewrite created: 2026-12-26T19:28:00.000+08:00 -->

# 把 teacher 的 webx 迁进 @needle/got；providers 与 web_search / web_fetch 改走 webx

## 出处

人类 2026-12-26 指示：
1. 在 `packages/got` 新建 `webx` 目录，把 `/Users/xmli/me/code/teacher/core/webx/`（`webx.ts` / `http.ts` / `index.ts`）
   及测试迁过来。
2. 基于 webx 重写 providers 相关代码。
3. 基于 webx 重写 web_search、web_fetch 相关代码。
4. 已拍板口径：重定向用 webx / fetch 自动跟跳（不再手动逐跳复验，测试随调整）；webx 本身按原规划（不加字节上限、
   不加 `MaxBytes`、stream 不带 bytes 字段）；web_fetch 用 `webx.stream` 自己加一个字节上限（取 5 MiB），
   边读边累加，到上限就停止读取并保留已读内容（不整份拒读）；回执/日志可带实际读取的 bytes、status、content-type。

## 现状（已核）

- teacher 侧：`core/webx/http.ts`（`get` / `post` / `stream` / `withQuery` / `previewOf` 与 `Web*` 类型，约 328 行）、
  `core/webx/webx.ts`（schema 校验版 `webx` 与三个方法）、`core/webx/index.ts`（只导出 `webx` 与类型），
  `core/webx.test.ts`（约 661 行）。webx 依赖 `@earendil-works/pi-schema`。
- `packages/got`：只有 `src/collections/sorted-table.ts`、`src/id.ts`、`src/index.ts`；`package.json` 无依赖；
  `exports` 只有 `"."`。
- `packages/ai/`（单包 `@needle/ai`）：
  - `providers/http.ts`：自带的 `postJson` + `WebPostRequest` / `WebResponse` / `WebError` / `WebResult`（从 webx 抄来的子集）；
    `providers/system-one.ts` 的 `_requestBatch` 调 `postJson`。
  - `agent-tools/lib/http.ts`：`requestOnce`（`redirect: "manual"` + 超时 signal）与 `readBodyCapped`（>2 MiB 整份拒读）。
  - `agent-tools/lib/url.ts`：`urlCheck` / `redactUrl` / `sourceMark` / `nextHop`（逐跳重定向决策），`limits.ts` 有
    `MAX_REDIRECTS = 5`、`MAX_RESPONSE_BYTES = 2 MiB`、`FETCH_TIMEOUT_MS = 15s`。
  - `agent-tools/lib/page.ts`：`fetchPage` 手动跟跳（每跳 `urlCheck` / `sourceMark` / 3xx body cancel）；`readReceipt` 拼首行。
  - `agent-tools/lib/deepseek-search.ts`：`searchRequest` + `requestOnce` + `readBodyCapped` 调 DeepSeek 搜索。
  - 测试：`packages/ai/test/fetch.test.ts`（~70 条，钉住逐跳复验 / 5 跳 / 2 MiB 拒读 / 3xx cancel 等）、
    `web-fetch.test.ts`、`web-search.test.ts`、providers 的 `opencode.test.ts` / `siliconflow.test.ts`。
  - `packages/ai/index.ts` 当前对外导出包含 `searchRequest` / `SearchRequest` / `nextHop` / `MAX_REDIRECTS` / `MAX_RESPONSE_BYTES` 等。

## 范围

### 1. `@needle/got`：新建 `src/webx/` 并导出

- 文件迁移：teacher `core/webx/http.ts` → `packages/got/src/webx/http.ts`；`webx.ts` → 同名；`index.ts` → 同名。
  只改 import 后缀（`.ts` → `.js`）与指向本仓的说明，接口与行为照搬。
- 测试迁移：teacher `core/webx.test.ts` → `packages/got/test/webx.test.ts`（import 指向 `../src/webx/index.js`；
  依赖 `@earendil-works/pi-schema`）。
- `packages/got/package.json`：`dependencies` 加 `"@earendil-works/pi-schema": "^1.10.0"`；`description` 可补 webx。
- `packages/got/src/index.ts`：导出 `webx`、`get` / `post` / `stream` / `withQuery` / `previewOf` 及类型
  （`WebRequest` / `WebPostRequest` / `WebStreamRequest` / `WebResponse` / `WebError` / `WebResult` /
  `WebStreamResponse` / `WebStreamResult`）。
- 小扩展（仅新增字段）：`WebResponse<T>` 与 `WebStreamResponse` 增加 `url: string`，取 `response.url`
  （自动跟跳后的最终地址），供 web_fetch 写「最终 URL」与来源标记。`WebError` 不加字段。
- 边界：webx 不加字节上限、不加 `MaxBytes`、stream 不加 `bytes` 字段。

### 2. providers 改走 webx

- 删 `packages/ai/providers/http.ts`；`providers/system-one.ts` 改用 `import { webx } from "@needle/got"`，
  `_requestBatch` 调 `webx.post<AnswersPayload>(this.requestUrlOf(endpoint), { headers: this.headersOf(), body,
  retry: 0, timeout: timeoutMs, fetch: this._fetchImpl })`。
- 重试/退避/换端点/告警/`SystemOneRequestError` 文案与 `error.timeout` / `error.kind` / `error.status` 判定逻辑保持现状；
  `opencode.ts` / `siliconflow.ts` / `llm-log.ts` / `index.ts` 导出不变。
- `packages/ai/package.json`：`dependencies` 加 `"@needle/got": "workspace:*"`。

### 3. web_search 改走 webx

- `packages/ai/agent-tools/lib/deepseek-search.ts`：`searchWeb` 改用 `webx.post(DEEPSEEK_SEARCH_URL, { headers: { Authorization:
  \`Bearer ${key}\` }, body: { query, count, need_content: true }, retry: 0, timeout: FETCH_TIMEOUT_MS, fetch: fetchImpl,
  signal: cancel })`；2xx 的 `data` 交 `shapeSearch`；失败半边把 `error.message` 作为原因（保留缺 `results` / 非对象 /
  非 JSON 等解析失败文案）。
- 删除不再需要的 `searchRequest` / `SearchRequest` / `requestOnce` / `readBodyCapped` / `lib/http.ts`（见下）以及
  「超过 2 MiB 拒读」逻辑；`packages/ai/index.ts` 去掉对应导出。

### 4. web_fetch 改走 webx.stream（含 5 MiB 读取上限）

- `packages/ai/agent-tools/lib/page.ts` 重写 `fetchPage`：
  - 首跳仍过 `urlCheck`（空 / 非法 / 非 http(s) / 带凭据的拒绝原因与文案保持不变）。
  - 用 `webx.stream(start.url, { method: "GET", retry: 0, timeout: FETCH_TIMEOUT_MS, fetch: fetchImpl, signal: cancel })`；
    重定向由 fetch 自动跟跳（不再手动逐跳校验；删 `nextHop` / `MAX_REDIRECTS` / 3xx body cancel / 逐跳标记 / 逐跳超时）。
  - 失败半边（网络错误 / 非 2xx 等）直接转成失败回执；不再把 4xx/5xx 页面正文当成功回执返回。
  - 成功半边：用 `response.headers.get("content-type")` 判 `contentKind`；`unsupported` 保持
    「不支持的内容类型：…」并 cancel body；按流读 body（`body === null` 记 0 字节）。
  - **读取上限**：`MAX_RESPONSE_BYTES = 5 * 1024 * 1024`（5 MiB）；边读边累加，到上限立即 cancel 剩余流并保留已读字节
    （不整份拒读）。`bytes` 记实际读取字节数；达到上限时首行元信息注明已到上限、后续未读。
  - `sourceMark` 与回执「最终 URL」用最终地址（`response.url`，来自 webx 扩展字段）。
  - `FetchReceipt`：成功半边保留 `text / url / status / bytes / local`，新增 `contentType`；`web-fetch.ts` 成功日志
    `logo.info("web_fetch", { tool, url, status, bytes, contentType, durationMs, local })`，失败日志保持脱敏 `redactUrl`。
  - 工具 description 同步改口径（自动跟跳、5 MiB 读取上限，不再写「每跳复验、最多 5 跳、超 2 MiB 拒读」）。
- `lib/http.ts` 删除；`lib/url.ts` 删 `nextHop` 与重定向常量（`MAX_REDIRECTS`），保留 `urlCheck` / `redactUrl` / `sourceMark`；
  `lib/limits.ts` 改 `MAX_RESPONSE_BYTES = 5 * 1024 * 1024`；`packages/ai/index.ts` 去掉 `nextHop` / `MAX_REDIRECTS` /
  `fetchPage` 等已不存在的导出，保留其余公开导出名。

### 5. 测试与门禁

- `packages/ai/test/fetch.test.ts`：随新口径删改——删手动跟跳 / 5 跳 / `nextHop` / 3xx cancel / 2 MiB 拒读等用例；
  保留并适配 URL 校验、凭据拒绝、来源标记、content-type 分流、htmlToText、截断、多块拼装、空 body、读流失败等用例；
  新增/改：自动跟跳（fetch 不被传 `redirect: "manual"`）、5 MiB 到顶保留已读内容、最终 URL 与来源标记按最终地址、
  非 2xx 走失败、日志含 `contentType` / `bytes`。
- `web-search.test.ts`：随 `webx.post` 口径更新（删 2 MiB 拒读等）；`web-fetch.test.ts`：更新日志字段与描述断言。
- providers 测试保持通过；如有引用 `providers/http.ts` 的改用新路径或删除对应过期用例（不删无关断言）。
- `packages/got/test/webx.test.ts` 迁入并全绿；`bun run gates` 全绿（含 `packages/got`、`packages/ai` 覆盖率 ≥90%、
    两个包的 `dist` 与源码一致）。
- 跑 `bun install` 刷新 `bun.lock`（新增 `@needle/got` ↔ `@needle/ai` 的 workspace 依赖）。

## 验收

- `@needle/got` 导出 `webx` 与传输层 API；`packages/got/test/webx.test.ts` 全绿。
- `packages/ai` 内不再存在 `providers/http.ts`、`agent-tools/lib/http.ts`、`nextHop`、`MAX_REDIRECTS`；
  providers、web_search、web_fetch 的出站 HTTP 都走 `@needle/got` 的 webx。
- `web_fetch` 自动跟跳、流式读取最多 5 MiB、到顶保留已读内容并注明、日志/回执有 `url` / `status` / `bytes` / `contentType`。
- `bun run gates` 全绿；不改版本号、不改 teacher 仓、不改 `src/sag` 内核。

## 不做

- 不改 teacher 仓。
- 不给 webx 加字节上限 / `MaxBytes` / stream `bytes`；不给 `WebError` 加 headers。
- 不保留手动逐跳重定向复验；不保留 2 MiB 整份拒读。
- 不改 `sag` 检索内核与工具 schema 的参数（除 `web_fetch` description 随行为更新）。
