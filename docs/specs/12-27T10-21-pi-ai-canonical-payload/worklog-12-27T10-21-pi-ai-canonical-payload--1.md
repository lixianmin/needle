# 12-27T10-21-pi-ai-canonical-payload--1 工作日志

## 第 1 轮

### 本轮做了什么

1. `sag/judge.ts`：`stateOf` 直接返回 `JsonObject`；`questionOf` 产出 pi-ai
   `ClassifierBoolQuestion`（`type: "bool"`，`instructions` 为旧结构化对象的 `JSON.stringify` 字符串，
   `criteria` 不变）；`EvidenceJudge` 与 `Judge` 参数改用 `JevRequestOptions`，并从
   `ClassifierBoolAnswer.probability` 直接取分。
2. `sag/jev.ts`：`JevClassifier.noul` 收 pi-ai `ClassifierContext`，删掉
   `as unknown as ClassifierContext` 与 `wireAnswersOf`；按批组装标准 context 调
   `models.classify`，直接读 pi-ai 规范化 `ClassifierResult.answers`（`bool` / `probability`）；
   保留分批、token 估算、重试退避、warn、attempts、deadline 与外置日志字段；
   `judge-<call>.json` 写 `{ model, state: 对象, questions: bool 问题 }`，
   `judge-<call>-answer.json` 写 pi-ai 规范化 answers。
3. `sag/types.ts`：删除 `SystemOneQuestion` / `SystemOneQuestions` / `NoulAnswer` /
   `SystemOneRequestOptions`，新增 `JevRequestOptions`；更新 `sag/search.ts`、`sag/index.ts`、
   `src/node.ts` 的类型引用与导出。
4. 测试：更新 `judge.test.ts`、`jev-judge.test.ts`、`jev.test.ts`、`sag-entries.test.ts`，
   mock fetch 断言线上 body 为 `noul` 问题、对象 state、字符串 instructions；日志与返回按 pi-ai
   规范化形状断言；删除测试里的 `as unknown as ClassifierContext`。
5. 重建 `packages/ai/dist`。

### 关键判断与理由

1. **`noul` 直接收 `ClassifierContext`。** 线上 payload 与 pi-ai 形状一一对应，避免在胶水层再维护一套
   参数形状；调用方（`EvidenceJudge`）直接组装 `{ state, questions }`。
2. **`noul` 返回 `Record<string, ClassifierBoolAnswer>`。** SAG 判分只用 bool 问题，直接保留 pi-ai 的
   `bool` / `probability` 形状，去掉旧 `{ key, truth }` 还原层。
3. **保留 token 估算口径。** `estimateTokens` 仍对 JSON 文本按 ASCII 0.25 / 非 ASCII 1 计算；
   问题形状变成 bool 后字符串 instructions 的 JSON 序列化长度略有变化，测试按新形状校准。
4. **不改版本号、工具行为、检索内核与 teacher。**

### 没做成的事与原因

- 未跑任何变异命令（交 `merge` 的 kick 轮验证）。
- 未改 `spec.md`、`tasks.md`、版本号、工具行为、检索内核与 teacher。
- 未跑真实模型评分回归（无 key，测试使用 mock fetch）。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test/judge.test.ts packages/ai/test/jev-judge.test.ts packages/ai/test/jev.test.ts packages/ai/test/sag-entries.test.ts`
  → 36 pass / 0 fail，退出码 0。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run build:ai` → 退出码 0。
- `bun run gates:fast` → 1519 pass / 0 fail（107 files），退出码 0。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1519 pass / 0 fail（107 files），退出码 0。

### 风险

- 本地 mock 已验证线上 wire body 与 pi-ai 映射；真实模型（SiliconFlow / OpenCode Go）评分回归未跑，需有 key 的环境验证。

### 交付 HEAD 短 sha

见 `.delivered`。
