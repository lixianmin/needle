<!-- change-id: 12-27T08-34-webx-default-timeout-10s created: 2026-12-27T08:34:00.000+08:00 -->

# webx 缺省超时 5s → 10s

## 出处

人类 2026-12-27 指示：`packages/got/src/webx/http.ts` 里的默认超时 `DEFAULT_TIMEOUT_MS` 从 `5_000` 改到 `10_000`，作为兜底改高一些。

## 现状（已核）

- `packages/got/src/webx/http.ts:115-116`：`const DEFAULT_TIMEOUT_MS = 5_000;`，注释写「5 秒是本仓口径」。
- 同文件注释多处写「5 秒」（模块头、`WebRequest.signal`、`WebError.timeout`、stream 说明）。
- `packages/got/test/webx.test.ts`：`describe("超时：没传 signal 走缺省 5 秒...")`，并断言 `seen` 为 `[5_000, 5_000]`、`[5_000]` 等。

## 范围

1. `packages/got/src/webx/http.ts`：`DEFAULT_TIMEOUT_MS` 改为 `10_000`；相关注释里的「5 秒」同步改「10 秒」。
2. `packages/got/test/webx.test.ts`：断言与用例名里的 5 秒 / `5_000` 改 10 秒 / `10_000`；不删断言。
3. 重建 `packages/got/dist`；`bun run gates` 全绿（不改版本号、不改其它包与行为）。

## 验收

- `grep` `packages/got/src/webx/http.ts` 不再有 `5_000` / 「5 秒」；`DEFAULT_TIMEOUT_MS = 10_000`。
- `bun run gates` 全绿；不改版本号。

## 不做

- 不改调用方（`packages/ai` 的 15s 组合信号、providers 的 30s）；不改 `retry` 语义与其它 webx 行为。
