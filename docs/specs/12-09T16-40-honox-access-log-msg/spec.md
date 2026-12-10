<!-- change-id: 12-09T16-40-honox-access-log-msg created: 2026-12-09T16:40:00.000+08:00 -->

# honox 的访问日志统一成 `msg: "http.access"`，4xx 不再静默

## 背景

teacher 仓（`/Users/xmli/me/code/teacher`）按行解析 `logs/*.log` 的工具发现：`@needle/honox` 写出的访问日志行
形状是 `{"rid":…,"path":…,"status":…}`，**没有 `msg`**；而 4xx 响应（`tts` 那类）**一条日志都没有**。
解析器只能为这种形状单开分支。材料与位置由 teacher 的编排会话给出，本单整体归本仓修。

代码确认（2026-12-09 读 `packages/honox/src/`）：

- `middleware.ts:87` —— `if (isRequestError(ctx.error) && ctx.error.status < 500) { return; }`：
  `RequestError` 的 4xx 直接 return，这次请求只剩 `onError` 映射出的响应，**没有任何日志行**。
- `middleware.ts:92-97` —— 5xx / 非 RequestError 4xx 走 `logger.error` / `logger.warn`，但不带 `msg`。
- `index.ts:107`、`index.ts:145` —— `notFound` 与 shell 的 404 用 `logger.info`，不带 `msg`。
- `auth.ts:139` —— 401 用 `logger.warn`，不带 `msg`。

## 范围

1. **统一带 `msg`**：上述四处访问日志都加 `msg: "http.access"`，保留现有键（`rid` / `path` / `status`，
   以及各自的 `durationMs` / `uid` / `authError`）。不改键名、不改值。
2. **4xx 至少落一条**：`createFallbackLog` 对 `RequestError` 且 `status < 500` 的早退改为
   `logger.warn({ msg: "http.access", ...base(), status, durationMs, uid })`（不带 error 参数——
   这类是客户端输入问题，不需要栈）。
3. **级别按状态码**：`status >= 500` → `error`；`status >= 400` → `warn`；`notFound` / shell 的 404
   保持 `info`（现状就是 info，不改成 warn）——但**也要带 `msg`**。
4. **去重**：401（`auth.ts`）与 404（`index.ts` notFound / shell）各自已经记过一行，
   `createFallbackLog` 不得再补一条；现有「`status !== 401 && status !== 404`」的慢请求条件保持。
   4xx 的新增那条只针对「除 401/404 以外、此前完全没记过的」响应。

## 不在范围

- 不改认证语义、指纹、token 解析。
- 不新增依赖。
- 不改 `@needle/logo` 的行格式（`日期T时间 [级别] {json}`）。
- 不动 teacher 仓（那边只需要升级 honox 版本）。

## 验收

1. 新用例（`packages/honox/test/middleware.test.ts`）：
   - 4xx（`RequestError(400, …)`）跑完一个请求，日志里**恰好一条** `msg: "http.access"`、级别 `warn`、`status` 正确；
   - 5xx 跑完一个请求，恰好一条 `msg: "http.access"`、级别 `error`；
   - 401 与 404 仍各只有一条（不因本单变成两条）。
2. 现有用例全绿，`bun run gates` 绿。
3. `packages/honox` 行覆盖不低于现状。
