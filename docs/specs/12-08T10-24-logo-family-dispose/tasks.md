# 12-08T10-24-logo-family-dispose 任务清单

## 任务组 1

- [ ] 1.1 `LoggerState` 加家族级 sink 集合，父 `dispose()` 关掉子实例独占的 sink（同一 sink 只 close 一次），
      并明确父 dispose 后子实例再写日志的行为
- [ ] 1.2 三条 nit：`BufferedRecord` 注释、重复 sink 身份去重后分桶、`logger.test.ts:129` 标题收窄；
      顺手对齐 `ChildOptions.sinks` 与实现的 readonly 措辞

## 交付前

- [ ] 新用例：父 dispose 后子独占 sink 的 close 恰好一次（现有实现下红）
- [ ] 新用例：重复 sink 身份落盘只有一行
- [ ] `bun run gates` 绿
- [ ] `packages/logo` 行覆盖不低于现状
