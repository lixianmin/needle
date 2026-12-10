<!-- change-id: 12-10T11-20-honox-access-dedupe created: 2026-12-10T11:20:00.000+08:00 -->

# honox 4xx 去重改成「已记过」标记

## 背景

`12-09T16-40-honox-access-log-msg` 让 4xx 不再静默，但去重用的是**响应状态码**：

```ts
// packages/honox/src/middleware.ts 附近
if (status === 401 || status === 404) { return; }   // 认为门禁 / notFound 已经记过
```

问题：业务路由自己抛 `RequestError(404, "查不到该记录")` 或 `RequestError(401, …)` 时，
门禁、`notFound`、shell 都没记过这一行，兜底层却按状态码把它吞掉——正好回到「4xx 一条日志都没有」，
只是从「全部 4xx」缩到「业务主动抛的 401/404」。评审把这条列为 defer，本单承接。

## 范围

1. **加「已记过」标记**：在 `HonoxEnv` 的 Variables 里加一个布尔标记（名字如 `accessLogged`）。
   三处「已经记过」的地方各 `ctx.set("accessLogged", true)`：
   - `auth.ts` 的 401（门禁拦下）；
   - `index.ts` 的 `notFound` 404；
   - `index.ts` 的 shell 子树 404。
2. **兜底层改查标记**：`createFallbackLog` 的 4xx 分支改成「标记为真就不记，否则记一条 warn」，
   删掉按 `status === 401 || 404` 的近似判断。慢请求那条条件保持现状（它防的是同一请求两条慢日志）。
3. **用例**：
   - 业务路由抛 `RequestError(404)`：恰好一条 `msg: "http.access"`、级别 `warn`；
   - 业务路由抛 `RequestError(401)`：恰好一条 warn；
   - 门禁 401：仍只有一条（标记生效，兜底层不补）；
   - notFound 404：仍只有一条。

## 不在范围

- 不改 `msg` 的传参方式（必须是字符串参数，`@needle/logo` 会把对象里的 `msg` 当信封字段丢掉）。
- 不改认证语义、响应体、状态码。
- 不改 5xx 路径（它本来就一定记一条）。

## 验收

1. 四条用例（见范围 3），其中「业务抛 404」在现有实现下必须红。
2. 现有用例全绿，`bun run gates` 绿。
3. `packages/honox` 行覆盖不低于现状（99.40%）。
