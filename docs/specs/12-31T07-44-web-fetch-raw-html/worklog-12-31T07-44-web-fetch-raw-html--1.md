# worklog：12-31T07-44-web-fetch-raw-html / 1

## 第 1 轮

### 本轮做了什么

`web_fetch` 增加可选 `raw` 布尔参数（默认 false）。`FETCH_PARAMS` 加 `raw` 与描述，工具 description
补 raw 用途，`fetchOf` 透传 raw 到 `fetchPage`；`fetchPage` 仅在 `kind === "html" && raw !== true`
时走 `htmlToText`，否则 body 用解码原文；重建 `packages/ai/dist`。`web-fetch.test.ts` 补 5 组断言：
schema 含 raw 布尔与描述、默认 HTML 仍转纯文本、raw:true HTML 保留 `<script>` / `<style>` 与首行元信息、
raw:true 非 HTML 与默认一致、raw:true 仍按 maxChars 截断。

### 关键判断与理由

`fetchPage` 的 `raw` 加在 `cancel` 之后作为第 5 个可选参数，保持既有 `fetchPage(impl, url, maxChars,
cancel?)` 调用点不破，既有 `fetch.test.ts` 无需改动。仅 HTML 分支判断 `raw !== true`，非 HTML 不受影响；
`shapeFetch` 首行元信息与截断、读取上限、超时、校验、非文本 / 非 2xx 报错路径均未改。

### 没做成的事与原因

无。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test/web-fetch.test.ts packages/ai/test/fetch.test.ts`
  → 72 pass / 0 fail，退出码 0。
- `bun run build:ai` → 退出码 0。
- `bun run gates:fast`（写 worklog 前）→ 退出码 0，1656 pass / 0 fail。
- `bun run gates:fast`（写 worklog 后）→ 退出码 0，1656 pass / 0 fail。

### 交付 HEAD 短 sha

见 `.delivered`。
