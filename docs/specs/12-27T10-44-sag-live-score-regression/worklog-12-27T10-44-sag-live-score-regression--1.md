# 12-27T10-44-sag-live-score-regression--1 工作日志

## 第 1 轮

### 本轮做了什么

1. 确认 `SILICONFLOW_API_KEY` 存在（只检查非空，未打印/落盘）；`OPENCODE_API_KEY` 缺失。
2. 从 teacher fixtures（`multihoprag-queries.json` / `multihoprag-corpus.json` / `hotpot-rows.json` /
   `musique-rows.json`）构造 3 query × 5 候选回归集：
   `q1-multihoprag`、`q2-hotpot`、`q3-musique-round2`（第二轮，evidence 带 `previousScore`，state 含
   `evidence_score_note`）。
3. 用 main `bd12fb3` 的 `@needle/ai/node`（`EvidenceJudge` + `JevClassifier`，`clientKind: "siliconflow"`，
   模型 `Kev-4b`，`retries: 0`，不传 `requestId` 不写 `logs/llm`）向 `https://api.siliconflow.cn/v1/systemone`
   发新 payload；并用直接 POST 旧形状（`state` JSON 字符串、`type: "noul"`、`instructions` 对象）做同批对照。
4. 编写 `docs/specs/12-27T10-44-sag-live-score-regression/report.md`，包含请求记录、分数对照表、统计、排序变化与结论。

### 关键判断与理由

1. **新路径 `usage` 通过包装 `fetchImpl` 从原始响应读取。** `JevClassifier.noul` 不向外暴露 `usage`，包装
   `fetchImpl` 克隆响应读取 `usage`，不改产品代码也不影响 pi-ai 解析。
2. **新路径固定 `retries: 0`。** 保证请求数预算确定且出错即停；实际 6 次请求全部一次成功（attempts=1）。
3. **旧 payload 按 spec 精确构造。** `state` 为与 `EvidenceJudge.stateOf` 同内容的 JSON 字符串，
   `questions.<key>.instructions` 为旧结构化对象，`type` 为 `"noul"`，`model: "Kev-4b"`。
4. **脱敏。** 脚本对结果统一替换 key 与 Bearer token；报告不含 Authorization header 或明文 key。

### 没做成的事与原因

- `OPENCODE_API_KEY` 不在环境变量里，opencode-go 未做线上回归（已在报告注明）。
- 未跑任何变异命令（交 `merge` 的 kick 轮验证）。
- 未修改 `packages/**`、`scripts/**`、版本号、teacher fixtures，也未提交 `spec.md` / `tasks.md`。

### 门禁与测试结果

- 线上回归执行：`bun /tmp/sag-live-score-regression.ts` → 退出码 0；6 次请求（新 3 + 旧 3）全部 HTTP 200、
  attempts=1；用量 input 4,711 / output 748 tokens，估算费用 < $0.0003（预算 < $0.05、≤12 次）。
- 统计：max abs diff `0.1063`，mean `0.05408`，p95 `0.1063`（nearest-rank），diff>0.05 共 `7/15`。
- 相关单测：`bun run test packages/ai/test/judge.test.ts packages/ai/test/jev-judge.test.ts packages/ai/test/jev.test.ts packages/ai/test/sag-entries.test.ts`
  → 36 pass / 0 fail，退出码 0。
- `bun run gates:fast` → 1519 pass / 0 fail（107 files），退出码 0（仅文档变更）。
- 临时文件 `/tmp/sag-live-score-regression.ts`、`/tmp/sag-live-score-results.json`、`/tmp/sag-live-run.out`、
  `/tmp/sag-live-run.err` 已清理；`docs/specs/12-27T10-44-sag-live-score-regression/` 中扫描确认无 key。

### nit

- 无。

### 交付 HEAD 短 sha

见 `.delivered`。

## 第 2 轮

### 本轮做了什么

1. 选 `q2-hotpot` 做重复性验证：旧 payload 连跑 2 次、新 payload 连跑 2 次，记录每次分数与 usage。
2. 做 2×2 形状隔离：在 `q2-hotpot` 上补测 `state=string + instructions=string` 与
   `state=object + instructions=object` 两个混合形态，共 6 次请求（≤10 预算）。
3. 在 `report.md` 追加第 7 节、在 worklog 追加本轮记录：重复性 noise、各形状分数表、单因子效应与差异归因结论。

### 关键判断与理由

1. **同 payload 重复调用逐位一致**：旧两次与新一轮的 q2 旧分完全相同（max diff = 0），新两次与第 1 轮 q2
   新分完全相同（max diff = 0），noise = 0，因此新老分数差由 payload 形状导致，不是随机波动。
2. **state 与 instructions 形状都参与差异**：instructions 对象→字符串平均 abs mean `0.12546`
   （signed `-0.10282`，倾向降分），state 字符串→对象平均 abs mean `0.09388`（signed `+0.08964`，倾向抬分）。
   两者部分抵消，旧→新净 abs mean `0.07182`，max `0.1063`。
3. **不归因单一字段**：instructions 平均绝对效应略大，但两者同量级且有交互；q2 的 top-1 翻转在所有三个
   非旧形状中均出现。所有请求 HTTP 200、attempts=1。
4. **脱敏与清理**：脚本对输出替换 key/Bearer；`/tmp/sag-live-round2.ts`、结果 json 与 out/err 已清理，
   文档扫描无 key。

### 没做成的事与原因

- 未改产品代码、版本号、teacher，也未改 `spec.md` / `tasks.md`；未跑任何变异命令。

### 门禁与测试结果

- 线上补充回归：`bun /tmp/sag-live-round2.ts` → 退出码 0；6 次请求全部 HTTP 200、attempts=1；
  input 4,410 / output 783 tokens，估算费用约 $0.000185。
- 重复性：旧 max diff 0，新 max diff 0。
- 单因子效应：instructions 平均 abs mean `0.12546`，state 平均 abs mean `0.09388`；旧→新净 abs mean
  `0.07182` / max `0.1063`。
- 相关单测：`bun run test packages/ai/test/judge.test.ts packages/ai/test/jev-judge.test.ts packages/ai/test/jev.test.ts packages/ai/test/sag-entries.test.ts`
  → 36 pass / 0 fail，退出码 0。
- `bun run gates:fast` → 1519 pass / 0 fail（107 files），退出码 0。

### nit

- 无。

### 交付 HEAD 短 sha

见 `.delivered`。
