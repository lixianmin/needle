# worklog：jev 增加 tiny provider（任务组 1）

## 轮次 1（2026-01-01）

### 本轮做了什么

`packages/ai/src/providers/jev.ts` 增加 `tiny` 厂商：`JevProviderKind` 加 `"tiny"`，
`jevKindOf` 认 `tiny`，新增 `createTinyJevProvider()` 并注册进 `createJevModels()`，
`jevModelOf` 映射 `tiny → tiny/tiny-decision-1.1b`；`providers/index.ts` 导出新工厂；
`trace.ts` 的 `EVIDENCE_THRESHOLDS` 加 `tiny: 0.5`。补齐 provider 与 `JevClassifier` 的 tiny 断言，
重建 `packages/ai/dist`。

### 关键判断与理由

- `createTinyJevProvider()` 沿用 siliconflow 的结构：`api: "typesafe-system-one"`、`input: ["text"]`、
  `contextWindow: 32768`、cost 全 0，baseUrl 填 `http://127.0.0.1:5008/v1`，transport 拼出
  `/v1/systemone`。auth 挂 `envApiKeyAuth("Tiny API key", ["TINY_API_KEY"])`：本机服务不查
  Authorization，但 pi-ai provider 必须声明 auth，`JevClassifier` 仍要求非空 apiKey，
  调用方传占位串 `tiny-local` 即可，不新增会话校验。
- 既有 opencode 会话校验、siliconflow/opencode 的模型与阈值、`sag-search.ts` 均未改。

### 没做成的事与原因

- 没跑任何变异命令；变异由 `merge` 的 kick 轮验证。
- 没跑全档 `bun run gates`（按派单要求交活只跑快档与相关单测，完整门禁由评审跑）。
- 未改 teacher 仓、version、AGENTS.md。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test/jev.test.ts packages/ai/test/jev-judge.test.ts packages/ai/test/trace.test.ts`
  → 39 pass / 0 fail（退出码 0）。
- `bun run build:ai` → 退出码 0（重建 `packages/ai/dist`）。
- `bun run gates:fast` → 退出码 0（1658 pass / 0 fail）。

### 交付 HEAD

见 `.delivered`（提交后写；短 sha 见文件内容）。

## 补记：worklog 写完后重跑快档门禁

- `bun run gates:fast`（首跑）→ 退出码 1：1 fail（`提交的 dist 与源码一致 > packages/ai/dist 不比源码旧`），
  rebase 改写源码 mtime 所致。
- `bun run build:ai` → 退出码 0。
- `bun run gates:fast`（重建 dist 后复跑）→ 退出码 0（1655 pass / 0 fail）。
