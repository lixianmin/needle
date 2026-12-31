<!-- change-id: 12-31T08-39-web-fetch-js-content-types created: 2026-12-31T08:39:00+08:00 -->

# 12-31T08-39-web-fetch-js-content-types

## 需求
my.clock 实测：`web_fetch` 抓 `/remote.js` 报「不支持的内容类型 application/javascript; charset=utf-8」。
`contentKind` 现只放 `text/*`、`application/json`、`application/xml`；要把 JS/ECMAScript 按纯文本放行。

## 范围
- `packages/ai/src/agent-tools/lib/html.ts` 的 `contentKind`：以下 5 个 media type 返回 `"text"`：
  `application/javascript`、`text/javascript`、`application/x-javascript`、`application/ecmascript`、`text/ecmascript`。
  （`text/*` 已覆盖 `text/javascript`/`text/ecmascript`，显式列出无妨。）
- 测试：`packages/ai/test/`（html/contentKind 现有测试处）补上述类型的 `contentKind` 断言与一条 web_fetch 抓 JS 成功的用例。
- 重建 `packages/ai/dist`。

## 不做
- 不加 raw（已回滚）；不改其它类型判断、截断、超时、校验。
- 不改 version（merge 写）。

## 验收
1. `bun run build:ai`、`bun run gates`、`bun run lint` 通过。
2. 合并后回 my.clock 编排者（a5284b9f）新版本号与提交 sha。
