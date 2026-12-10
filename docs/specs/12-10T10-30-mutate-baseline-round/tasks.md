# 12-10T10-30-mutate-baseline-round 任务清单

## 任务组 1

- [ ] 1.1 `stryker.shell.conf.json` 的 `mutate` 加 `!packages/shell/src/ui/**` 与 `!packages/shell/src/web/**`，
      注释写明依据（AGENTS §11.2.6 渲染胶水不进 mutate）

## 任务组 2

- [ ] 2.1 逐配置实测（编排面执行）：五份配置的变异体数 / 耗时 / 峰值 RSS / 分数，写进 worklog 表格
- [ ] 2.2 按实测重定 `stryker.shell.conf.json` 的 thresholds（只涨不跌；下调需写明范围变了）
- [ ] 2.3 `stryker.mutate.conf.json` 若超 90 分钟，给出收窄建议

## 交付前

- [ ] 一整轮 `bun run mutate` 五份配置都出报告
- [ ] `mutation.base.p-3ea47dxr` 推进到当前 HEAD
- [ ] `bun run gates` 绿
