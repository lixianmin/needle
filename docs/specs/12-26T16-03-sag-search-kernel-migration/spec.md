<!-- change-id: 12-26T16-03-sag-search-kernel-migration created: 2026-12-26T16:03:00.000+08:00 -->

# 把 SAG 检索内核迁进 @needle/agent-tools；sag.ts 改名 sag-search.ts

## 出处

人类 2026-12-26 反馈：`packages/ai/agent-tools/src/sag.ts` 只有很薄的 `sag_search` 工具壳，
真正的搜索内核还要客户代码自己实现，这是不对的；需要把所有逻辑迁到本项目里，客户项目（约 10 个）
只要引用本包就能直接用 `sag_search`。另外 `sag.ts` 要改名为 `sag-search.ts`。

## 现状（已核）

- `packages/ai/agent-tools/src/sag.ts` 只有：参数校验 `runSagSearch`、`createSagTool({ search })`
  （搜索回调由调用方注入）、`SearchUnavailableError`、`pageOf`、`SagSearch`/`SagHit` 等最小类型。
  调用方必须自己实现 `SagSearch` 回调，实际内核在 teacher：
  - `core/ai/sag/*`（约 3000 行 + 测试）：`FtsStore`（bun:sqlite FTS5，含 schema/query）、`Tokenizer`
    （jieba-wasm + 停用词）、`chunker`、`Expander`、`EvidenceJudge`、`AgenticSearch`（两轮 BM25→评判→扩展词）、
    `search-merge`/`search-trace`、`rewrite`（shallow-2 查询改写，p-timeout）、`types`。
  - `core/ai/providers/*`：`SystemOneClient`（分批、token 预算、重试、端点切换、noul/choice/score、
    requestId 链路日志）、`SiliconflowClient`、`OpenCodeClient`；依赖 teacher 的 `webx.post` 与
    `app/llm-log.ts::LlmLogStore`。
  - `app/sag/search.ts` + `trace.ts`：`searchForChat`（scope→allowedIds、AgenticSearch、
    父 unit 正文替换与去重、跨轮 trace、三段计时、`SearchUnavailableError`）、`searchShallow2ForChat`
    （首轮→LLM 改写下一跳→次轮排除首轮片段→合并去重）与 trace 映射；耦合 teacher 的
    `ChatScope` / `UnitRow` / dao / `viper` 配置 / `core/chat/types`。
- teacher 的 `core/llm/client.ts` 只被 `rewrite.ts` 用来要一个 `complete()` 的 LLM 客户端形状，
  与 SAG 检索内核本身无关。

## 范围

### 1. 迁移 SAG 内核（自包含，无 teacher 路径依赖）

在 `packages/ai/agent-tools/src/sag/` 下迁入并去 teacher 化：

- 核心：`types`、`tokenizer`（jieba-wasm）、`stopwords`、`chunker`（含 `chunker-blocks` / `chunker-sentences`）、
  `store`（含 `store-query` / `store-schema`，bun:sqlite FTS5）、`expander`、`judge`（`EvidenceJudge` 与
  `Judge`/`JudgeResult`/`CRITERION` 等）、`search`（`AgenticSearch`、`rank`/`interleave` 等）、
  `search-merge`、`search-trace`、`rewrite`（`RewriteLlm` 最小客户端形状代替 teacher `LlmClient`；保留
  `parseRewriteQuery`/`rewriteQueryFromLlm`/常量/加权 token 口径）。
- providers：`providers/system-one.ts`、`siliconflow.ts`、`opencode.ts`、`llm-log.ts`（`LlmLogStore`）。
  - 不用 teacher 的 `webx`：在包内实现等价的 JSON POST（timeout/deadline、网络/超时/HTTP 错误分类、
    可重试状态 408/409/425/429/499/500/502/503/504/529、`fetchImpl` 注入、错误文案与重试/换端点行为，
    对齐原 `siliconflow.ts`/`opencode.ts` 测试口径）。
  - `LlmLogStore` 保留外置日志行为（`logs/llm/<requestId>/…`，可注入 root）；默认值与 teacher 同口径。
- 目录内 `index.ts` 逐条导出，不依赖 `@earendil-works/pi-durable` / pi-schema（内核本身与工具壳分离）。

### 2. 通用检索入口（客户不再写搜索回调）

- 把 teacher `searchForChat` 的通用逻辑迁入（不依赖 `ChatScope` / `UnitRow` / dao / viper）：
  - 输入：`store`、`judge`、`queries`、`rounds`（1/2）、`candidateK`、`topK`（缺省 8）、
    `allowedIds`（可选作用域）、`excludeIds`（可选）、`deadlineAt`、`scorer`、`evidenceThreshold`（缺省按 client 种类/0.5 或可配）、
    `parentTextOf` 或等价文档正文解析（缺省用候选自身 content）、`requestId`、`now`、`timing` 口径。
  - 行为：`AgenticSearch` 检索 → 候选按父 unit 去重并回填整段正文（若提供）→ 生成通用 trace（类型定义在本包，
    不 import teacher core/chat/types）→ 三段计时 `beforeJudgeMs/judgeMs/afterJudgeMs/judgeCalls` →
    评判失败折 `SearchUnavailableError` → 到点截断保留部分结果。
  - 把 teacher `searchShallow2ForChat` 的通用版本一并迁入（首轮→可选 LLM 改写→次轮排除首轮片段→
    合并排序去重→trace/计时/截断/异常语义）；不需要 teacher 的 plan/loop。
- `sag-search.ts`（原 `sag.ts`）：
  - 重命名文件：`src/sag.ts` → `src/sag-search.ts`，测试 `test/sag.test.ts` → `test/sag-search.test.ts`，
    所有 import/导出同步更新（`index.ts` 等）；公开导出名尽量保持不变（模块路径变）。
  - 保留现有 `runSagSearch` 参数校验、`SAG_DEADLINE_MS`、`createSagTool({search,...})`、`onCall`/`canSearch`/
    `BUDGET_TEXT` 等行为与导出。
  - 新增真正的默认入口（例如 `createSagSearch(options)` 返回 `SagSearch`，`searchSag(...)` 直接查一次，
    `createSagSearchTool(options)` 返回直接可注册的 `sag_search` 工具），由 `FtsStore` + `EvidenceJudge`/`Judge`
    驱动，客户只需提供 store + judge（或 provider key）与可选 scope/topK 等；不再要求客户写搜索内核。
- `index.ts` 导出迁移后的内核、providers、通用检索函数、工具入口（保持原有 web_search / web_fetch / sag_search 导出不变）。

### 3. 依赖与测试

- `packages/ai/agent-tools/package.json` 增加所需依赖：`jieba-wasm`（与 teacher 同版本，^2.4.0）、
  `p-timeout`（^8.1.0）；`bun install` 刷新根 `bun.lock`。不改其它包依赖。
- 移植 teacher 对应测试到 `packages/ai/agent-tools/test/`（相对路径 `../src/*.js`）：
  `tokenizer` / `chunker` / `store` / `expander` / `judge` / `search` / `rewrite` / providers（`siliconflow` /
  `opencode`）与通用检索/工具测试；全部测试不访问真实网络（注入 `fetchImpl`/假 judge）。
- 新包 src 行覆盖率 ≥90%（目标 ≥95%）；`bun run gates` 全绿；重建 `packages/ai/agent-tools/dist`。

## 不做

- 不改 teacher 仓库（客户项目是否切换到新包另单；迁移后本包行为对齐 teacher 现有口径）。
- 不迁 teacher 书库/DAO 索引同步（`app/sag/sync.ts` / `indexer.ts` / `BookRow` / `UnitRow` / `viper`），
  这些是 teacher 业务层；通用内核提供 `FtsStore` + `chunkOf` + `DocumentInput` 足够客户灌数据。
- 不迁 teacher 的 `core/llm/client.ts` 全量 LLM 客户端（只用最小 `RewriteLlm` 形状）。
- 不新增 `sag_search_by_llm` 工具壳（除非现有导出已含；本单只保证 `sag_search` 完整可用）。
- 不改版本号（merge 写）。

## 验收

1. `bun run gates` 全绿；`packages/ai/agent-tools` 出现在逐包覆盖报告中且 ≥90%。
2. 只依赖本包即可完成：建 `FtsStore` → 用 `chunkOf`/`prepareBatch`/`writeBatch` 灌文档 →
   构造 `EvidenceJudge` + `SiliconflowClient`（或注入假 judge）→ `createSagSearchTool(...)` 返回的
   `sag_search` 工具能真检索并返回命中；不需要客户实现 `SagSearch` 回调。
3. `src/sag.ts` 不存在；`src/sag-search.ts` 存在且导出与 `index.ts` 一致；`dist` 与源码一致。
4. 迁移后的模块不含 teacher 相对路径/`webx`/`app/`/`core/` import；provider 与检索相关测试全部通过。
