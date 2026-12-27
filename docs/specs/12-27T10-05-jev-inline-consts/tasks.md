## 任务组 1

- [ ] 1.1 `providers/jev.ts` 删除 6 个顶层常量，把值内联到 `createSiliconflowJevProvider()` 与 `jevModelOf()`；导出只保留 `createSiliconflowJevProvider` / `createJevModels` / `jevModelOf` / `jevKindOf` / `JevProviderKind`。
- [ ] 1.2 更新 providers/index 与包入口导出清单、测试引用；重建 `packages/ai/dist`；`bun run gates` 全绿。

## 交付前

- [ ] `jev.ts` 顶层无上述常量；全仓无旧常量引用/导出；`bun run gates` 全绿；不改版本号与行为。
