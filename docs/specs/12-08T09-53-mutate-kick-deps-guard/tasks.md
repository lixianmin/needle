# 12-08T09-53-mutate-kick-deps-guard 任务清单

## 任务组 1

- [ ] 1.1 装配提成 `kickDepsOf(host)` 并在 `bin.ts` 使用；补「会写 spec / 会开单 / 会发通知」的用例并反证；
      顺手修 `specDirsOf()` 恒真快照与两处 `rmSync` 未进 `finally`

## 交付前

- [ ] `bun run gates` 绿
- [ ] `packages/mutate` 行覆盖 ≥ 98.2%
- [ ] 反证：`ticket` 换成 log-only 时新用例变红
