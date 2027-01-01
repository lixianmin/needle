<!-- change-id: 01-01T18-19-jev-tiny-provider created: 2026-01-01T18:19:00+08:00 -->

# 01-01T18-19-jev-tiny-provider

## 需求
teacher 请求：`@needle/ai` 的 jev 分类模型加第三个 provider kind `tiny`，接本机 System One 服务
`tiny-decision-1.1b`（单机 `127.0.0.1:5008`，无鉴权）。

实测响应形状：`POST http://127.0.0.1:5008/v1/systemone` →
`{"model":"tiny-decision-1.1b","answers":{"q1":{"type":"noul","noul":0.537,"confidence":0.075}},
"usage":{"input_tokens":109,"evaluated_candidates":1,"output_tokens":0},"latency_ms":160.61}`，
与 pi-ai `typesafeSystemOneApi` 解析（`answers.<key>.type === "noul"`、`noul`）匹配。

## 范围
1. `packages/ai/src/providers/jev.ts`：
   - `JevProviderKind = "siliconflow" | "opencode" | "tiny"`；`jevKindOf` 认 `tiny`（大小写/空白不敏感；
     空串与拼错仍按 siliconflow）。
   - 新 `createTinyJevProvider()`：id `tiny`、baseUrl `http://127.0.0.1:5008/v1`（typesafeSystemOneApi
     拼 `/systemone` 即 `/v1/systemone`）、model id `tiny-decision-1.1b`、`type: "classifier"`、
     `api: "typesafe-system-one"`、`input: ["text"]`、`contextWindow: 32768`、cost 全 0；鉴权不拒绝占位 key
     （服务端不查 Authorization；`envApiKeyAuth` 可挂 `TINY_API_KEY` 但 `JevClassifier` 要求 apiKey 非空由调用方传
     占位串如 `"tiny-local"`）。
   - `createJevModels` 注册该 provider；`jevModelOf` 映射 `tiny → { providerId: "tiny", modelId: "tiny-decision-1.1b" }`。
   - 从 `providers/index.ts` 导出新增函数/常量（照 siliconflow 现有导出习惯）。
2. `packages/ai/src/agent-tools/sag/trace.ts`：`EVIDENCE_THRESHOLDS` 加 `tiny: 0.5`（与 siliconflow 同）。
3. 测试：
   - `jevKindOf("tiny")` → `"tiny"`；空串/拼错仍 siliconflow。
   - `jevModelOf(models, "tiny")` 返回 tiny provider / model id / baseUrl / api。
   - `JevClassifier` 走 tiny：fake fetch 断言 URL 为 `.../v1/systemone`，解析 `noul` 得 probability；
     apiKey 用占位串 `"tiny-local"` 不报缺 key（无会话 id 要求）。
   - `evidenceThresholdOf("tiny") === 0.5`。
4. 重建 `packages/ai/dist`。

## 不做
- 不改 siliconflow / opencode 的模型与阈值；不改 teacher 仓代码（teacher 侧自行并行做 TinyClient 等）。
- 不改 `sag-search.ts` 的会话要求（opencode 专属）。

## 验收
1. `bun run build:ai`、`bun run gates`、`bun run lint` 通过。
2. 合并发布后回 teacher 编排者（c5b5e32f）版本号与提交 sha。
