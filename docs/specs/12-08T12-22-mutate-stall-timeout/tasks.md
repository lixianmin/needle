# 12-08T12-22-mutate-stall-timeout 任务清单

## 任务组 1

- [ ] 1.1 guard 增加无进展超时（`--stall-ms`，默认 20 分钟，0 关闭）：有新输出即重置计时，超时杀整棵进程树
      并退出非零；`kick.log` / `watchdog.log` 留原因
- [ ] 1.2 三条用例：持续输出不触发、超时杀树返回非零、`stallMs=0` 不触发；并反证（删掉判据时变红）

## 交付前

- [ ] 手工验证：`sleep 3600` 在 `--stall-ms 2000` 下 2 秒被杀且留日志
- [ ] `bun run gates` 绿
- [ ] `packages/mutate` 行覆盖 ≥ 98.2%
