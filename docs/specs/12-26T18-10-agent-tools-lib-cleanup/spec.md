<!-- change-id: 12-26T18-10-agent-tools-lib-cleanup created: 2026-12-26T18:10:37.708+08:00 -->

# 整理 @needle/agent-tools 的 lib 分层；providers 拆成同级包 @needle/ai-providers

## 出处

人类 2026-12-26 反馈：
1. `packages/ai/agent-tools/src/lib/fetch-search.ts` 是为 DeepSeek 搜索服务的，却 import 了 `fetch-html`，太乱；
   工具壳要留在包顶层（包本身就是 `agent-tools`，不要放进 `tools/` 子目录）；其余实现该精简的精简、该调整的调整。
2. 把 `providers` 目录放到跟 `agent-tools` 同一级的位置（人类明确选第 1 种：`packages/ai/providers/` 作为与
   `packages/ai/agent-tools/` 并列的独立 workspace 包）。

## 现状（已核）

- `packages/ai/agent-tools/src/` 顶层：`index.ts`、`deps.ts`、`names.ts`、`web-fetch.ts`、`web-search.ts`、
  `sag-search.ts`，以及 `sag/` 内核与 `lib/`。
- `src/lib/` 按 `fetch-*` 前缀堆在一起：
  - `fetch-url.ts`：`Failure` / `fail`、通用常量、`urlCheck` / `nextHop` / `redactUrl` / `sourceMark`；
  - `fetch-page.ts`：`FetchImpl` / `FetchReceipt`、`requestOnce` / `readBodyCapped`、`fetchPage` / `clampMaxChars`；
  - `fetch-html.ts`：`contentKind` / `htmlToText` / `truncate` / `shapeFetch`；
  - `fetch-search.ts`：DeepSeek 搜索请求/解析/渲染（`deepseekKey` / `searchRequest` / `shapeSearch` / `searchWeb` / `clampCount`）；
  - `fetch.ts`：以上全部重导的 barrel。
- 依赖错位：`fetch-search.ts` 仅从 `fetch-html.ts` 借通用 `truncate`，从 `fetch-page.ts` 借 HTTP 管线，
  从 `fetch-url.ts` 借常量与 `fail`——没有走任何 HTML 转文本逻辑。
- `src/sag/providers/`（`http.ts` / `index.ts` / `llm-log.ts` / `opencode.ts` / `siliconflow.ts` / `system-one.ts`）
  只依赖 `@needle/logo` 与 node 内置模块，与 `sag/` 内核没有反向依赖。
- 测试 `test/fetch.test.ts`、`test/web-fetch.test.ts` 直接 import `../src/lib/fetch.js`；`opencode.test.ts`、
  `siliconflow.test.ts` 测 providers；`search.test.ts` / `retrieve.test.ts` / `judge.test.ts` 用 `SiliconflowClient`
  等做测试替身。
- 根 `package.json`：workspaces = `["packages/*", "packages/ai/agent-tools"]`；build 链串了 `build:agent-tools`；
  `test/build-fresh.test.ts` 的 `PACKAGES` 逐包列了 dist 一致性；`.githooks/pre-commit` 用 `packages/*/*/package.json`
  与 `packages/*/*/dist` 通配；`scripts/workspaces.ts` 支持 `目录/*` glob；`check-coverage.ts` 对每个有 src 的包要求 ≥90%。

## 范围

### 1. 工具留在顶层，不建 tools 目录

- `src/web-fetch.ts`、`src/web-search.ts`、`src/sag-search.ts` 保持在 `src/` 顶层（路径与文件名不变）。

### 2. `src/lib/` 按职责拆开（目标布局，可合理微调）

- `lib/result.ts`：`Failure` / `fail`
- `lib/limits.ts`：长度/条数/超时/响应上限/重定向常量、`DEEPSEEK_SEARCH_URL` / `DEEPSEEK_KEY_ENV` / `MISSING_KEY_REASON`
- `lib/http.ts`：`FetchImpl` / `FetchReceipt` / `requestOnce` / `readBodyCapped`
- `lib/text.ts`：`truncate`（通用截断，不再住 `fetch-html.ts`）
- `lib/html.ts`：`contentKind` / `htmlToText` / `shapeFetch`
- `lib/page.ts`：`fetchPage` / `clampMaxChars`
- `lib/url.ts`：`urlCheck` / `nextHop` / `redactUrl` / `sourceMark`
- `lib/deepseek-search.ts`（原 `fetch-search.ts`）：`deepseekKey` / `searchRequest` / `shapeSearch` / `searchWeb` / `clampCount`
- 删除 `lib/fetch.ts` barrel；内部 import 直接指向具体模块。
- 精简授权：删掉没有调用者的**内部**导出、重复常量/重复说明与冗余中间层。
- `lib/deepseek-search.ts` 只依赖 `text` / `http` / `limits` / `result`，不依赖 `html` / `page` / `url`。
- `src/index.ts` 对外导出的名字、参数与行为全部不变；工具 schema、日志文案、错误文案不变。
- `src/` 与 `test/` 的 import 同步更新；重建 `packages/ai/agent-tools/dist`。

### 3. 新建 `@needle/ai-providers` 包，与 `agent-tools` 同级

- 新包 `packages/ai/providers/`，包名 `@needle/ai-providers`：
  - `src/` 为原 `agent-tools/src/sag/providers/` 的六个文件（`index.ts` / `http.ts` / `llm-log.ts` /
    `opencode.ts` / `siliconflow.ts` / `system-one.ts`），逐条导出不变；`package.json`、`tsconfig.build.json`、
    `dist/`（重建后提交）。
  - 原 `packages/ai/agent-tools/src/sag/providers/` 目录删除。
- 接线：
  - 根 `package.json`：workspaces 加 `packages/ai/*`（替换逐条列 `packages/ai/agent-tools`）；
    新增 `build:ai-providers`，并把 `build:ai-providers` 串进 `build`（在 `build:agent-tools` 之前）；
    devDependencies 加 `@needle/ai-providers: workspace:*`。
  - `packages/ai/agent-tools/package.json`：dependencies 加 `@needle/ai-providers: workspace:*`。
  - `test/build-fresh.test.ts`：`PACKAGES` 加 `["packages/ai/providers", "bun run build:ai-providers"]`。
  - 确认 `scripts/workspaces.ts` / `check-coverage.ts` / `.githooks/pre-commit` / `tsconfig.json` include 对新包生效；
    `bun install` 刷 `bun.lock`。
- 引用更新：
  - `agent-tools/src/sag/index.ts` 从 `@needle/ai-providers` 重导原来那批导出名；`agent-tools/src/index.ts`
    对外导出的名字保持不变。
  - provider 自己的测试（`opencode.test.ts`、`siliconflow.test.ts`）移到 `packages/ai/providers/test/`；
    `agent-tools/test/` 里其余用到 `SiliconflowClient` 等替身的测试改 import `@needle/ai-providers`。
  - 新包测试不访问真实网络；新包 src 行覆盖率 ≥90%。

## 验收

- `src/lib/` 下不再有 `fetch-*.ts` 与 `fetch.ts`；`deepseek-search.ts` 不 import html 相关模块。
- 工具文件仍在 `agent-tools/src/` 顶层；`agent-tools/src/sag/providers/` 已不存在。
- `packages/ai/providers/` 是与 `packages/ai/agent-tools/` 同级的 workspace 包，`bun install` 后 `@needle/ai-providers` 可解析。
- 现有测试全绿、`bun run gates` 全绿；两包 `dist` 与源码一致；对外导出名与行为不变。

## 不做

- 不改 `src/sag/` 内核行为、不改 `sag-search.ts` 行为。
- 不改工具行为 / schema / 日志文案；不改 `package.json` 版本号；不动其它包。
- 不做与本单无关的重构或格式化。
