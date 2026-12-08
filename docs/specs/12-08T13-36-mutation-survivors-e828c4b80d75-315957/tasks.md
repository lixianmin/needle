# 变异存活处置：e828c4b80d75

- 关联 spec：docs/specs/12-08T13-36-mutation-survivors-e828c4b80d75-315957/spec.md

## 任务组 1：逐个存活文件补断言或豁免

- [ ] 1.1 `packages/honox/src/auth.ts:35`（该文件内 13 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.2 `packages/honox/src/config.ts:57`（该文件内 8 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.3 `packages/honox/src/excel.ts:86`（该文件内 28 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.4 `packages/honox/src/middleware.ts:38`（该文件内 7 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.5 `packages/honox/src/mongo.ts:33`（该文件内 1 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.6 `packages/honox/src/node.ts:34`（该文件内 5 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.7 `packages/honox/src/route.ts:44`（该文件内 2 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.8 `packages/logo/src/log-files.ts:14`（该文件内 72 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免
- [ ] 1.9 `packages/logo/src/logo.ts:205`（该文件内 4 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免

## 交付前

- [ ] `bun run gates` 全绿
