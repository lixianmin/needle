# 变异存活处置：d28086c3f27a

- 关联 spec：docs/specs/12-16T22-48-mutation-survivors-d28086c3f27a-c0c165/spec.md

## 任务组 1：逐个存活文件补断言或豁免

- [ ] 1.1 `packages/honox/src/auth.ts:36`（该文件内 13 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.2 `packages/honox/src/config.ts:57`（该文件内 8 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.3 `packages/honox/src/excel.ts:86`（该文件内 28 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.4 `packages/honox/src/middleware.ts:39`（该文件内 6 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.5 `packages/honox/src/mongo.ts:33`（该文件内 1 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.6 `packages/honox/src/node.ts:34`（该文件内 5 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.7 `packages/honox/src/parse.ts:49`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.8 `packages/honox/src/route.ts:44`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.9 `packages/got/src/id.ts:81`（该文件内 23 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.10 `packages/logo/src/log-files.ts:14`（该文件内 72 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.11 `packages/logo/src/logo.ts:205`（该文件内 4 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.12 `packages/shell/src/auth.ts:3`（该文件内 32 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.13 `packages/shell/src/authenticate.ts:27`（该文件内 4 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.14 `packages/shell/src/builtins.ts:26`（该文件内 80 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.15 `packages/shell/src/commands.ts:10`（该文件内 3 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.16 `packages/shell/src/exec.ts:17`（该文件内 15 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.17 `packages/shell/src/index.ts:42`（该文件内 33 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.18 `packages/shell/src/metrics.ts:44`（该文件内 9 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.19 `packages/shell/src/node.ts:28`（该文件内 148 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.20 `packages/shell/src/page.ts:18`（该文件内 11 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.21 `packages/shell/src/router.ts:35`（该文件内 100 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.22 `packages/shell/src/source.ts:19`（该文件内 154 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.23 `packages/shell/src/sse.ts:46`（该文件内 151 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.24 `packages/shell/src/table.ts:28`（该文件内 13 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.25 `packages/shell/src/web/body.ts:10`（该文件内 34 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免

## 交付前

- [ ] `bun run gates` 全绿
