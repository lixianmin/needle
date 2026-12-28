<!-- change-id: 12-28T16-19-agent-tools-structured-output created: 2026-12-28T16:19:00+08:00 -->

# 12-28T16-19-agent-tools-structured-output

## 需求
给三个联网 / 检索工具（`web_search`、`web_fetch`、`sag_search`）补结构化出参：
声明 `structuredOutputSchema`，`execute` 返回经过校验的 `structuredOutput`。

## 依据（出参 schema 在哪里）
- 入参那个 `Tool` 接口在 `@earendil-works/pi-ai`（provider 线上的声明格式，只有 `parameters`）。
- 出参在 `@earendil-works/pi-durable` 的 `ToolRegistration`（它扩展 `Tool<TParameters>`）：
  `dist/harness/types.d.ts:381` `readonly structuredOutputSchema?: object;`；
  `execute` 返回的 `ToolExecutionResult` 同文件 `:161` `structuredOutput?: JsonValue`，
  `:184` `NestedToolExecutionResult.structuredOutput`。
  框架用 pi-schema 校验；嵌套调用校验失败给 `invalid_structured_output` 错误，模型调用丢结构留文本并给宿主报告。
- 消费方：code mode 的 `describe()` 把 `structuredOutputSchema ?? TEXT_OUTPUT_SCHEMA` 作为 `outputSchema` 给调用程序的 API 清单；
  内建工具（`bash`、`read`）已经这样声明。

## 范围
- `packages/ai/src/agent-tools/web-search.ts`：`structuredOutputSchema` = `{ count, results: [{ title, url, snippet, publishedAt? }] }`（与现 `jsonDetailsOf` 同形状）；`execute` 返回 `structuredOutput`。
- `packages/ai/src/agent-tools/web-fetch.ts`：`structuredOutputSchema` 覆盖抓取回执里程序需要的字段（url、status、contentType、bytes、text / 截断标记，按 `lib/page.ts` 的 `FetchReceipt` 定）；`execute` 返回 `structuredOutput`。
- `packages/ai/src/agent-tools/sag-search.ts`：`structuredOutputSchema` 覆盖 `sag_search` 的结构化结果（ok / hits 摘要 / queries / rounds / evidenceIds 按现有 outcome 字段裁剪）；`execute` 返回 `structuredOutput`。
- 对应测试：`packages/ai/test/web-search.test.ts`、`web-fetch.test.ts`、`sag-search.test.ts`（或包内现有检索测试）钉住 ① 返回值通过 `structuredOutputSchema` 校验；② 字段与形状（不靠 `toMatchObject` 放 undefined）。
- 重建 `packages/ai/dist`。

## 不做
- 不改 `output` 文本与 `details`（模型与 UI 通道保持不变；`structuredOutput` 是第三条通道）。
- 不改错误路径：失败仍按现写法抛错，不新增错误形状的 structuredOutput。
- 不改参数 schema 与工具描述。

## 验收
1. 单测断言三个工具的 `structuredOutputSchema` 存在且返回值经 pi-schema 校验通过；形状不匹配时能被校验拒（至少一个反例）。
2. `bun run build:ai`、`bun run gates`、`bun run lint` 通过。
