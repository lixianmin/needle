## 任务组 1

- [ ] 1.1 `sag/judge.ts`：state 改 JsonObject（不 stringify）；`questionOf` 出 pi-ai `ClassifierBoolQuestion`（`type:"bool"`，`instructions` 为旧对象 JSON.stringify 字符串）；`EvidenceJudge`/`Judge` 改 `JevRequestOptions`。
- [ ] 1.2 `sag/jev.ts`：`JevClassifier` 改收 pi-ai `ClassifierContext` 形状或同形入参，去掉 `as unknown as` 与 `wireAnswersOf` 还原；直接取 `ClassifierResult.answers` 的 bool probability；重试/退避/attempts/deadline/warn 保持；日志 payload/answer 改为规范形状。
- [ ] 1.3 `sag/types.ts` 删 `SystemOneQuestion(s)`/`NoulAnswer`/`SystemOneRequestOptions`，新增 `JevRequestOptions`；更新 `sag-search.ts`/`sag/search.ts`/`sag/index.ts`/`src/node.ts` 与所有引用/导出。
- [ ] 1.4 更新测试（mock 线上 body 为 noul/对象 state/字符串 instructions、日志规范形状）；重建 `packages/ai/dist`；`bun run gates` 全绿。

## 交付前

- [ ] 本地传 pi-ai `ClassifierContext`，无旧 wire 类型/还原函数残留；`JevRequestOptions` 已导出。
- [ ] `bun run gates` 全绿；不改版本号、teacher、工具行为与检索内核。
