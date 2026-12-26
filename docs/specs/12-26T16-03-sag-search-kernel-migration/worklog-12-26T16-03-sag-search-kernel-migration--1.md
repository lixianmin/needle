# worklog：12-26T16-03-sag-search-kernel-migration / 1

## 第 1 轮

### 本轮做了什么

把 SAG 检索内核迁入 `packages/ai/agent-tools/src/sag/`（types / tokenizer / stopwords /
chunker* / store* / expander / judge / search* / rewrite / retrieve / trace / errors），
迁入自包含 providers（system-one / siliconflow / opencode / llm-log，外加包内 JSON POST 传输
`http.ts`），`sag.ts` 改名为 `sag-search.ts`，新增 `createSagSearch` / `searchSag` /
`createSagSearchTool` 默认入口；更新 `index.ts` 导出、`package.json` 依赖（`jieba-wasm`、
`p-timeout`）与 `bun.lock`；移植 teacher 对应测试并按本包结构补通用 retrieve / trace /
入口测试；重建 `packages/ai/agent-tools/dist`。

### 关键判断与理由

1. **Providers 不依赖 teacher `webx` 或 `app/llm-log`。** 在 `sag/providers/http.ts` 实现等价的
   JSON POST（超时、网络/HTTP 错误分类、可重试状态、`fetchImpl` 注入），把
   `app/llm-log.ts` 的 `LlmLogStore` 原样迁入 `sag/providers/llm-log.ts`（根目录可注入，
   默认 `logs/llm`）。
2. **内核目录不依赖 pi-durable / pi-schema。** `src/sag/index.ts` 只逐条导出纯内核与
   providers；`sag-search.ts` 保留现有 `sag_search` 工具壳并以 `FtsStore` + `Judge`
   （或 `client` / provider `apiKey`）驱动新入口。
3. **通用检索用 `retrieve` / `retrieveShallow2`。** trace 类型定义在本包 `sag/trace.ts`，
   不依赖 teacher 的 `core/chat/trace`、`ChatScope`、`UnitRow`、DAO 或 `viper`；输入支持
   `allowedIds` / `excludeIds` / `candidateK` / `topK` / `parentTextOf` / `evidenceThreshold` /
   `clientKind` / `scorer` / `now` / `requestId` / `deadlineAt`。
4. **`RewriteLlm` 用最小形状替代 teacher `LlmClient`。** `rewrite.ts` 不 import teacher
   `core/llm/client.ts`，保留提示词、常量、解析口径与 token 估算。
5. **合并 main 前进的 html-to-text 改动。** rebase 时解决 `package.json` 与 `bun.lock` 冲突，
   同时保留 `html-to-text`、`jieba-wasm`、`p-timeout` 三个依赖。

### 没做成的事与原因

- 没跑任何变异命令（由 `merge` 的 kick 轮验证）。
- 没改 teacher 仓库、`tasks.md`、版本号。
- 没迁 teacher 书库/DAO 同步（`app/sag/sync.ts` / `indexer.ts` 与 `BookRow` / `UnitRow`），
  按 spec 属 teacher 业务层，不在本包做。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/agent-tools/test` → 274 pass / 0 fail，退出码 0。
- 包内覆盖率（`bun test packages/ai/agent-tools/test --coverage`）→
  `packages/ai/agent-tools/src` 行覆盖 99.30%（全包口径），≥ 90% 门槛。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run gates:fast`（写 worklog 前）→ 1478 pass / 0 fail，退出码 0。
- 写完 worklog 后再跑 `bun run gates:fast` → 见下一节。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 退出码 0（1479 pass / 0 fail）。

### 交付 HEAD 短 sha

见 `.delivered`（本轮提交后的 HEAD 短 sha）。

## 第 2 轮

### 本轮做了什么

修 `OpenCodeClient` 未传 `model` 时缺省改用 `OPENCODE_MODEL`（`jev-1.14`），不再沿用基类 `DEFAULT_MODEL`（`Kev-4b`）；并在 `opencode.test.ts` / `sag-entries.test.ts` 补请求体 `model` 断言，覆盖构造默认、显式覆盖与 `createSagSearch`/`searchSag` 的 `apiKey + clientKind: "opencode"` 装配路径；重建 `packages/ai/agent-tools/dist`。

### 关键判断与理由

- 缺省型号放在 `OpenCodeClient` 构造函数里：`model: options.model ?? OPENCODE_MODEL`；`sag-search.ts` 的 `resolvedOf` 只透传已显式给出的 `model`，不传时由 `OpenCodeClient` 统一补缺省，避免两条装配路径分叉。
- 断言直接检查假 fetch 收到的请求体 `model`，不只看 URL/请求头。

### 没做成的事与原因

- 没跑任何变异命令（由 `merge` 的 kick 轮验证）。
- 没改 teacher、`tasks.md`、版本号。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/agent-tools/test/opencode.test.ts packages/ai/agent-tools/test/sag-entries.test.ts` → 11 pass / 0 fail，退出码 0。
- `bunx tsc --noEmit` → 退出码 0。
- 写完 worklog 后跑 `bun run gates:fast` → 见下节。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 退出码 0（1480 pass / 0 fail）。

### 交付 HEAD 短 sha

见 `.delivered`（本轮提交后的 HEAD 短 sha）。
