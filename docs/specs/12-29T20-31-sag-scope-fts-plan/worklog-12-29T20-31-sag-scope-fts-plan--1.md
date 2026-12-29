# worklog：12-29T20-31-sag-scope-fts-plan / 1

## 第 1 轮

### 本轮做了什么

把 `FtsStore.search()` 的 allowed 作用域过滤从 `chunk_fts.rowid IN (json_each)` 改成
`c.document_id IN (json_each)`，新增 `documentIdsOf(docKeys)`，并在合成 FTS 库上补齐计划、计时与
结果集相等的测试。

### 关键判断与理由

1. **allowed 改按 document id 过滤，exclude 仍是 chunk id。** `SearchOptions.allowedIds` 现在接收
   `documentIdsOf(docKeys)` 得到的 document id 集合；`excludeIds` 保持 hop 间排除已见片段的 chunk id
   语义，`chunkIdsOf` 保留不动。`retrieve.ts` / `search.ts` 只透传 allowedIds，不改变来源语义；
   仓库内用 `chunkIdsOf` 构造 allowedIds 的旧测试同步改成 `documentIdsOf`。
2. **计划从逐 id 探测回到 MATCH 驱动。** 旧写法 `chunk_fts.rowid IN (...)` 让 planner 走
   `VIRTUAL TABLE INDEX 0:=M3`；新写法 `c.document_id IN (...)` 回到 `0:M3` + `CREATE BLOOM FILTER`，
   与无过滤的 MATCH 驱动一致。
3. **基准用合成 105 篇 × 70 片段 = 7350 chunks / 7350 条 FTS 行**（同 teacher 7355 个 id 量级），
   5 次均值（预热 1 次后计时）：无过滤 2.40ms、旧写法 642.23ms、新原始 SQL 2.80ms、`store.search`
   2.61ms；旧写法约为无过滤的 267 倍，修复后回到 2ms 档。测试阈值放宽为旧写法 ≥ 无过滤 5 倍、
   新写法与 `store.search` 均值 ≤ 10ms。
4. **结果集相等断言**：2 个文档子集（全量 / 5 篇） × 3 条查询 = 6 个样本，旧 SQL、新 SQL 与
   `store.search` 返回的 Candidate id 列表逐条相等。

### 改动前后查询计划

旧写法（`chunk_fts.rowid IN (SELECT value FROM json_each(?))`）：

```text
SCAN chunk_fts VIRTUAL TABLE INDEX 0:=M3
LIST SUBQUERY 1
SCAN json_each VIRTUAL TABLE INDEX 1:
SEARCH c USING INTEGER PRIMARY KEY (rowid=?)
SEARCH d USING INTEGER PRIMARY KEY (rowid=?)
USE TEMP B-TREE FOR ORDER BY
```

新写法（`c.document_id IN (SELECT value FROM json_each(?))`）：

```text
SCAN chunk_fts VIRTUAL TABLE INDEX 0:M3
SEARCH c USING INTEGER PRIMARY KEY (rowid=?)
LIST SUBQUERY 1
SCAN json_each VIRTUAL TABLE INDEX 1:
CREATE BLOOM FILTER
SEARCH d USING INTEGER PRIMARY KEY (rowid=?)
USE TEMP B-TREE FOR ORDER BY
```

### 没做成的事与原因

- 没跑任何变异命令（由 `merge` 的 kick 轮验证）。
- 不改 schema、不改 version、不改 `AGENTS.md`、不动 `tasks.md`、不碰 teacher 仓库。
- 未运行完整 `bun run gates`（按 worker 约定由评审跑全档；本地跑了 `build:ai`、`gates:fast` 与相关单测）。

### 门禁与测试结果

- 先红：新增 `packages/ai/test/store-scope-plan.test.ts` 在改动前因 `documentIdsOf` 不存在失败（3 fail）。
- 相关单测：`bun run test packages/ai/test/store-scope-plan.test.ts` → 3 pass / 0 fail，退出码 0。
- 相关单测：`bun run test packages/ai/test/store.test.ts packages/ai/test/retrieve.test.ts packages/ai/test/search.test.ts packages/ai/test/sag-entries.test.ts`
  → 78 pass / 0 fail，退出码 0。
- 构建：`bun run build:ai` → 退出码 0（重建 `packages/ai/dist`）。
- 写完 worklog 前：`bun run gates:fast` → 1652 pass / 0 fail，退出码 0。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1652 pass / 0 fail，退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`（本轮提交后的 HEAD 短 sha）。
