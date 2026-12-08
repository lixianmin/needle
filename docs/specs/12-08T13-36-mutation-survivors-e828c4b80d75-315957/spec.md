<!-- change-id: 12-08T13-36-mutation-survivors-e828c4b80d75-315957 created: 2026-12-08T13:36:55.986+08:00 -->

# 变异没跑成：stryker 没有产出报告（日志 /Users/xmli/me/code/needle/reports/2026-12-08T13-27-47/stryker.log）

## 本轮

- base → head：（无） → e828c4b80d75
- 分数：逐配置
  - stryker.conf.json 分数 93.86% / 门槛 break 93.7 / 通过
  - stryker.got.conf.json 分数 n/a / 门槛 break 79.3 / 未过
  - stryker.logo.conf.json 分数 93.24% / 门槛 break 85.5 / 通过
  - stryker.mutate.conf.json 分数 n/a / 门槛 break 0 / 未过
  - stryker.shell.conf.json 分数 n/a / 门槛 break 63.4 / 未过
- 结论：没跑成
- 报告：（未产生）（机器产物，不要整份读）

## 存活文件（9 个）

- `packages/honox/src/auth.ts:35`（该文件内 13 个突变体存活）
- `packages/honox/src/config.ts:57`（该文件内 8 个突变体存活）
- `packages/honox/src/excel.ts:86`（该文件内 28 个突变体存活）
- `packages/honox/src/middleware.ts:38`（该文件内 7 个突变体存活）
- `packages/honox/src/mongo.ts:33`（该文件内 1 个突变体存活）
- `packages/honox/src/node.ts:34`（该文件内 5 个突变体存活）
- `packages/honox/src/route.ts:44`（该文件内 2 个突变体存活）
- `packages/logo/src/log-files.ts:14`（该文件内 72 个突变体存活）
- `packages/logo/src/logo.ts:205`（该文件内 4 个突变体存活）

## 复现

```sh
bun run mutate
```

这条命令由编排者 / 人类执行：worker 面会被门禁拒（变异由 `merge` 的 kick 轮验证）。

## 判定口径

- 每份配置按自己的门槛 break 判定：任一份低于门槛、或没跑成就开这张单。
- 存活突变体逐条处置：补断言杀掉，或在原地写 `// Stryker disable next-line <Mutator>: <理由>` 豁免（禁止 `disable all`）。
- 这张单只补测试与豁免，不自动修、不自动关单。
