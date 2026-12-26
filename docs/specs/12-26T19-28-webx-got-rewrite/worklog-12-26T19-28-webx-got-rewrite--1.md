# worklog：12-26T19-28-webx-got-rewrite / 1

## 第 1 轮

### 本轮做了什么

按 spec 与 tasks 1.1–1.5 完成：

1. `@needle/got` 新建 `src/webx/`（`http.ts` / `webx.ts` / `index.ts`），迁入 teacher `core/webx`
   代码与 `test/webx.test.ts`；`WebResponse` / `WebStreamResponse` 只新增 `url: string`（取 `response.url`），
   根入口导出 `webx`、`get` / `post` / `stream` / `withQuery` / `previewOf` 及全部传输类型；`package.json`
   补 `@earendil-works/pi-schema` 依赖。
2. `packages/ai/providers/http.ts` 删除，`system-one.ts` 的 `_requestBatch` 改调 `webx.post`；
   `packages/ai/package.json` 加 `@needle/got: workspace:*`。
3. `deepseek-search.ts` 的 `searchWeb` 改调 `webx.post`；删除 `searchRequest` / `SearchRequest`、
   `agent-tools/lib/http.ts`、`requestOnce` / `readBodyCapped`、`nextHop` / `MAX_REDIRECTS` 及对应导出。
4. `page.ts` 重写 `fetchPage`：保留首跳 `urlCheck`；`webx.stream`（GET、`retry: 0`、`timeout: 15000`、
   `signal`）自动跟跳；非 2xx 走失败；按 content-type 分流；`MAX_RESPONSE_BYTES = 5 * 1024 * 1024`
   流式读取，到顶 cancel 并保留已读字节、首行注明；最终 URL 与来源标记取 `response.url`；
   `FetchReceipt` 新增 `contentType`；web_fetch 成功日志带 `contentType`；工具 description 同步。
5. 更新 `fetch.test.ts` / `web-fetch.test.ts` / `web-search.test.ts`，适配 web_fetch 假 fetch 的 `response.url`；
   `bun install` 刷新 `bun.lock`；重建 `packages/got/dist`、`packages/ai/dist`。

### 关键判断与理由

1. **`FetchImpl` / `FetchReceipt` 迁到 `lib/page.ts`。** `lib/http.ts` 按 spec 删除后没有只做 HTTP 的工具层；
   两者只服务 `fetchPage`，跟着页面判定层走，避免为了留类型名保留空壳文件。
2. **5 MiB 上限按字节截断而不是拒读。** 单块跨过上限时只保留剩余额度并 `reader.cancel()`，`bytes`
   为实际保留字节数（≤ 5 MiB），首行写 `已到 5242880 字节上限，后续未读`；正好 5 MiB 也视为到顶。
3. **`searchWeb` 的错误原因直接取 `webx.post` 的 `error.message`。** 与 spec「失败半边把 error.message
   作为原因」一致；2xx 解析出原文字符串时仍沿用 `DeepSeek 返回的不是 JSON`，缺 `results` / 非对象沿
   `shapeSearch` 原文案。
4. **`webx` 传输层不加上限。** 5 MiB 只在 `fetchPage` 自己累加，webx 的 `stream` 仍把没读的 body 原样交出。
5. **改了一条旧耦合测试。** `packages/shell/test/no-hono-coupling.test.ts` 原先钉 `got` 的
   `dependencies` 为空，而本变更按 spec 必须给 got 加 `@earendil-works/pi-schema`，同步改成
   `got -> pi-schema` 期望。

### 没做成的事与原因

- 没跑任何变异命令（`mutate*` / `stryker` 不在 worker 工具面，交由 `merge` 的 kick 轮验证）。
- 没改 `tasks.md`、版本号、teacher 仓、`sag` 内核与工具参数 schema（只更新 `web_fetch` description）。

### 门禁与测试结果

- `bun test packages/got/test packages/ai/test/fetch.test.ts packages/ai/test/web-fetch.test.ts packages/ai/test/web-search.test.ts packages/ai/test/opencode.test.ts packages/ai/test/siliconflow.test.ts` → 175 pass / 0 fail，退出码 0。
- `bun test packages/got/test packages/ai/test` → 342 pass / 0 fail，退出码 0。
- `bun run gates`（全档：install / build / tsc / test / coverage / example:typecheck / smoke）→ 1513 pass / 0 fail，退出码 0；覆盖率 `packages/ai` 98.96%、`packages/got` 94.95%，其余包均 ≥ 90%；smoke ok。
- 首次全档跑曾遇到 `packages/mutate/test/guard-stall.test.ts` 一条计时用例在机器负载下超时（4396ms > 4000ms），单独重跑通过，第二次全档通过；与本变更无关。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1513 pass / 0 fail，退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。

## 第 2 轮

### 本轮做了什么

按 blocking 意见修复 `webx` 在传入 `signal` 时不挂超时计时器导致的超时丢失：`page.ts` 的 `fetchPage`
与 `deepseek-search.ts` 的 `searchWeb` 在调 `webx.stream` / `webx.post` 前先组合信号
（无 cancel 用 `AbortSignal.timeout(FETCH_TIMEOUT_MS)`，有 cancel 用
`AbortSignal.any([cancel, AbortSignal.timeout(FETCH_TIMEOUT_MS)])`），`webx` 本身照搬 teacher 未改；
`fetch.test.ts` 补 `fetchPage` 与 `searchWeb` 两条「同时传 cancel 与超时时超时仍生效」用例，
并把 `searchWeb` 外部取消用例改为断言传入的是组合信号且取消仍传播。

### 关键判断与理由

1. **组合信号放在调用点。** `webx` 的 `run()` 在 `params.signal !== undefined` 时不建超时计时器；
   保持 teacher 行为不动，由 `fetchPage` / `searchWeb` 自己合并取消与 15s 超时，去掉任何一边都会回到缺陷。
2. **测试用短时钟替换 `AbortSignal.timeout` 并记录原入参。** 断言仍传了 `FETCH_TIMEOUT_MS`、两个调用点
   拿到的 signal 都不是原始 `cancel`，且在 cancel 未中止时超时先触发请求失败，避免等满 15 秒。

### 没做成的事与原因

- 没跑任何变异命令（交由 `merge` 的 kick 轮验证）。
- 没改 `tasks.md`、版本号、teacher 仓、`sag` 内核与工具 schema。

### 门禁与测试结果

- `bun run test packages/ai/test/fetch.test.ts packages/ai/test/web-fetch.test.ts packages/ai/test/web-search.test.ts packages/got/test/webx.test.ts` → 119 pass / 0 fail，退出码 0。
- `bun run build:got && bun run build:ai` → 退出码 0。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1515 pass / 0 fail，退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。

## nit

- `packages/got/src/webx/http.ts:20-21`、`run()` 的非 2xx 分支：注释写 `stream` 的错误体「只读成文本预览，不把整份流读进内存」，实际 `parseBody` 里 `response.text()` 先全量读完再 `previewOf` 截断；`web_fetch` 的 5 MiB 读取上限在非 2xx 路径不生效。该行为与 teacher 原文一致，属照搬带入的注释漂移（本轮不修，按 nit 记录）。
