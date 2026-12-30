<!-- change-id: 12-31T07-44-web-fetch-raw-html created: 2026-12-31T07:44:00+08:00 -->

# 12-31T07-44-web-fetch-raw-html

## 需求
my.clock 请求（a5284b9f）：`web_fetch` 增加可选参数 `raw`（boolean，默认 false）。
`raw: true` 且响应为 `text/html` 时，返回**解码后的原始 HTML**（不经过 `htmlToText`，保留 `<script>` / `<style>`）；
默认仍返回纯文本。用于按页面 script 调用的接口写脚本。

不变的约束：`maxChars` 截断、5 MiB 读取上限、15s 超时、来源标记（`sourceMark` 首行元信息）、
URL/凭据校验（`urlCheck`）、非文本类型报不支持、非 2xx 报失败。
`raw: true` 对非 HTML（text/plain、json 等）不改变结果。
工具描述与入参 schema 同步写清 `raw` 用途（看页面源码含 script）。

## 范围
- `packages/ai/src/agent-tools/web-fetch.ts`：
  - `FETCH_PARAMS` 加 `raw: opt(bool({ description: ... }))`（默认 false 语义写进 description）。
  - `description` 补 `raw` 用途说明。
  - `fetchOf` 透传 `raw`。
- `packages/ai/src/agent-tools/lib/page.ts`：`fetchPage` 增加 `raw?: boolean`（或 options 参数，按现有风格）；
  `kind === "html" && raw !== true` 才 `htmlToText`，否则 body = 解码原文；`shapeFetch` 首行元信息与截断不变。
- `packages/ai/src/agent-tools/lib/html.ts`：如 `contentKind` 需复用则不动；只在必要时改。
- 测试 `packages/ai/test/web-fetch.test.ts`：①默认（及 raw 缺省）HTML 仍转纯文本、无 script；②`raw: true` HTML 返回原文含
  `<script>` / `<style>` 与元信息首行；③`raw: true` 非 HTML 与不开 raw 相同；④`raw: true` 仍按 maxChars 截断；
  ⑤入参 schema 含 raw 布尔与描述。
- 重建 `packages/ai/dist`。

## 不做
- 不改 `web_search` / `sag_search`；不改结构化出参字段（`text` 仍是那个字符串）；不改超时/字节上限/校验逻辑。

## 验收
1. 新增测试全绿；`bun run build:ai`、`bun run gates`、`bun run lint` 通过。
2. 升 patch 版本（由 merge 写），发布后通知 my.clock 编排者（版本号 + 提交 sha + dist 产出方式）。
