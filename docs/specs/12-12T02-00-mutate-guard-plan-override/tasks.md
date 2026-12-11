# 任务：guard 门限可配

- 关联 spec：docs/specs/12-12T02-00-mutate-guard-plan-override/spec.md

## 任务组 1：覆盖口

- [ ] 1.1 先写失败用例：不传 `guardPlan` → `--rss-mb 8192`、`--stall-ms 1200000`
- [ ] 1.2 先写失败用例：传 `rssMb` / `stallMs` → `guardArgv` 收到新值
- [ ] 1.3 先写失败用例：非法值（0 / -1 / 非数字）→ 抛，消息含字段名
- [ ] 1.4 `Host` 加可选 `guardPlan`，`runStryker` 合成到 `STRYKER_GUARD_PLAN` 之上

## 任务组 2：宿主装配

- [ ] 2.1 `scripts/mutate-host.ts` 读 `NEEDLE_MUTATE_RSS_MB` / `NEEDLE_MUTATE_STALL_MS`，未设不传
- [ ] 2.2 三支用例：未设 / 合法 / 非法
- [ ] 2.3 worklog 写清变量名、单位、缺省值，teacher 侧可照抄

## 交付前

- [ ] `bun run gates` 全绿
- [ ] 不动版本号、不改缺省值、不改判定口径、不动 foreman
