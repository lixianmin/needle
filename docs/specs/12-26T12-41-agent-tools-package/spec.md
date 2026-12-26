<!-- change-id: 12-26T12-41-agent-tools-package created: 2026-12-26T12:41:00.000+08:00 -->

# 新增 `@needle/agent-tools`：web_search / web_fetch / sag_search 可复用工具包

## 出处

人类 2026-12-26 指令：参考 `/Users/xmli/me/code/teacher/core/ai/tools/web-fetch.ts` 等相关代码，
在 `packages/ai/agent-tools` 建立 web_search、web_fetch、sag_search 工具，方便其它项目引用和使用。

## 现状（已核）

- needle 现有 workspace 包：`packages/{got,logo,shell,honox,mutate}`，统一 `src/` + `test/` + 提交的 `dist/`，
  版本由根 `package.json` 同步（`bun run version:sync`），构建脚本逐个 packag 调 `tsc -p .../tsconfig.build.json`。
- `packages/ai/agent-tools` 目录已存在但为空。
- teacher 的实现：
  - `core/ai/tools/lib/{fetch-url,fetch-html,fetch-page,fetch-search,fetch}.ts`：判定层（URL 校验、逐跳重定向、
    2 MiB 上限、HTML 转文本、DeepSeek 搜索请求与解析），自包含、无 teacher 业务依赖。
  - `web-fetch.ts` / `web-search.ts`：工具壳（pi-durable `defineTool` + pi-schema 参数 + `@needle/logo` 日志）。
  - `sag.ts`：`sag_search` 工具（参数校验、多 query、15s 总时限、证据截断、`SearchUnavailableError`），
    但混入 teacher 专属类型（`ChatSearchResult` / `RetrievalTrace` / `Candidate` / `pageOf`）与 `app/viper`。
- needle 根 `tsconfig.json`、`scripts/check-coverage.ts`、`test/build-fresh.test.ts`、`.githooks/pre-commit`
  都只认一层 `packages/<name>`；嵌套包需同步支持。

## 范围

### 1. 新包 `@needle/agent-tools`（目录 `packages/ai/agent-tools`）

- `package.json`：`name: "@needle/agent-tools"`、`version` 与根同步（由 `version:sync` 写）、`type: module`、
  `sideEffects: false`、`license: MIT`、`exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } }`、
  `files: ["dist"]`、`dependencies: { "@earendil-works/pi-durable": "1.10.0", "@earendil-works/pi-schema": "^1.10.0", "@needle/logo": "workspace:*" }`。
- `tsconfig.build.json`：extends `../../../tsconfig.json`，`outDir: dist`、`rootDir: src`、`declarationMap: true`。
- `src/` 全部相对 import 带 `.js`（nodenext），沿用 needle 风格：
  - `names.ts`：`WEB_SEARCH_TOOL_NAME = "web_search"`、`WEB_FETCH_TOOL_NAME = "web_fetch"`、`SAG_TOOL_NAME = "sag_search"`。
  - `lib/fetch-url.ts`、`lib/fetch-html.ts`、`lib/fetch-page.ts`、`lib/fetch-search.ts`、`lib/fetch.ts`：
    从 teacher 原样移植判定层（常量、URL 校验、逐跳重定向、大小上限、HTML 转文本、DeepSeek 搜索解析）。
  - `deps.ts`：`WebToolDeps { keyOf(): string; fetchImpl: FetchImpl }` 与默认实现 `envDeps(env = process.env)`
    （key 读 `DEEPSEEK_API_KEY`，空串=没配）；提供 `viperDeps` 式扩展由调用方自己传 deps。
  - `web-fetch.ts`：`fetchOf`、`webFetchTool(deps?)`（`execute` 日志与 teacher 一致：成功 info 带
    `{tool,url,status,bytes,durationMs,local}`，失败 warn 脱敏 URL 并抛原因）。
  - `web-search.ts`：`searchOf`、`searchTraceOf`、`webTraceOf`、`webSearchTool(deps?)`；
    `MISSING_KEY_REASON` 用判定层的环境变量口径（`未配置 DEEPSEEK_API_KEY（web_search 只走 DeepSeek 搜索，不回落到别的搜索源）`）；
    `details` 仍为 `{count, results}`（前 5 条、摘要截 120 字、URL 脱敏），类型定义在本包内，不 import teacher 的 `core/chat/types`。
  - `sag.ts`：`sag_search` 工具，**去掉 teacher 业务依赖**，用本包公开的最小接口泛化：
    - `SagSearchHit { documentId: string; position?: string; score: number; content: string }`；
    - `SagSearchResult { hits: readonly SagSearchHit[]; trace?: unknown; truncated: boolean; timing?: SagInnerTiming }`；
    - `SagInnerTiming { beforeJudgeMs: number; judgeMs: number; judgeCalls: number; afterJudgeMs?: number }`；
    - `SagSearch = (queries, rounds, deadlineAt?) => Promise<SagSearchResult>`；
    - 导出 `SearchUnavailableError`（`public readonly cause`，`name = "SearchUnavailableError"`）、`pageOf`（`position` 解析页码，失败 0）；
    - 行为、文案、常量（`MAX_QUERIES=8`、`MAX_QUERY_CHARS=200`、`MAX_EVIDENCE_CHARS=512`、`SAG_DEADLINE_MS=15000`）、
      `runSagSearch` / `createSagTool` / `BUDGET_TEXT` / `onCall` / `canSearch` 与 teacher 一致；
      `outcome.trace` 类型为 `unknown`（不依赖 teacher 的 `RetrievalTrace`）。
  - `index.ts`：转出全部公开 API；`registerWebTools(registry, deps = envDeps())`（pi-durable `defineExtension` 注册
    `web_search` 与 `web_fetch`，顺序同 teacher）；导出 `redactUrl`。
- 不做 teacher 的 `raw.ts`、`sag_search_by_llm`（本单只要三个工具）。

### 2. 仓库接线（嵌套包进 workspace）

- 根 `package.json`：`workspaces` 增加 `"packages/ai/agent-tools"`；新增脚本
  `"build:agent-tools": "tsc -p packages/ai/agent-tools/tsconfig.build.json"` 并接进 `build` 链
  （`rm -rf` 也清嵌套 dist）；根 `devDependencies` 增加 `"@needle/agent-tools": "workspace:*"`。
- 根 `tsconfig.json` include 增加 `packages/*/*/src`、`packages/*/*/test`（或等价格式，保证新包源码与测试参与 `tsc --noEmit`）。
- `scripts/workspaces.ts`：展开 `packages/*` 时跳过没有 `package.json` 的目录（`packages/ai` 是分组目录，
  不是包）；否则 `version:sync` 等脚本会去读不存在的 `packages/ai/package.json`。
- `scripts/check-coverage.ts`：改用 `scripts/workspaces.ts` 的 `workspacePackageDirs`（或等价推导）识别嵌套包，
  使 `packages/ai/agent-tools` 进覆盖率分母并按包 ≥90% 校验（不得因路径形态被跳过）。
- `test/build-fresh.test.ts`：`PACKAGES` 增加新包与它的 build 命令。
- `.githooks/pre-commit`：`git add` 覆盖嵌套包的 `package.json` 与 `dist`。
- 运行 `bun install` 刷新 `bun.lock`（含新包与 pi-durable 依赖）。

### 3. 测试

- 移植 teacher 的单测到 `packages/ai/agent-tools/test/`（import 走相对路径 `../src/*.js`）：
  判定层（`fetch*.test.ts`）、`web-fetch.test.ts`、`web-search.test.ts`、`sag.test.ts`、`test-doubles.ts`；
  `sag.test.ts` 去掉 teacher 的 `systemPromptFor` 等业务 import，改测本包导出。
- 加 `exports.test.ts`：包名、exports 指向真实存在的 dist 文件、`registerWebTools` 注册出的工具名顺序。
- 新包 `src` 行覆盖率 ≥90%（目标 ≥95%）。

## 不做

- 不改 teacher 的任何文件（是否切换到新包由后续另单决定）。
- 不改版本号（merge 写）。
- 不加 stryker 变异配置、不做 saga 检索实现本身。
- 不新增 `raw` / `sag_search_by_llm` / 其它工具。

## 验收

1. `bun run build` 生成 `packages/ai/agent-tools/dist`（含 `.d.ts`/`.d.ts.map`）。
2. `bun run gates` 全绿（tsc、全部测试、每包覆盖率 ≥90%、example typecheck、node smoke）。
3. 包名 `@needle/agent-tools` 可按包名 import，导出 `webFetchTool`、`webSearchTool`、`createSagTool`、
   `registerWebTools`、三个工具名常量与 `SearchUnavailableError`。
4. `packages/ai/agent-tools` 出现在 `bun run coverage` 的逐包报告里且 ≥90%。
5. 除归档/历史 docs 外，新包源码不引用 teacher 路径或 teacher 业务模块。
