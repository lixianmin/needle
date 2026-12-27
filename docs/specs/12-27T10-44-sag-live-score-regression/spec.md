<!-- change-id: 12-27T10-44-sag-live-score-regression created: 2026-12-27T10:44:00.000+08:00 -->

# SAG 判分 payload 线上评分回归（SiliconFlow Kev-4b）

## 出处

人类 2026-12-27：`pi-ai-canonical-payload` 切了判分 payload 形状，要拿去线上做评分回归；key 从环境变量取。

## 现状（已核）

- main（bd12fb3）上 SAG 判分已切到 pi-ai 规范：本地构造 `ClassifierContext`（`state` 对象、`questions` 为
  `ClassifierBoolQuestion`：`type:"bool"`、`instructions` = 旧结构化 instructions 的 `JSON.stringify` 字符串、`criteria`），
  由 pi-ai `wireRequest` 发到线上时映射成 `type:"noul"`；`JevClassifier` 用 `createJevModels()` + `jevModelOf("siliconflow")`
  → provider `siliconflow` / 模型 `Kev-4b`，默认读 env 时由显式 `apiKey` 传入。
- 旧口径（切换前）：`state` 为 JSON 字符串、`questions.<key>` 为 `{ type:"noul", instructions: <对象>, criteria }`。
- 环境里有 `SILICONFLOW_API_KEY`（只确认存在；禁止打印/落日志/提交 key）。`OPENCODE_API_KEY` 不在环境变量里（若缺就注明未测）。
- 可复用的只读数据集（teacher，不要修改）：
  `/Users/xmli/me/code/teacher/scripts/eval/datasets/public/fixtures/multihoprag-corpus.json`、`multihoprag-queries.json`、
  `musique-rows.json`、`hotpot-rows.json`；或从中构造小候选集。

## 范围

1. 用当前 main 的 `@needle/ai/node`（`EvidenceJudge` / `JevClassifier`，apiKey 取 `process.env.SILICONFLOW_API_KEY`，
   `clientKind:"siliconflow"`，不写 `logs/llm`：不传 requestId/logStore 或 logStore 指向临时目录后清理）对真实
   SiliconFlow System One 接口（新路径走代码默认 URL `https://api.siliconflow.cn/v1/systemone`，model `Kev-4b`）跑评分。
2. 同一批输入构造「旧 payload」直接 POST 上述端点做对照：
   - body: `{ model: "Kev-4b", state: JSON.stringify({original_question, previously_retrieved_evidence:[...], evidence_score_note?}),
     questions: { "<key>": { type: "noul", instructions: { question: CRITERION, candidate_title, candidate_passage, candidate_heading? },
     criteria: { true: TRUE_CRITERION, false: FALSE_CRITERION } } } }`；
   - headers: `Authorization: Bearer <SILICONFLOW_API_KEY>`、`content-type: application/json`（key 不进输出）。
3. 数据集：从上述 fixtures 取 2–3 个 query，每个 query 取 5–10 条候选（覆盖相关/不相关段落）；至少包含 1 组
   「第二轮」：带 `previousScore` 的 evidence 列表（state 里有 `evidence_score_note`）。总请求数 ≤ 12 次，
   估算费用 < $0.05（Kev-4b $0.042/M input）；超预算停止并报告。
4. 对比指标（写入 `docs/specs/12-27T10-44-sag-live-score-regression/report.md` 与 worklog）：
   - 每次调用：HTTP 状态/是否成功、错误信息（脱敏，不含 key）、attempts；新路径的 usage（若有）；
   - 每个候选：旧分 vs 新分、绝对差；汇总 max/mean/p95 abs diff，diff>0.05 条数，排序/top-k 是否一致或发生变化；
   - 结论：新 payload 是否被真实接口接受、分数是否与旧口径等价/偏离多大；若新路径任何请求报错（400/401/422 等）或
     解析失败，停止后续调用并把完整（脱敏）响应写入报告。
5. 只做验证：不改 `packages/**`、`scripts/**` 产品代码（临时脚本放 `/tmp` 并清理）、不改版本号、不改 teacher。
   最终交付：`report.md` + worklog（在这张 change 下）；`bun run gates:fast` 绿（仅文档变更）。

## 验收

- 报告包含真实调用结果、旧/新分数对照表与统计、结论；日志/报告中不出现 key。
- `OPENCODE_API_KEY` 缺失时在报告写明「opencode-go 未做线上回归」。
