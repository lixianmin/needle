## 任务组 1

- [ ] 1.1 guard-stall 测试隔离：真实看护以独立进程组启动，`ps` 只暴露测试自身进程树；保留断言语义。
- [ ] 1.2 `guard-main.ts` 生产护栏：`sendGroup` 拒绝 `pgid <= 1`，`send` 拒绝 `pid <= 1`；补测试。
- [ ] 1.3 复核其它真看护测试的隔离面。

## 交付前

- [ ] `bun run gates` 全绿。
- [ ] 不改 `stryker.mutate.conf.json`、不改版本号。
