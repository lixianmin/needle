# 12-10T11-20-honox-access-dedupe 任务清单

## 任务组 1

- [ ] 1.1 `HonoxEnv` 加 `accessLogged` 标记；门禁 401、notFound 404、shell 404 三处置位
- [ ] 1.2 `createFallbackLog` 的 4xx 分支改查标记，删掉按状态码的近似的判断
- [ ] 1.3 四条用例：业务 404 一条 warn、业务 401 一条 warn、门禁 401 一条、notFound 404 一条

## 交付前

- [ ] 「业务抛 404」在现有实现下会红（反证）
- [ ] `bun run gates` 绿
- [ ] `packages/honox` 行覆盖 ≥ 99.4%
