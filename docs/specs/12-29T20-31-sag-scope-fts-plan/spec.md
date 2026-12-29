<!-- change-id: 12-29T20-31-sag-scope-fts-plan created: 2026-12-29T20:31:00+08:00 -->

# 12-29T20-31-sag-scope-fts-plan

## 需求
teacher 仓报告的检索性能缺陷：`packages/ai/src/agent-tools/sag/store.ts` 的 `search()` 把作用域
`allowedIds`（数千个 chunk id）经 `chunk_fts.rowid IN (SELECT value FROM json_each(?))` 拼进 FTS 查询，
SQLite planner 因此把 FTS5 查询计划从「MATCH 驱动」（`INDEX 0:M3`，跑一次倒排查询）带歪成
「按 id 逐个探测」（`VIRTUAL TABLE INDEX 0:=M3`，每个 id 单独探测一次 MATCH 并重算整个 OR 表达式）。
teacher 生产库实测：单次 BM25 查询 1.3ms → 309ms；聊天一轮 hop0 跑 8 条子问题查询，本地 BM25 约 2.3s。

teacher 侧对照实测（同一库同一查询，5 次均值）：
- 无过滤 1.3ms；现状 rowid IN json_each（7355 个 id）309ms；
- 改 `chunks.document_id IN (SELECT value FROM json_each(?))`（document id 集合）1.8ms，
  计划回到 `0:M3` + CREATE BLOOM FILTER，结果集与现状一致（24 条）。

## 方案
作用域过滤改按 document：`store` 新增 `documentIdsOf(docKeys)`（doc_key → document id 集合；
`chunkIdsOf` 保留不动），`search()` 的 allowed 过滤改成
`c.document_id IN (SELECT value FROM json_each(?))`；`excludeIds` 保持 chunk id 语义不变
（hop 间排除已见片段的小集合，按 document 排会误伤同文档兄弟片段）。

## 范围
- 先红（复现，确定性）：`packages/ai/test/` 新增（或并入现有 store 测试）：
  1) 计划断言：合成 FTS 库 + 全量 allowedIds 时，`EXPLAIN QUERY PLAN` 出现 `VIRTUAL TABLE INDEX 0:=M3`；
  2) 计时基准：合成约 7k chunks / 10k fts rows，现状写法均值显著高于无过滤（放宽阈值避免抖动，如 ≥5 倍）。
- 转绿（证明）：
  3) 结果集相等：同一批查询，改动前后返回 Candidate 的 id 列表逐条相等（保留旧写法的对照查询）；
  4) 计划断言：新写法不再出现 `=M3`（出现 `0:M3` 即可）；
  5) 基准计时回落到 ~2ms 档（断言上限放宽，如 ≤10ms，防 CI 抖动），数字写进 worklog。
- `store.ts`：allowed 过滤改 document_id；`documentIdsOf`；`SearchOptions.allowedIds` 语义注释更新
  （仍是 doc_key 集合 → 内部转 document id）。
- 调用方核对：`retrieve.ts` / `search.ts` 里 allowedIds 的来源若已是 doc_key 集合则无需改语义；
  只改 store 内部实现。
- 重建 `packages/ai/dist`。

## 不做
- 不改 excludeIds 语义、不改 schema、不动 `chunkIdsOf`（teacher 等消费方在用）。
- 不在本单做 opencode A/B 相关工作。

## 验收
1. 上述 1–5 全部落进测试；`bun run build:ai`、`bun run gates`、`bun run lint` 通过。
2. worklog 记录：改动前后计划输出、基准均值（现状 vs 修复后）、结果集相等的样本数。
