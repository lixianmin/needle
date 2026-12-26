<!-- change-id: 12-26T21-42-webx-signal-only created: 2026-12-26T21:42:00.000+08:00 -->

# webx 去掉公开的 `timeout` 参数：没传 `signal` 就用内部 `AbortSignal.timeout(5s)`

## 出处

人类 2026-12-26 指示：webx 不再用公开的 `timeout` 参数；调用方没带 abort 信号时，webx 自己声明一个
`AbortSignal.timeout(...)` 兜底；外部需要控制 abort / 自定义超时就自己传组合好的 `signal`。

## 现状（已核）

- `packages/got/src/webx/http.ts`：
  - `WebRequest` 有 `timeout?: number` 与 `signal?: AbortSignal`；
  - `run()` 里 `const timeoutMs = params.timeout ?? DEFAULT_TIMEOUT_MS;`，然后按 `params.signal` 是否为空决定：
    空则新建 `AbortController` 并按 `timeoutMs` 挂 `setTimeout`（`finally` 里 `clearTimeout`），非空则直接用调用方 signal；
  - `WebError.timeout` 由 `timedOutOf(error)` 判 `DOMException.name === "TimeoutError"`。
- `packages/got/test/webx.test.ts` 有若干 `{ timeout: n }` 用例、缺省 5s 用例、`请求结束就清掉计时器`、
  `stream 超时只覆盖响应头` 等用例。
- `packages/ai/src/agent-tools/lib/page.ts` 与 `lib/deepseek-search.ts`：调用 webx 时同时传了
  `timeout: FETCH_TIMEOUT_MS` 与组合好的 `signal`（`AbortSignal.timeout(15s)` 或 `AbortSignal.any([cancel, timeout])`），
  其中 `timeout` 那行现在已冗余。

## 范围

1. `packages/got/src/webx/http.ts`：
   - 从 `WebRequest` 删除 `timeout?: number`；更新模块注释与 `signal` 字段说明：
     - 没传 `signal`：每次尝试用 `AbortSignal.timeout(DEFAULT_TIMEOUT_MS)`（`DEFAULT_TIMEOUT_MS = 5_000`，每次尝试新建一个）；
     - 传了 `signal`：原样交给 `fetch`，webx 不挂任何计时器，取消与超时都由调用方负责（可用
       `AbortSignal.timeout` / `AbortSignal.any([...])` 组合）。
   - `run()`：删掉 `timeoutMs` 参数化与 `AbortController` / `setTimeout` / `clearTimeout` 逻辑；
     每次尝试 `const signal = params.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS);` 并传给 `fetch`。
   - `timeout` 识别沿用 `timedOutOf(error)`（`AbortSignal.timeout` 的 reason 也是 `DOMException("TimeoutError")`，
     仍会落 `error.timeout === true`）；`WebError.timeout` 字段保留。更新相关注释：
     - `stream`：超时现在由挂在 fetch 上的信号决定，超过 5s（或调用方信号到点）也会中止后续 body 读取
       （不再只是「覆盖到响应头」）；
     - 调用方 signal 若以 `TimeoutError` 原因中止，也会标 `timeout: true`；其它原因不标。
   - `webx.ts` / `index.ts` 的类型随 `WebRequest` 自动去掉 `timeout`，导出不变。
2. `packages/ai/src/agent-tools/lib/page.ts`、`lib/deepseek-search.ts`：
   - 删掉 `timeout: FETCH_TIMEOUT_MS` 这行冗余参数；保留外部组合信号（cancel 缺省用 `AbortSignal.timeout(FETCH_TIMEOUT_MS)`，
     有 cancel 用 `AbortSignal.any([cancel, AbortSignal.timeout(FETCH_TIMEOUT_MS)])`）；核对注释准确。
3. 测试：
   - `packages/got/test/webx.test.ts`：删掉所有 `{ timeout: n }` 用法；改写超时相关用例以适配新契约：
     - 没传 `signal` 时调用方拿到超时失败（`error.timeout === true`）或断言 fetch 收到的 `signal` 是缺省超时信号；
     - 传了 `signal` 时 fetch 收到原 signal、webx 不另挂计时器；
     - `AbortSignal.timeout` / `AbortSignal.any` 组合信号到点时落 `error.timeout === true`；非 TimeoutError 的 abort 不标 `timeout`；
     - 重试用例保持；如测缺省 5s/清计时器，按新实现（`AbortSignal.timeout`）改写或删除不再成立的断言；
     - `stream` 的超时语义用例按「同一条 signal 也会中止读 body」更新。
   - `packages/ai` 侧测试按需更新（`timeout` 参数断言等）；保持 `fetchPage` / `searchWeb` 的 15s 超时与取消仍生效。
   - 重建 `packages/got/dist` 与 `packages/ai/dist`；`bun run gates` 全绿（覆盖率 ≥90%）。

## 验收

- `WebRequest` / `WebPostRequest` / `WebStreamRequest` 不再有 `timeout` 字段；`grep -rn "timeout:" packages/got/src/webx` 不再有请求参数用法。
- 没传 `signal`：webx 用内部 `AbortSignal.timeout(5000)`；传了 `signal`：原样使用、webx 不挂计时器。
- `page.ts` / `deepseek-search.ts` 不再传 `timeout:`，15s 超时与外部取消仍生效。
- `bun run gates` 全绿；不改版本号、不改 teacher 仓、不改 `src/sag` 内核与工具行为。

## 不做

- 不改 `retry` 语义（`retry` 次数、可重试状态集、每次尝试重新取 signal）。
- 不改 `WebError.timeout` 字段名；不改 `webx` 的 `get` / `post` / `stream` 方法与 schema 校验。
- 不改 teacher 仓代码。
