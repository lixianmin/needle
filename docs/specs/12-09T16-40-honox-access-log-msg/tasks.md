# 12-09T16-40-honox-access-log-msg 任务清单

## 任务组 1

- [ ] 1.1 `createFallbackLog`：4xx 的 `RequestError` 不再静默，改记 `warn` + `msg: "http.access"`；
      5xx 保持 `error` 并补 `msg`
- [ ] 1.2 `notFound`、shell 404、401 三处补 `msg: "http.access"`（级别不变）
- [ ] 1.3 用例：4xx 一条 warn、5xx 一条 error、401/404 仍各一条

## 交付前

- [ ] `bun run gates` 绿
- [ ] `packages/honox` 行覆盖不低于现状
