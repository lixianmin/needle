## 任务组 1

- [ ] 1.1 `packages/got/src/webx/http.ts`：`WebRequest` 删 `timeout`；`run()` 去掉 `AbortController`/`setTimeout`，每次尝试用 `params.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS)`；更新注释（缺省 5s、调用方 signal 自负超时、stream 超时也作用于读 body、TimeoutError 判 `timeout: true`）。
- [ ] 1.2 `packages/ai/src/agent-tools/lib/page.ts` 与 `lib/deepseek-search.ts`：删冗余 `timeout: FETCH_TIMEOUT_MS`，保留组合 signal。
- [ ] 1.3 更新 `packages/got/test/webx.test.ts`（删 `timeout:` 用例，改写缺省超时 / 传入 signal / 组合信号 / stream 超时 / 计时器相关用例）与 `packages/ai` 侧相关测试；重建两包 `dist`；`bun run gates` 全绿。

## 交付前

- [ ] `WebRequest` 无 `timeout` 字段；调用处不再传 `timeout:`；`timeout` 相关测试符合新契约。
- [ ] 没传 `signal` 走 `AbortSignal.timeout(5000)`；传了 `signal` 原样使用。
- [ ] `bun run gates` 全绿；不改版本号、teacher、`sag` 内核与工具行为。
