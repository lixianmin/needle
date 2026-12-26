# worklog：12-26T12-41-agent-tools-package / 1

## 第 1 轮

### 本轮做了什么

建 `packages/ai/agent-tools`（`@needle/agent-tools`）：移植判定层
`src/lib/fetch-{url,html,page,search}.ts` 与 `fetch.ts`，新增 `names.ts`、`deps.ts`
（`envDeps` 读 `DEEPSEEK_API_KEY`）、`web-fetch.ts`、`web-search.ts`、泛化后的 `sag.ts`
与 `index.ts`（含 `registerWebTools`、`redactUrl` 等导出）；接入根 workspaces、
`build:agent-tools` / `build` 链、`tsconfig.json` include、`scripts/workspaces.ts`、
`scripts/check-coverage.ts`、`test/build-fresh.test.ts`、`.githooks/pre-commit`；
`bun install` 刷新 `bun.lock`；移植全部测试并新增 `exports.test.ts`，构建并提交新包 `dist`。

### 关键判断与理由

1. **不引入 `@earendil-works/chord`。** 新包 dependencies 按 spec 只列 pi-durable、
   pi-schema、`@needle/logo`。`web-search.ts` 用本包内的最小 `JsonValue` 联合类型收窄
   `details`，`WebResultTrace` / `WebTrace` 也定义在本包内，不 import teacher 的类型。
2. **`sag.ts` 用最小接口去业务化。** `SagSearchHit` / `SagSearchResult` / `SagInnerTiming`
   定义在本包，`SagOutcome.trace` 为 `unknown`；`SearchUnavailableError` 保留 `cause`
   并设 `name = "SearchUnavailableError"`；`pageOf` 解析失败回 0；不移植 `raw` 与
   `sag_search_by_llm`。
3. **`MISSING_KEY_REASON` 采用判定层的环境变量口径**，`web_search` 的 `description`
   同步改为从 `DEEPSEEK_API_KEY` 读 key；对应单测断言改为新文案。
4. **嵌套包覆盖率解析。** `check-coverage.ts` 用 `workspacePackageDirs()` 取包目录，
   `lcov` 的 `SF:` 用非贪婪 `/packages/(.+?)/src/` 识别嵌套包名；
   `workspaces.ts` 展开 `packages/*` 时跳过没有 `package.json` 的目录（如 `packages/ai`）。

### 没做成的事与原因

- 没跑任何变异命令（由 `merge` 的 kick 轮验证）。
- 没动 `tasks.md`、没动版本号。
- 没改 teacher 的任何文件。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/agent-tools/test test/build-fresh.test.ts
test/version-lock.test.ts` → 123 pass / 0 fail，退出码 0。
- `bun run gates:fast` → 退出码 0；1310 pass / 0 fail。
- `bun run gates`（完整全档）→ 退出码 0；1310 pass / 0 fail；
  逐包覆盖率 `packages/ai/agent-tools` 99.86%（713/714），其余包均 ≥ 90%；
  `example:typecheck` 与 `node test/smoke/node.mjs`（`node smoke ok`）通过。
- 写完本 worklog 后的 `bun run gates:fast` → 退出码 0（1310 pass / 0 fail）。

### 交付 HEAD 短 sha

见 `.delivered`（本轮提交后的 HEAD 短 sha）。
