<!-- change-id: 12-28T12-57-mutation-survivors-f7ebdbb3dd06-ec9ae3 created: 2026-12-28T12:57:08.754+08:00 -->

# 变异没跑成：stryker 没有产出报告（日志 /Users/xmli/me/code/needle/reports/2026-12-28T12-57-08/stryker.log）

## 本轮

- base → head：（无） → f7ebdbb3dd06
- 分数：逐配置
  - stryker.conf.json 分数 n/a / 门槛 break 93.7 / 未过
  - stryker.got.conf.json 分数 n/a / 门槛 break 86.3 / 未过
  - stryker.logo.conf.json 分数 n/a / 门槛 break 85.5 / 未过
  - stryker.mutate.conf.json 分数 n/a / 门槛 break 0 / 未过
  - stryker.shell.conf.json 分数 n/a / 门槛 break 33.3 / 未过
- 结论：没跑成
- 报告：（未产生）（机器产物，不要整份读）

## 存活文件（0 个）

- （无存活突变体）

## 复现

```sh
bun run mutate
```

这条命令由编排者 / 人类执行：worker 面会被门禁拒（变异由 `merge` 的 kick 轮验证）。

## 判定口径

- 每份配置按自己的门槛 break 判定：任一份低于门槛、或没跑成就开这张单。
- 存活突变体逐条处置：补断言杀掉，或在原地写 `// Stryker disable next-line <Mutator>: <理由>` 豁免（禁止 `disable all`）。
- 这张单只补测试与豁免，不自动修、不自动关单。
