## 任务组 1

- [ ] 1.1 `packages/ai/package.json` 加 `@earendil-works/pi-ai: 1.10.0`，`bun install` 刷 lock。
- [ ] 1.2 重写 `providers/`：删 `system-one.ts`/`opencode.ts`/`siliconflow.ts`；新增 pi-ai 集成
  （`createJevModels`、`createSiliconflowJevProvider`、`jevModelOf`、`JevProviderKind`/`jevKindOf`、模型与 provider 常量）；
  `llm-log.ts` 迁到 `agent-tools/sag/llm-log.ts`。
- [ ] 1.3 SAG 判分胶水迁入 `agent-tools/sag/`：分批/token 预算、pi-ai classify（保持 wire payload：state 字符串、
  noul questions 对象；OpenCode sessionId 自动头）、外层重试/退避/deadline/attempts/onAttempt、逐次 warn、
  requestId+LlmLogStore 链路日志；`EvidenceJudge` 改接新适配；`sag-search.ts` 选项去掉 `client`/`endpoints`。
- [ ] 1.4 更新 `agent-tools/index.ts` 导出；重写/迁移 providers 与判分测试（覆盖分批/重试/deadline/日志/payload）；
  更新其余测试 import/断言；重建 `packages/ai/dist`；`bun run gates` 全绿（覆盖率 ≥90%）。

## 交付前

- [ ] `providers/` 无 SystemOneClient/SiliconflowClient/OpenCodeClient；`createJevModels` + `jevModelOf` 可直连 pi-ai classify 调
  siliconflow / opencode-go 的 jev 模型。
- [ ] SAG 判分 wire 形状、分批、重试/attempts、deadline、外置日志保持；`bun run gates` 全绿。
- [ ] 不改版本号、teacher、检索内核与工具 schema/文案。
