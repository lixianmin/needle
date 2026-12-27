# worklog：12-27T08-56-providers-on-pi-ai / 1

## 第 1 轮

### 本轮做了什么

把 `packages/ai` 的 providers 改为 `@earendil-works/pi-ai` 薄集成，并把 SAG 判分胶水迁入
`agent-tools/sag/`：

- `packages/ai/package.json` 加 `@earendil-works/pi-ai: 1.10.0`，`bun install` 刷 `bun.lock`。
- 删 `providers/system-one.ts`、`providers/opencode.ts`、`providers/siliconflow.ts`；
  新增 `providers/jev.ts`（`createJevModels`、`createSiliconflowJevProvider`、`jevModelOf`、
  `JevProviderKind`、`jevKindOf`、四个 provider/型号常量）。
- `providers/llm-log.ts` 原样迁到 `agent-tools/sag/llm-log.ts`；新增 `agent-tools/sag/jev.ts`
  承接分批、token 估算、重试、deadline、warn、attempts、`requestId` 外置日志与 fail-open。
- `EvidenceJudge` 改接 `JevClassifier` 或配置；`sag-search.ts` 去掉 `client` / `endpoints`，
  `resolvedOf` 改为构造 SAG 判分适配；`NoulAnswer` / `SystemOneQuestion` / `SystemOneQuestions` /
  `SystemOneRequestOptions` 移到 `sag/types.ts`；`trace` / `retrieve` / `search` 改用 `JevProviderKind`。
- 更新根入口导出，移除旧 client 类、选项、常量与 `ChoiceAnswer` / `ScoreAnswer`；
  重写 providers 与判分测试（`test/jev.test.ts`、`test/jev-judge.test.ts`），更新
  `judge` / `retrieve` / `search` / `sag-entries` / `exports` 测试；重建 `packages/ai/dist`。

### 关键判断与理由

- **providers 只保留装配，不含协议业务。** SiliconFlow 用自定义 provider（`typesafeSystemOneApi`），
  OpenCode 走 pi-ai 内置 `opencode-go`；`models.classify` 直接传 `apiKey`、`fetch`、`sessionId`，不碰 credential store。
- **SAG 判分仍在 sag 内保留旧行为。** wire body 保持 `{ model, state: string, questions }`，
  questions 以 `noul` 对象传给 pi-ai 并 cast；`maxRetries: 0` 关闭 pi-ai 内层重试，外层逐次自建
  `AbortSignal.timeout(timeoutMs)`、用 `onResponse` 记状态判可重试、按原状态集与退避重试。
- **token 估算按 spec 的 ASCII 1/4、非 ASCII 1 口径。** 对 `JSON.stringify` 文本按码点加权后向上取整；
  ASCII 用例与旧 `length/4` 结果一致，中文按 1 计。`contextTokens` / `batchLimit` 缺省仍为 32000 / 32。
- **answer 文件仍写 `answers.<key>` 映射（如 `{ "candidate_1": { "type": "noul", "noul": 0.75 } }`）。**
  从 pi-ai 规范化的 `{ type: "bool", probability }` 还原 wire 行；失败不写 answer 文件，写失败 fail-open。
- **日志失败状态兼容旧口径。** 2xx 响应后的解析校验失败记实际 status（200）；HTTP 失败与网络失败仍记
  `status: null`；`attempts` 与 `llm.response` 计数保持。
- **错误文案与边界保留。** `state` 超预算、单条超预算跳过 warn、opencode 缺 session、deadline 到点文案
  均沿用旧原文；`model` 覆盖改为克隆 pi-ai 模型 id，日志按覆盖后的型号记录。

### 没做成的事与原因

- 没跑任何变异命令（交给 `merge` 的 kick 轮验证）。
- 没改 `tasks.md`、版本号、teacher、检索内核与工具 schema / 文案。
- `providers/` 旧类的 choice / score 公开方法不再保留（spec 要求删旧类；SAG 只用 `noul`）。

### 门禁与测试结果

- 相关单测：`bun test packages/ai/test/jev.test.ts packages/ai/test/jev-judge.test.ts packages/ai/test/judge.test.ts packages/ai/test/retrieve.test.ts packages/ai/test/search.test.ts packages/ai/test/sag-entries.test.ts packages/ai/test/sag-search.test.ts packages/ai/test/exports.test.ts packages/ai/test/trace.test.ts`
  → 118 pass / 0 fail，退出码 0。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run gates` → 1516 pass / 0 fail，退出码 0；`packages/ai` 行覆盖 98.49%（≥90%）。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1516 pass / 0 fail，退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`（本轮提交后的 HEAD 短 sha）。
