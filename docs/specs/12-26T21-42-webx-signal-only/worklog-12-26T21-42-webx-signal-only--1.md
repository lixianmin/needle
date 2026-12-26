# worklog：12-26T21-42-webx-signal-only / 1

## 第 1 轮

### 本轮做了什么

按 spec 与 tasks 1.1–1.3 完成：

1. `packages/got/src/webx/http.ts`：`WebRequest` 删除 `timeout?: number`；`run()` 删除
   `timeoutMs` / `AbortController` / `setTimeout` / `clearTimeout`，每次尝试用
   `const signal = params.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS)` 并传给 `fetch`；
   更新模块注释、`signal` 字段说明、`WebError.timeout` 说明、`timedOutOf` 说明与 `stream` 超时语义说明
   （缺省 5 秒或调用方信号到点后，同一条信号也会中止后续读 `body`）。
2. `packages/ai/src/agent-tools/lib/page.ts` 与 `lib/deepseek-search.ts`：删除冗余的
   `timeout: FETCH_TIMEOUT_MS`，保留外部组合信号（无 cancel 用 `AbortSignal.timeout(FETCH_TIMEOUT_MS)`，
   有 cancel 用 `AbortSignal.any([cancel, AbortSignal.timeout(FETCH_TIMEOUT_MS)])`）。
3. `packages/ai/src/providers/system-one.ts`：`webx.post` 的 `timeout: timeoutMs` 改为
   `signal: AbortSignal.timeout(timeoutMs)`，保持每次尝试按 `min(客户端超时, 剩余时间)` 超时的原行为。
4. 更新 `packages/got/test/webx.test.ts`：删除全部 `{ timeout: n }` 用例，改写缺省 5 秒超时
   （每次尝试新建信号）、传入 signal 原样使用且不另挂超时、`AbortSignal.timeout` / `AbortSignal.any`
   组合信号、非 TimeoutError 中止不标 `timeout`、`stream` 超时也中止读 `body` 等用例；
   更新 `packages/ai/test/siliconflow.test.ts` 的 `deadlineAt` 用例，改为记录 `AbortSignal.timeout` 入参。
5. 重建 `packages/got/dist` 与 `packages/ai/dist`。

### 关键判断与理由

1. **`system-one.ts` 必须一起改。** 删除 `WebRequest.timeout` 后该调用点无法通过类型检查；改成
   `signal: AbortSignal.timeout(timeoutMs)` 保留原有单次尝试超时与 `error.timeout` 判定，不改重试与工具行为。
2. **`stream` 超时语义按新实现更新。** 不再有请求结束即清理的计时器；缺省 `AbortSignal.timeout(5000)`
   或调用方信号挂在 `fetch` 上，到点后同一条信号也会中止后续读 `body`，测试用可中止的 `ReadableStream`
   钉住这一点。
3. **测试用短时钟替换 `AbortSignal.timeout` 并记录原入参。** 断言缺省传 `5000`、每次重试新建信号、
   传入 signal 时一次都不调用 `AbortSignal.timeout`，不真等 5 秒。

### 没做成的事与原因

- 没跑任何变异命令（`mutate*` / `stryker` 不在 worker 工具面，交由 `merge` 的 kick 轮验证）。
- 没改 `tasks.md`、版本号、teacher 仓、`sag` 内核与工具参数 schema。

### 门禁与测试结果

- `bun run test packages/got/test/webx.test.ts packages/ai/test/fetch.test.ts packages/ai/test/siliconflow.test.ts packages/ai/test/opencode.test.ts` → 129 pass / 0 fail，退出码 0。
- `bun run build:got && bun run build:ai` → 退出码 0。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run gates:fast` → 1515 pass / 0 fail，退出码 0。
- `bun run coverage` → 1515 pass / 0 fail，退出码 0；`packages/ai` 98.96%、`packages/got` 94.81%，其余包均 ≥ 90%。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1515 pass / 0 fail，退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。
