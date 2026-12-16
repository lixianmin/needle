<!-- change-id: 12-16T22-48-mutation-survivors-d28086c3f27a-c0c165 created: 2026-12-16T22:48:34.177+08:00 -->

# 变异没跑成：stryker 没有产出报告（日志 /Users/xmli/me/code/needle/reports/2026-12-16T22-47-59/stryker.log）

## 本轮

- base → head：（无） → d28086c3f27a
- 分数：逐配置
  - stryker.conf.json 分数 93.94% / 门槛 break 93.7 / 通过
  - stryker.got.conf.json 分数 86.63% / 门槛 break 86.3 / 通过
  - stryker.logo.conf.json 分数 93.24% / 门槛 break 85.5 / 通过
  - stryker.mutate.conf.json 分数 n/a / 门槛 break 0 / 未过
  - stryker.shell.conf.json 分数 33.64% / 门槛 break 63.4 / 未过
- 结论：没跑成
- 报告：（未产生）（机器产物，不要整份读）

## 存活文件（25 个）

- `packages/honox/src/auth.ts:36`（该文件内 13 个突变体存活）
- `packages/honox/src/config.ts:57`（该文件内 8 个突变体存活）
- `packages/honox/src/excel.ts:86`（该文件内 28 个突变体存活）
- `packages/honox/src/middleware.ts:39`（该文件内 6 个突变体存活）
- `packages/honox/src/mongo.ts:33`（该文件内 1 个突变体存活）
- `packages/honox/src/node.ts:34`（该文件内 5 个突变体存活）
- `packages/honox/src/parse.ts:49`（该文件内 2 个突变体存活）
- `packages/honox/src/route.ts:44`（该文件内 2 个突变体存活）
- `packages/got/src/id.ts:81`（该文件内 23 个突变体存活）
- `packages/logo/src/log-files.ts:14`（该文件内 72 个突变体存活）
- `packages/logo/src/logo.ts:205`（该文件内 4 个突变体存活）
- `packages/shell/src/auth.ts:3`（该文件内 32 个突变体存活）
- `packages/shell/src/authenticate.ts:27`（该文件内 4 个突变体存活）
- `packages/shell/src/builtins.ts:26`（该文件内 80 个突变体存活）
- `packages/shell/src/commands.ts:10`（该文件内 3 个突变体存活）
- `packages/shell/src/exec.ts:17`（该文件内 15 个突变体存活）
- `packages/shell/src/index.ts:42`（该文件内 33 个突变体存活）
- `packages/shell/src/metrics.ts:44`（该文件内 9 个突变体存活）
- `packages/shell/src/node.ts:28`（该文件内 148 个突变体存活）
- `packages/shell/src/page.ts:18`（该文件内 11 个突变体存活）
- `packages/shell/src/router.ts:35`（该文件内 100 个突变体存活）
- `packages/shell/src/source.ts:19`（该文件内 154 个突变体存活）
- `packages/shell/src/sse.ts:46`（该文件内 151 个突变体存活）
- `packages/shell/src/table.ts:28`（该文件内 13 个突变体存活）
- `packages/shell/src/web/body.ts:10`（该文件内 34 个突变体存活）

## 复现

```sh
bun run mutate
```

这条命令由编排者 / 人类执行：worker 面会被门禁拒（变异由 `merge` 的 kick 轮验证）。

## 判定口径

- 每份配置按自己的门槛 break 判定：任一份低于门槛、或没跑成就开这张单。
- 存活突变体逐条处置：补断言杀掉，或在原地写 `// Stryker disable next-line <Mutator>: <理由>` 豁免（禁止 `disable all`）。
- 这张单只补测试与豁免，不自动修、不自动关单。
