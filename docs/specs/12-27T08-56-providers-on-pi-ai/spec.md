<!-- change-id: 12-27T08-56-providers-on-pi-ai created: 2026-12-27T08:56:00.000+08:00 -->

# providers 改为 pi-ai 薄集成；SAG 判分胶水迁入 sag

## 出处

人类 2026-12-27 指示：`SystemOneClient` 改成基于 `@earendil-works/pi-ai` 的薄适配层；SAG 特有的代码
（分批 / deadline / attempts / 链路日志等）移动到 sag 中实现；`providers/` 只保留通用的内容，
甚至不保留 SystemOneClient class。真正需求是：其他项目能方便接入 siliconflow、opencode-go 这类 jev 库，
不需再自己封装无意义的薄层。

## 现状（已核）

- `packages/ai/src/providers/`：`system-one.ts`（526 行，SystemOneClient：分批/token 预算/重试退避/deadline/
  端点切换/noul choice score/llm 日志）、`opencode.ts`、`siliconflow.ts`、`llm-log.ts`、`index.ts`；
  测试 `test/siliconflow.test.ts`（604 行）、`test/opencode.test.ts`（96 行）。
- `@earendil-works/pi-ai@1.10.0` 已在依赖树里（`pi-durable@1.10.0` 传递依赖），并已具备：
  - `createModels` / `createProvider` / `envApiKeyAuth`；
  - `providers/opencode-go` 的 `opencodeGoProvider()`：内置 classifier 模型 `jev-1.14`
    （baseUrl `https://opencode.ai/inference/go/systemone/v1`，api `typesafe-system-one`；`sessionId` 自动加
    `x-opencode-session` 头）；
  - `api/typesafe-system-one` 的 `typesafeSystemOneApi()`：System One 协议（bool↔线上 noul、choice/score 解析、
    usage/cost、重试、每尝试独立超时、fetch/apiKey/signal 注入、onResponse 钩子）；
  - `models.classify(model, context, { apiKey, sessionId, fetch, signal, timeoutMs, maxRetries, onResponse })`
    可直接传 `apiKey`（无需 credential store）。
- pi-ai 没有 SiliconFlow provider：需要自定义 provider（id `siliconflow`，classifier 模型 `Kev-4b`，
  baseUrl `https://api.siliconflow.cn/v1`，transport 会拼 `/systemone`）。
- SAG 侧依赖现 client 的位置：`sag/judge.ts`（EvidenceJudge 调 `client.noul`）、`sag/retrieve.ts` 与
  `sag/trace.ts`（`clientKind` 阈值）、`sag-search.ts`（`CreateSagSearchOptions` 的
  `client`/`apiKey`/`clientKind`/`session`/`model`/`endpoints`/`retries`/`retryDelayMs`/`timeoutMs`/
  `contextTokens`/`batchLimit`/`fetchImpl`/`logStore`；`resolvedOf` 构造 SiliconflowClient/OpenCodeClient）、
  `search.ts` 的 `attempts` 计数与 `LlmLogStore` / `llm.request` / `llm.response` 日志。
- 现有线上请求体形状：`{ model, state: <JSON 字符串>, questions: { key: { type: "noul",
  instructions: {…}, criteria: { true, false } } } }`。

## 范围

### 1. 依赖

- `packages/ai/package.json` 增加 `"@earendil-works/pi-ai": "1.10.0"`（与 `pi-durable` 对齐的版本），`bun install` 刷 `bun.lock`。

### 2. providers 只保留通用 pi-ai 集成（不保留 SystemOneClient 类）

- 删除 `providers/system-one.ts`、`providers/opencode.ts`、`providers/siliconflow.ts`；`providers/llm-log.ts` 迁到 sag（见 §3）。
- 新的 `providers/`（例如 `providers/index.ts` + `providers/jev.ts`）导出：
  - `type JevProviderKind = "siliconflow" | "opencode"` 与 `jevKindOf(value: string): JevProviderKind`（沿用原 `systemOneClientKindOf` 语义）。
  - 常量：`OPENCODE_PROVIDER_ID = "opencode-go"`、`SILICONFLOW_PROVIDER_ID = "siliconflow"`、
    `OPENCODE_JEV_MODEL = "jev-1.14"`、`SILICONFLOW_JEV_MODEL = "Kev-4b"`（名称可微调，但对外稳定导出）。
  - `createSiliconflowJevProvider()`：自定义 pi-ai provider（id `siliconflow`、auth `envApiKeyAuth`、
    classifier model `Kev-4b` 指向 `https://api.siliconflow.cn/v1`、`classifiers: { "typesafe-system-one": typesafeSystemOneApi() }`）。
  - `createJevModels(): MutableModels`：`createModels()` + `setProvider(opencodeGoProvider())` +
    `setProvider(createSiliconflowJevProvider())`，调用方自行 `models.getModelOfType("classifier", providerId, modelId)`
    + `models.classify(model, context, { apiKey, sessionId, fetch, signal, ... })`。
  - `jevModelOf(models, kind): ClassifierModel`：便捷取 `opencode` → opencode-go/jev-1.14、`siliconflow` → siliconflow/Kev-4b。
- 旧类 `SystemOneClient` / `SiliconflowClient` / `OpenCodeClient` 与它们的选项类型/常量不再导出（不保留兼容壳）。

### 3. SAG 判分胶水迁入 `agent-tools/sag/`

- `providers/llm-log.ts` 原样迁到 `agent-tools/sag/llm-log.ts`（`LlmLogStore` / `LLM_LOG_ROOT` / `LLM_LOG_KEEP_DAYS` / `StoredFile` 名称不变）。
- 新增 SAG 判分适配（放 `sag/judge.ts` 或新 `sag/jev.ts`，不得留在 providers）：
  - 基于 `createJevModels()` + `jevModelOf()` + `models.classify(...)` 替换原 `SystemOneClient.noul`。
  - 保留原分批：`contextTokens`（缺省 32000）、`batchLimit`（缺省 32）、原 token 估算口径（ASCII 1/4、非 ASCII 1）、
    state 超预算报错与「跳过超过单候选上下文预算的 systemone 问题」warn 文案。
  - 保持线上 wire payload 形状不变：`state` 仍是 JSON 字符串、`questions` 仍是
    `{ type: "noul", instructions: {…}, criteria: {…} }`（交给 pi-ai `classify` 时按必要 cast；pi-ai 的
    `wireRequest` 对非 `bool` 原样透传，`parseAnswers` 按非 choice/score 当 bool 解析）；模型 id 为 `Kev-4b` / `jev-1.14`；
    OpenCode 的 `x-opencode-session` 由 `classify` 的 `sessionId` 选项自动带；SiliconFlow 只带 Bearer。
  - 保留外层重试与可观测性：`retries`（缺省 2）、`retryDelayMs`（缺省 200）指数退避、每次尝试
    `timeoutMs = min(客户端 timeoutMs(缺省 30_000), deadline 剩余)`、`deadlineAt` 到点不发请求并抛原口径错误；
    调 `models.classify` 时 `maxRetries: 0`，每次尝试自建 `AbortSignal.timeout(timeoutMs)` 作 `signal`，
    用 `onResponse` 记下 HTTP 状态（无状态 = 网络/超时）判断可重试（保留可重试状态集
    408/409/425/429/499/500/502/503/504/529 + timeout/network）；逐次 `logo.warn("systemone 尝试失败", { attempt,
    timeoutMs, durationMs, timeout, error })`；失败抛带 `attempts` 的错误、`onAttempt` 回调与 `attempts` 计数
    （trace 用）保持准确。
  - 保留 `requestId` + `LlmLogStore` 链路日志：`llm.request`（model/messages/payloadBytes/payloadSha256/kind:"noul"）、
    外置 `judge-<call>.json`（`{ model, state, questions }`）、成功后写 `judge-<call>-answer.json`
    （还原 wire 形状 `{ answers.<key>: { type:"noul", noul: probability } }` 等）并记 `llm.response`
    （status/ttfbMs/attempts/可选 answerWriteFailed）；失败不写 answer 文件；写入失败 fail-open；call 计数窗口保持。
  - `EvidenceJudge` 改为接收新的 SAG 判分配置（或内部 `JevClassifier` 适配类，位于 sag/），`judge()` 的
    `{ candidates, skipped, attempts }` 与 `Judge` 接口不变。
- `sag-search.ts` / `CreateSagSearchOptions`：
  - 删 `client?: SystemOneClient` 与 `endpoints?: readonly string[]`；
  - 保留 `judge?`、`apiKey`、`clientKind?`、`session?`、`model?`、`timeoutMs?`、`retries?`、`retryDelayMs?`、
    `contextTokens?`、`batchLimit?`、`fetchImpl?`、`logStore?`（类型取 sag 的 LlmLogStore）；
  - `resolvedOf` 改为构造 SAG 判分适配（不再 new SiliconflowClient/OpenCodeClient）；`clientKind` 缺省仍 `"siliconflow"`；
    opencode 空 `session` 仍报错（文案保留）。
  - `NoulAnswer` / `SystemOneQuestion` / `SystemOneQuestions` 等类型移到 sag（根入口可按需保留导出）；`ChoiceAnswer` / `ScoreAnswer`
    若无使用可删。
- `agent-tools/index.ts` 导出更新：移除旧 client 类/选项/常量，加入新 providers 导出（`createJevModels` /
  `createSiliconflowJevProvider` / `jevModelOf` / 常量 / `JevProviderKind` / `jevKindOf`）；`LlmLogStore` 等从 sag 导出。
- `sag/trace.ts`、`retrieve.ts`、`search.ts` 的 `clientKind` 与 `attempts` 字段/行为保持。

### 4. 测试与门禁

- providers 测试（替代 `siliconflow.test.ts` / `opencode.test.ts` 中类相关部分）：
  - `createJevModels` + `jevModelOf` 能取到两类 classifier 模型；
  - SiliconFlow 自定义 provider 的端点（`/v1/systemone`）、模型 id `Kev-4b`、Bearer 头、响应解析正确；
  - OpenCode 经 `opencode-go` 调 `jev-1.14` 时带 `/inference/go/systemone/v1/systemone` 与 `x-opencode-session`；
  - 不经 credential store、只用 `options.apiKey` 即可调 `models.classify`。
- SAG 判分适配测试（把原 `siliconflow.test.ts` 覆盖迁过来）：分批/token 预算/超预算跳过、超时/网络/429 重试成功、
  400 不重试、逐次 warn、deadlineAt 截断与到点、attempts 准确、requestId 外置日志与 answer 文件、失败无 answer
  文件、fail-open、wire payload 形状与 model。
- 更新 `judge.test.ts` / `retrieve.test.ts` / `search.test.ts` / `sag-search.test.ts` / `exports.test.ts` 的 import 与导出断言；
  不删无关断言；重建 `packages/ai/dist`；`bun run gates` 全绿（`packages/ai` 覆盖率 ≥90%）。
- 不改版本号、不改 teacher、不改检索内核逻辑（`store`/`tokenizer`/`skill`?）与工具 schema/行为。

## 验收

- `providers/` 不再有 `SystemOneClient` / `SiliconflowClient` / `OpenCodeClient` 类；只有 pi-ai 集成 helper
  （`createJevModels` / `createSiliconflowJevProvider` / `jevModelOf` / 常量与类型）。
- 其他项目可 `createJevModels()` → `jevModelOf(models, "opencode")` → `models.classify(model, context, { apiKey, sessionId })` 直接调 jev；
  siliconflow 同理。
- SAG 判分行为（分批、payload、重试/attempts、deadline、外置日志）保持；`bun run gates` 全绿。

## 不做

- 不改 `rewrite.ts`（RewriteLlm / chat 改写部分）。
- 不改检索内核（store/tokenizer/retriever/AgenticSearch/AgenticSearch 排序逻辑）与工具 schema / 文案。
- 不改 teacher；不改版本号；不保留旧 client 类的兼容转发。
