# 12-08T08-00-mutate-test-isolation 任务清单

## 任务组 1

- [ ] 1.1 把 `paseo send` 生产口子从 `kickMain` / `runRound` 的默认路径摘掉（缺注入时只落日志），
      生产入口 `cli.ts` 显式传入；补一条「外发次数为 0」的用例并反证它会红

## 交付前

- [ ] `bun run gates` 绿
- [ ] `packages/mutate` 行覆盖 ≥ 98%
- [ ] 反证：恢复默认生产口子时新用例变红
