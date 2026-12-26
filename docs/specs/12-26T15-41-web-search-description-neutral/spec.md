<!-- change-id: 12-26T15-41-web-search-description-neutral created: 2026-12-26T15:41:00.000+08:00 -->

# web_search 工具描述改为通用搜索口径，不展开 DeepSeek 细节

## 出处

人类 2026-12-26 指令：`packages/ai/agent-tools/src/web-search.ts` 的功能主要是搜索，跟是不是
DeepSeek 没关系，`description` 中不必描述太多 DeepSeek 相关内容。

## 现状（已核）

- `webSearchTool` 的 `description` 现为：「走 DeepSeek 搜索（POST https://api.deepseek.com/v1/tools/search）搜一次网页：
  每条给标题 / URL / 正文 / 发布时间，正文按 summary → snippet → content 三级兜底，整体截断到 20000 字符
  （入参只有 query / count，条数夹在 1～10，不开放 maxChars，免得把上下文交给调用方随手放大）。
  密钥只从环境变量 DEEPSEEK_API_KEY 读、只进 Authorization 头，不进日志与回执；没配 key 直接报错，不回落到别的搜索源。
  空结果明确说「无结果」。」
- 该描述是模型可见的工具说明，混入服务商、端点、环境变量名、鉴权头等实现细节，与工具能力无关。
- 底层实现仍走 DeepSeek 搜索接口（`lib/fetch-search.ts`），本单不改实现与协议。

## 范围

1. 重写 `web-search.ts` 的 `description` 为通用搜索工具说明：
   - 说明用途：搜索网页获取相关结果；
   - 返回内容：每条含标题、URL、摘要（正文）、发布时间（有则给）；
   - 参数与限制：`query` 搜索词，`count` 返回条数（默认 5，上限 10），结果整体截断；
   - 无结果时明确说明；出错时返回可读原因。
   - 去掉 DeepSeek 品牌、接口 URL、`DEEPSEEK_API_KEY`、Authorization 头、「summary → snippet → content 三级兜底」
     之类实现细节。
2. 同步检查 `SEARCH_PARAMS` 的 `query` 描述（可保持「搜索词」或改「搜索词 / 问题」），测试同步；
   `MISSING_KEY_REASON` / 日志仍可保留真实实现所需的具体文案，不在本单强改。
3. 不改搜索实现、不改 `searchWeb`/`lib/fetch-search.ts`、不改返回字段名、不改参数 schema。

## 不做

- 不改 provider、不改 key 来源、不改错误文案里的实现事实。
- 不改 teacher、不改版本号（merge 写）。

## 验收

- `bun run gates` 全绿。
- `web_search` 的 `description` 不再包含 `DeepSeek`、`api.deepseek.com`、`DEEPSEEK_API_KEY`、`Authorization` 等实现细节，
  且保留用途 / 返回字段 / 条数默认与上限 / 无结果说明等对模型有用的事实。
