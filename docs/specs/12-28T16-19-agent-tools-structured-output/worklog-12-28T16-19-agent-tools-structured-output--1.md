# worklog：12-28T16-19-agent-tools-structured-output / 1

## 第 1 轮

### 本轮做了什么

给 `web_search`、`web_fetch`、`sag_search` 各声明 `structuredOutputSchema` 并在 `execute` 返回
`structuredOutput`；对应测试断言 schema 存在、返回值通过 pi-schema 校验、字段形状与反例；
测试替身 `runnerOf` 透出 `structuredOutput`；重建 `packages/ai/dist`。

### 关键判断与理由

1. **`web_search` 的 `structuredOutput` 与 `details` 同源。** 用 `jsonDetailsOf(searchTraceOf(...))`
   一份 trace，形状与 schema（`count` + `results[{title,url,snippet,publishedAt?}]`）一致，
   保留前 5 条、摘要截断与 URL 脱敏；`output` 文本未动。
2. **`web_fetch` 覆盖 `FetchReceipt` 成功态的全部字段。** `url`、`status`、`contentType`、`bytes`、
   `text`、`local`；`FetchReceipt` 没有单独的截断布尔，截断说明在 `text` 里。`details` 仍为空对象。
3. **`sag_search` 的 `hits` 取摘要。** 只给 `{unitId, page, score}`，另带 `evidenceIds`、
   `ok`、`queries`、`rounds`；失败态（`ok:false`）照样满足 schema，不新增错误形状。
4. **错误路径不动。** `web_search` / `web_fetch` 失败继续抛错，不返回结构化出参。

### 没做成的事与原因

- 没跑任何变异命令（由 `merge` 的 kick 轮验证）。
- 没动 `tasks.md`、版本号、`output` 文本、`details`、参数 schema 与 `AGENTS.md`。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test/web-search.test.ts packages/ai/test/web-fetch.test.ts
packages/ai/test/sag-search.test.ts` → 41 pass / 0 fail，退出码 0。
- `bun run build:ai` → 退出码 0，`dist` 已更新。
- `bun run gates:fast` → 退出码 0；1640 pass / 0 fail。
- 写完本 worklog 后的 `bun run gates:fast` → 退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`（本轮提交后的 HEAD 短 sha）。
