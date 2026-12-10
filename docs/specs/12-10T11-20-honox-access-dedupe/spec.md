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

## 范围（2026-12-10 评审后更正）

0. **原先「加 `accessLogged` 标记」的方案作废。** 唯一的读取点在 `createFallbackLog` 的
   `ctx.error !== undefined` 4xx 分支里，而三处置位路径（门禁 401、`notFound` 404、shell 404）
   **都不写 `ctx.error`**，永远到不了那分支——标记恒为 `undefined`，`ctx.set` 是没人读的死写入。
   真正的去重本来就来自「无 `ctx.error` 的 4xx 不进那条分支」，不需要额外标记。

1. **删掉标记方案**：`types.ts` 的 `accessLogged` 字段与三处 `ctx.set` 全部移除。
2. **`createFallbackLog` 的 4xx 分支直接记 warn**：去掉按 `status === 401 || 404` 的近似判断，
   也去掉标记判断；进到这条分支就是「带 `ctx.error` 的 4xx」，业务自己抛的 401/404 自然被记上，
   门禁 / notFound / shell 的 401/404 本来就不带 `ctx.error`，不会被重复记。
3. **注释同步**：`middleware.ts` 慢请求那段写「401 / 404 已经由门禁 / notFound 记过一行」的旧口径，
   改成按「是否带 `ctx.error`」解释；测试里关于「标记置位」的那段注释删掉。
4. **用例**：业务抛 `RequestError(404)` → 一条 warn；业务抛 `RequestError(401)` → 一条 warn；
   门禁 401 → 一条；notFound 404 → 一条。前两条在现有实现下必须红。


## 不在范围

- 不改 `msg` 的传参方式（必须是字符串参数，`@needle/logo` 会把对象里的 `msg` 当信封字段丢掉）。
- 不改认证语义、响应体、状态码。
- 不改 5xx 路径（它本来就一定记一条）。

## 验收

1. 四条用例（见范围 3），其中「业务抛 404」在现有实现下必须红。
2. 现有用例全绿，`bun run gates` 绿。
3. `packages/honox` 行覆盖不低于现状（99.40%）。
