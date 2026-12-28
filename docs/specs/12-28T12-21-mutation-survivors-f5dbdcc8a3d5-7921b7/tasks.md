# 变异存活处置：f5dbdcc8a3d5

- 关联 spec：docs/specs/12-28T12-21-mutation-survivors-f5dbdcc8a3d5-7921b7/spec.md

## 任务组 1：逐个存活文件补断言或豁免

- [ ] 1.1 `packages/honox/src/auth.ts:37`（该文件内 13 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.2 `packages/honox/src/config.ts:57`（该文件内 8 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.3 `packages/honox/src/excel.ts:43`（该文件内 30 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.4 `packages/honox/src/index.ts:84`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.5 `packages/honox/src/middleware.ts:40`（该文件内 6 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.6 `packages/honox/src/mongo.ts:23`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.7 `packages/honox/src/node.ts:36`（该文件内 4 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.8 `packages/honox/src/parse.ts:50`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.9 `packages/honox/src/route.ts:45`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.10 `packages/logo/src/log-files.ts:14`（该文件内 72 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.11 `packages/logo/src/logo.ts:282`（该文件内 4 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.12 `packages/shell/src/auth.ts:3`（该文件内 31 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.13 `packages/shell/src/authenticate.ts:27`（该文件内 4 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.14 `packages/shell/src/builtins.ts:27`（该文件内 80 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.15 `packages/shell/src/commands.ts:10`（该文件内 3 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.16 `packages/shell/src/exec.ts:17`（该文件内 12 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.17 `packages/shell/src/index.ts:87`（该文件内 28 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.18 `packages/shell/src/metrics.ts:44`（该文件内 9 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.19 `packages/shell/src/node.ts:41`（该文件内 139 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.20 `packages/shell/src/page.ts:18`（该文件内 11 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.21 `packages/shell/src/router.ts:36`（该文件内 93 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.22 `packages/shell/src/source.ts:20`（该文件内 141 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.23 `packages/shell/src/sse.ts:75`（该文件内 149 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.24 `packages/shell/src/table.ts:28`（该文件内 13 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.25 `packages/shell/src/web/body.ts:10`（该文件内 34 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免

## 交付前

- [ ] `bun run gates` 全绿
