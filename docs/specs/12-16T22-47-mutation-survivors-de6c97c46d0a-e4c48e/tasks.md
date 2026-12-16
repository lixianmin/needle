# 变异存活处置：de6c97c46d0a

- 关联 spec：docs/specs/12-16T22-47-mutation-survivors-de6c97c46d0a-e4c48e/spec.md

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

## 交付前

- [ ] `bun run gates` 全绿
