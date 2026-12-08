# 12-08T21-39-mutate-concurrency-cap 任务清单

## 任务组 1

- [ ] 1.1 `stryker.got.conf.json` / `stryker.shell.conf.json` / `stryker.mutate.conf.json` 的 `concurrency` 4 → 2，
      每份加 `_comment` 说明受 guard 8192 MB RSS 约束

## 交付前

- [ ] 三份配置 JSON 被 Stryker 接受（dry run 不报未知键）
- [ ] `bun run gates` 绿
