# 变异存活处置：2a8eaa8c4e31

- 关联 spec：docs/specs/12-28T21-35-mutation-survivors-2a8eaa8c4e31-2ff2a3/spec.md

## 任务组 1：逐个存活文件补断言或豁免

- [ ] 1.1 `packages/honox/src/auth.ts:40`（该文件内 9 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.2 `packages/honox/src/config.ts:57`（该文件内 6 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.3 `packages/honox/src/excel.ts:43`（该文件内 20 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.4 `packages/honox/src/middleware.ts:40`（该文件内 6 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.5 `packages/honox/src/mongo.ts:23`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.6 `packages/honox/src/node.ts:42`（该文件内 3 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.7 `packages/honox/src/parse.ts:50`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.8 `packages/honox/src/route.ts:45`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.9 `packages/logo/src/log-files.ts:14`（该文件内 60 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.10 `packages/logo/src/logo.ts:331`（该文件内 1 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.11 `packages/mutate/src/bin.ts:14`（该文件内 8 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.12 `packages/mutate/src/change-id.ts:15`（该文件内 10 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.13 `packages/mutate/src/cli.ts:17`（该文件内 20 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.14 `packages/mutate/src/diff.ts:34`（该文件内 12 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.15 `packages/mutate/src/gate-log-files.ts:70`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.16 `packages/mutate/src/guard-main.ts:54`（该文件内 160 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.17 `packages/mutate/src/guard.ts:15`（该文件内 1 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.18 `packages/mutate/src/heartbeat.ts:17`（该文件内 1 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.19 `packages/mutate/src/host.ts:51`（该文件内 4 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.20 `packages/mutate/src/inplace-heal.ts:30`（该文件内 40 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.21 `packages/mutate/src/kick.ts:80`（该文件内 136 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.22 `packages/mutate/src/lock.ts:79`（该文件内 94 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.23 `packages/mutate/src/mutate-args.ts:44`（该文件内 3 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.24 `packages/mutate/src/mutate-lease.ts:41`（该文件内 5 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.25 `packages/mutate/src/mutation-diff.ts:22`（该文件内 3 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.26 `packages/mutate/src/mutation-log-digest.ts:36`（该文件内 11 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.27 `packages/mutate/src/mutation-report.ts:52`（该文件内 11 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.28 `packages/mutate/src/mutation-summary.ts:91`（该文件内 36 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.29 `packages/mutate/src/mutation-ticket.ts:131`（该文件内 50 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.30 `packages/mutate/src/pending.ts:53`（该文件内 5 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.31 `packages/mutate/src/run.ts:74`（该文件内 142 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.32 `packages/mutate/src/tickets.ts:119`（该文件内 17 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.33 `packages/mutate/src/watchdog.ts:433`（该文件内 1 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.34 `packages/shell/src/auth.ts:3`（该文件内 22 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.35 `packages/shell/src/authenticate.ts:27`（该文件内 4 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.36 `packages/shell/src/builtins.ts:27`（该文件内 79 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.37 `packages/shell/src/commands.ts:10`（该文件内 1 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.38 `packages/shell/src/exec.ts:18`（该文件内 11 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.39 `packages/shell/src/index.ts:88`（该文件内 29 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.40 `packages/shell/src/metrics.ts:44`（该文件内 9 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.41 `packages/shell/src/node.ts:41`（该文件内 139 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.42 `packages/shell/src/page.ts:18`（该文件内 11 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.43 `packages/shell/src/router.ts:36`（该文件内 89 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.44 `packages/shell/src/source.ts:20`（该文件内 141 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.45 `packages/shell/src/sse.ts:75`（该文件内 136 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.46 `packages/shell/src/table.ts:28`（该文件内 13 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.47 `packages/shell/src/web/body.ts:10`（该文件内 34 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免

## 交付前

- [ ] `bun run gates` 全绿
