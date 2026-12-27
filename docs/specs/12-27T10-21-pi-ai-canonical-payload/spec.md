<!-- change-id: 12-27T10-21-pi-ai-canonical-payload created: 2026-12-27T10:21:00.000+08:00 -->

# SAG 判分切到 pi-ai 规范 payload 与类型

## 出处

人类 2026-12-27：线上 payload 切到 pi-ai 的规范形状；pi-ai 定义的是业界规范，特别是 opencode-go 应该一比一可用；
先跑测试验证。

## 现状（已核）

- `packages/ai/src/agent-tools/sag/types.ts` 里有 `SystemOneQuestion`（`type: "noul" | "choice" | "score"`，
  `instructions?: Record<string, unknown>`）、`SystemOneQuestions`、`NoulAnswer {key, truth}`、`SystemOneRequestOptions`。
- `sag/judge.ts`：`questionOf` 生成 `{ type: "noul", instructions: {question, candidate_title, candidate_passage, candidate_heading?}, criteria }`；
  `stateOf` 返回 `JSON.stringify({original_question, previously_retrieved_evidence, ...})`；`EvidenceJudge` 调 `client.noul(questions, state, options)`。
- `sag/jev.ts`：`JevClassifier.noul(questions, state, options)`；`_requestBatch` 把 `{ state: string, questions: noul }` 用
  `as unknown as ClassifierContext` 传给 `models.classify`，再用 `wireAnswersOf` 把 pi-ai 的规范化 answers 还原成旧 wire 形状；
  `_logNoulRequest` 写 `{model, state: string, questions}`，`_logNoulAnswer` 写旧 wire answers 形状；`onPayload`/`onResponse` 与重试逻辑已就位。

## 范围

1. **payload 切 pi-ai 规范形状**（`ClassifierContext`）：
   - `state`：`JsonObject` 对象直接传（不再 `JSON.stringify`）：`{ original_question, previously_retrieved_evidence, evidence_score_note? }`。
   - `questions`：pi-ai `ClassifierBoolQuestion`：`{ type: "bool", instructions: string, criteria: { true, false } }`；
     `instructions` 取旧结构化 instructions 的 `JSON.stringify(...)`（字段与顺序保持 `question / candidate_title / candidate_passage /
     candidate_heading?`），`criteria` 不变。pi-ai 的 `wireRequest` 会在发请求时把 `bool` 映射成线上 `noul`。
   - 不再做任何 `as unknown as ClassifierContext` 或 wire 形状还原（删 `wireAnswersOf` 与旧 noul answer 解析）；
     成功结果直接取 pi-ai `ClassifierResult.answers`（`Record<string, ClassifierBoolAnswer>`）。
2. **类型直接用 pi-ai**：
   - 删除 `sag/types.ts` 的 `SystemOneQuestion` / `SystemOneQuestions` / `NoulAnswer`；判分适配用 pi-ai 的
     `ClassifierContext` / `ClassifierQuestion` / `ClassifierBoolQuestion` / `ClassifierAnswer` / `ClassifierResult`。
   - `SystemOneRequestOptions` 改名 `JevRequestOptions`（保留 `deadlineAt` / `onAttempt` / `requestId`，这是 SAG 自有控制项）；
     更新 `sag-search.ts`、`sag/search.ts`、`sag/judge.ts`、`sag/jev.ts`、`sag/index.ts`、`src/node.ts` 与测试/导出。
   - `JevClassifier` 判分入口与 `EvidenceJudge` 按 pi-ai 类型回传（如 `Record<string, ClassifierBoolAnswer>` 或直接由
     `answers[key].probability` 取分）；`JudgeResult` / `Judge` / trace `attempts` 行为不变。
3. **日志与计算口径**：
   - `_logNoulRequest` 外置 `judge-<call>.json` 写规范化上下文 `{ model, state: object, questions: bool 形状 }`；
     `llm.request` 字段（requestId/call/kind:"noul"/model/messages/payloadBytes/payloadSha256/payloadWriteFailed）保持不变。
   - 成功时 `judge-<call>-answer.json` 写 pi-ai 规范化 answers（如 `{ candidate_1: { type: "bool", probability: 0.75 } }`）；
     `llm.response` 字段不变；token 估算、分批、contextTokens/batchLimit、超预算跳过 warn、重试/退避/attempts、deadline 逻辑保持。
4. **测试**：
   - 更新 `packages/ai/test/jev-judge.test.ts`、`judge.test.ts`、`sag-entries.test.ts` 等：mock fetch 收到的线上 body
     仍是 `{ model, state: OBJECT, questions: { key: { type: "noul", instructions: STRING, criteria } } }`（pi-ai `wireRequest`
     负责 bool→noul）；断言 state 为对象、instructions 为字符串（可 JSON.parse 校验旧字段）、日志文件 payload/answer 为规范形状。
   - 保持既有的分批/重试/deadline/外置日志/fail-open 用例覆盖；不删无关断言；重建 `packages/ai/dist`；
     `bun run gates` 全绿（`packages/ai` 覆盖率 ≥90%）。
   - 不改版本号、不改 teacher、不改工具行为/SAG 检索内核逻辑、不改协议路由与 provider 配置。

## 验收

- 发给模型的请求体不再有 `state` 字符串 / `type:"noul"` 的本地构造：本地传 pi-ai `ClassifierContext`（state 对象、bool 问题）；
  线上抓到的 mock body 为 pi-ai 预期的 `noul` + 字符串 instructions + 对象 state。
- 仓库无 `SystemOneQuestion` / `SystemOneQuestions` / `NoulAnswer` / `SystemOneRequestOptions` 残留（除历史 docs/dist 旧产物）；
  `JevRequestOptions` 已导出。
- `bun run gates` 全绿。

## 不在本单

- 不改 `rewrite` / 检索内核 / 工具 schema 文案；不跑真实模型评分回归（无 key，测试用 mock fetch；真机评分差异记入 worklog 风险）。
