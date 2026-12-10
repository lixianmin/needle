# 12-09T16-40-honox-access-log-msg 任务清单

## 任务组 1

- [ ] 1.1 `createFallbackLog`：4xx 的 `RequestError` 不再静默，改记 `warn` + `msg: "http.access"`；
      5xx 保持 `error` 并补 `msg`
- [ ] 1.2 `notFound`、shell 404、401 三处补 `msg: "http.access"`（级别不变）
- [ ] 1.3 用例：4xx 一条 warn、5xx 一条 error、401/404 仍各一条

## 交付前

- [ ] `bun run gates` 绿
- [ ] `packages/honox` 行覆盖不低于现状

## 尾巴

- （defer，自动结转）1. out-of-spec / DESIGN: `packages/honox/src/middleware.ts:93-99` — 4xx 去重按响应 `status` 判，业务路由主动抛 `RequestError(404, …)`（如「查不到该记录」）或 `RequestError(401, …)`（如业务侧附加鉴权）时，门禁 / `notFound` / shell 都没记过这一行，这里却把唯一一行也吞掉，正好回到本单要修的「4xx 一条日志都没有」。修法：去重改按「是否已由门禁 / notFound / shell 记过」判（命中处 `ctx.set` 一个已记标记，兜底层只查它），不要用状态码近似，接手：12-09T16-40-honox-access-log-msg（spec.md §4 同步改口径，另开小单）。（出处 HEAD 9160059）
