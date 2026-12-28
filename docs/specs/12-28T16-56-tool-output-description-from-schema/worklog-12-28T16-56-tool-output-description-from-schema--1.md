# worklog：12-28T16-56-tool-output-description-from-schema / 1

## 第 1 轮

### 本轮做了什么

新增 `packages/ai/src/agent-tools/lib/describe-output.ts`，从 pi-schema 的 JSON Schema 渲染出参字段清单；
`web_search` / `web_fetch` / `sag_search` 的 `description` 改为在构造时拼上各自 structuredOutputSchema 的
渲染结果，删掉 `web_search` 手写的出参字段清单；barrel 导出 `describeOutput`，新增 helper 单测并更新
三个工具测试；重建 `packages/ai/dist`。

### 关键判断与理由

1. 渲染格式为 `字段名（类型，必选/可选）：description`，字段间用 `；` 分隔；缺 description 时只保留
   `字段名（类型，必选/可选）`，字段顺序按 schema `properties` 顺序。
2. 数组展开一层元素字段为 `results[].title`；嵌套对象展开一层为 `meta.pages`；深度上限 2（顶层字段第 1 层），
   更深的字段只写类型不展开。
3. `rounds` 这类 `union([lit(1), lit(2)])` 无 `type`，按 `anyOf` 分支与 `const` 推断为 `integer`。
4. 三个工具保留原有给模型看的文本 output 说明，只在末尾追加 `出参：${describeOutput(<同一 schema 常量>)}`。
5. 更新既有 `sag_search` 测试里「description 不含页码」的旧断言：schema 渲染后 `page` 的字段说明就是
   `页码（解析不出为 0）`，按新单口径应当出现。`web_search` 旧断言中的 `URL` 改成 schema 里的 `结果链接`。

### 没做成的事与原因

无。

### 门禁与测试结果

- 相关单测：`bun test packages/ai/test/describe-output.test.ts packages/ai/test/web-search.test.ts
packages/ai/test/web-fetch.test.ts packages/ai/test/sag-search.test.ts` → 46 pass / 0 fail，退出码 0。
- `bun run build:ai` → 退出码 0。
- `bun run gates:fast`（写 worklog 前）→ 退出码 0，1644 pass / 0 fail。
- `bun run gates:fast`（写 worklog 后）→ 退出码 0，1644 pass / 0 fail。

### 交付 HEAD 短 sha

见 `.delivered`。

## 第 2 轮

### 本轮做了什么

按评审 nit 返修：标量数组元素把 items 的 description 一并带上，类型写成 `string[]`；合并
`web-fetch.test.ts` 的 `@earendil-works/pi-schema` import；补齐 `type` 数组与 `const` 的
null / 非整数 number 用例；重建 `packages/ai/dist` 并跑全量 `bun run gates`。

### 关键判断与理由

1. 标量数组只在没有自身 description 时回落到 items 的 description；对象数组仍保持 `array` 类型，
   元素字段按 `results[].x` 展开。
2. `sag_search` 的 `queries` / `evidenceIds` 现在分别渲染为 `queries（string[]，必选）：一条检索查询`、
   `evidenceIds（string[]，必选）：证据单元标识`，对应测试已更新。
3. 新增 type 数组、`const: null`、非整数 number、字符串 const 用例，helper 单文件行覆盖 98.08%。

### 没做成的事与原因

无。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test/describe-output.test.ts packages/ai/test/web-search.test.ts
packages/ai/test/web-fetch.test.ts packages/ai/test/sag-search.test.ts` → 48 pass / 0 fail，退出码 0。
- `bun run build:ai` → 退出码 0。
- `bun run gates`（全量）→ 退出码 0，1646 pass / 0 fail，行覆盖每包 ≥ 90%（`packages/ai` 98.93%）。
- `bun run gates:fast`（写本轮 worklog 后）→ 退出码 0，1646 pass / 0 fail。

### 交付 HEAD 短 sha

见 `.delivered`。

## nit

- `packages/ai/src/agent-tools/lib/describe-output.ts`:78 标量数组元素 description 被丢弃。
- `packages/ai/test/web-fetch.test.ts`:9 `@earendil-works/pi-schema` 拆成两条 import 且顺序不对。
- `packages/ai/test/describe-output.test.ts` type 数组分支、`constType` 的 null 与非整数 number 分支无用例。
- worklog 验收处只记了 `gates:fast`，缺实际跑过的全量 `bun run gates`。
