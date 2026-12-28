<!-- change-id: 12-28T16-56-tool-output-description-from-schema created: 2026-12-28T16:56:00+08:00 -->

# 12-28T16-56-tool-output-description-from-schema

## 需求
模型侧工具 `description` 里的「出参形状」那段手写文案，改成从 `structuredOutputSchema` 自动渲染，
schema 是唯一真源；改字段时描述跟着变，不再两处手改。

## 现状
- `web_search`、`web_fetch`、`sag_search` 三个工具的 `description` 里手写了输出形状（如 `web_search` 的
  「每条含标题、URL、摘要（正文）、发布时间（有则给出）」）；同一批字段在各自的 `*_STRUCTURED_OUTPUT_SCHEMA`
  里又写了一遍字段名与 `description`。
- pi-schema 的 schema 是普通 JSON Schema 对象（`type` / `properties` / `required` / `items` / `description`），
  可直接遍历。
- 程序侧（code mode）的声明已自动由 schema 渲染，不需要改；本次只管模型侧 `description`。

## 范围
- 新增 `packages/ai/src/agent-tools/lib/describe-output.ts`：一个纯函数（如 `describeOutput(schema)`），
  输入 JSON Schema，输出一句中文文案：逐个字段给出 `字段名（类型，必选/可选）：字段 description`；
  数组展开一层元素的字段（`results[].title` 形式）；嵌套对象按字段 `description` 顺带展开，深度上限 2，
  超出只写类型不展开。字段顺序与 schema 属性顺序一致；缺 `description` 的字段只写类型。
- 三个工具的 `description`：保留给模型的文本输出说明（`output` 文本长什么样），删掉手写的出参字段清单，
  改为在构造 `description` 时拼上 `describeOutput(<structuredOutputSchema>)`（同一常量，单源）。
- 从 barrel 导出新函数（如属于 lib 对外面则照现有 lib 导出习惯）。
- 测试：`packages/ai/test/describe-output.test.ts` 覆盖标量 / 可选 / 数组嵌套 / 对象一层 / 深度截断 / 缺 description；
  三个工具各有一条测试断言其 `description` 包含由自己 schema 渲染出的字段名与字段 description。
- 重建 `packages/ai/dist`。

## 不做
- 不改 `structuredOutputSchema` 字段本身、`structuredOutput` 返回值、`output` 文本、`details`、错误路径、参数 schema。
- 不改 `web_search` 的 `searchTraceOf` / `jsonDetailsOf` 等逻辑。

## 验收
1. `bun run build:ai`、`bun run gates`、`bun run lint` 通过。
2. 三个工具的 `description` 中字段形状来自 schema：测试里删改 schema 字段的 `description` 能反映到渲染结果（由 helper 单测 + 工具测试共同钉住）。
