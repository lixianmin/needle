# 任务：kick 与起它的会话脱钩

- 关联 spec：docs/specs/12-11T10-16-mutate-kick-self-detach/spec.md

## 任务组 1：自我脱钩

- [ ] 1.1 先写失败用例：env 带 `NEEDLE_MUTATE_KICK_CHILD=1` → 判定不二次 spawn；不带 → 判定要 spawn
- [ ] 1.2 `scripts/mutate-kick.ts` 实现：无标记 → `spawn(execPath, [脚本, ...argv], { detached: true, stdio: "ignore" })` 后退出 0；有标记 → 跑 `cli(makeHost(), ["kick"])`
- [ ] 1.3 注释写清：为什么必须脱钩（merge 收尾 TERM 整组，stryker.mutate 总被砍在变异阶段）

## 任务组 2：验证

- [ ] 2.1 手动前台跑一次：起它的 shell 退出后看护者仍活着（`ps` + 锁）
- [ ] 2.2 后台跑一次：`stryker.mutate.conf.json` 不再 4 秒被打断（截图或日志时间线进 worklog）

## 交付前

- [ ] `bun run gates` 全绿
- [ ] 不动版本号、stryker 配置、foreman
