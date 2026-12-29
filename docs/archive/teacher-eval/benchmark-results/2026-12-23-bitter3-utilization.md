# Bitter-3 evidenceUtilization 排查与修复（v1 大书，2026-12-23）

> **DEPRECATED**：基于已弃用自建集 v1，仅作历史对照。
> 显示名：`SAG-1`、`shallow-2`、`Bitter-3`（规范值 `SAG-1` / `shallow-2` / `bitter-3`；旧名映射：`deep1` / `shallow2` / `raw1`）。
> 原始三臂结果保留在
> `docs/benchmark-results/2026-12-23-v1-3arm.md`（原始产物
> `reports/benchmark/2026-12-23T12-27-06/`）。

## 1. 结论

`Bitter-3` 的 `evidenceUtilization` 0.212 不是单一原因，定量定位为两层：

1. **实现缺陷（主因，已修）**：`raw_read({ page })` 无上限地返回整页 unit，而大书一页平均
   57.7 条、最大 231 条；`raw_query` 缺省最多 100 行且无字符上限；Bitter-3 提示词还主动引导
   「先 `raw_query` 看页与标题，再 `raw_read` 读原文」。一次工具调用就能把几十到一百多条
   unit 塞进 evidence 与上下文，直接压低利用率并撑爆单题 12,000 token 成本线。
2. **口径 / 方案特性（次要，保留旧指标并补辅助口径）**：三臂的 `evidenceUnitIds` 都是
   「模型看到过的 unit 并集」，不是「JEV 只计过门槛、Bitter-3 计全部」的过滤差；实测 `SAG-1`
   每题恰好 8 条（topK），`shallow-2` 8–16 条（1–2 次调用），`Bitter-3` 58.5 条（最多 6 次
   调用）。agentic search 用更多调用换召回，分母天然大；原文没有 evidence 利用率指标，
   只比 accuracy / cost / latency。

修复后复跑 `Bitter-3`（v1，40 题，seed=1，repeat=1，未跑盲评）：
evidence 均值 **58.5 → 16.6**（最大 173 → 55），evidenceUtilization 均值
**0.212 → 0.329**，rubric 通过率 **0.025 → 0.225**（1/40 → 9/40），
recall@8 **0.644 → 0.699**，总 token **685,642 → 580,954**，单题成本超 12,000 的轮数
**30 → 22**。

## 2. 原文与 Tardigrade 工具形状对照

原文：<https://hatchery.build/blog/the-bitter-lesson-for-agent-memory>。
原文实验代码：<https://github.com/clavia-labs/agent-memory-benchmarks>；
Tardigrade log library：<https://github.com/clavia-labs/tardigrade>
（`packages/libraries/src/log/index.ts`、`packages/platform/src/shared/log.ts`、
`packages/platform/src/shared/log-search.ts`、`packages/platform/src/shared/log-sql/types.ts`）。

原文明确：单会话基准用 **log library 3 个工具**（`describe` / `search` / `query`）；
跨会话基准用 sessions library 4 个工具（`sessions_list` / `sessions_search` /
`sessions_read` / `sessions_query`）。原文对比的是各 memory benchmark 的 accuracy /
cost / latency，**没有 evidence 利用率这个指标**，也没有固定工具调用次数上限。

| 项               | 原文 Tardigrade log                                                                                             | 本仓 Bitter-3（修复前）                                                             | 判定                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 工具形状         | `describe`（发现 schema / 样例）、`search`（FTS5）、`query`（只读 SQL）                                         | `raw_search`、`raw_read`（按 unitId 或 page）、`raw_query`                          | 多一个 `raw_read({page})`，本身不是问题                            |
| `search` 条数    | 政策 `maxResults` 缺省 20，原文 benchmark 覆盖为 30；返回 snippet 受 `maxSnippetTokens=32` 限制                 | 缺省 8、上限 20；snippet 上限 160 字                                                | 本仓更小，不是问题                                                 |
| `search` 窗口    | FTS5 `snippet()`，默认政策 `maxSnippetTokens=24/32`，benchmark `maxRecordChars=32,768`，snippet 仍按 token 截断 | 句级 / 160 字窗口                                                                   | 同量级                                                             |
| `query` 行数     | 政策 `maxResults` 缺省 20，原文 benchmark 覆盖为 30（`log.ts` 把 limit 传给 `log.query`）                       | `RAW_QUERY_MAX_ROWS = 100`                                                          | **偏大 3–5 倍**                                                    |
| `query` 输出上限 | 结果 JSON 文本按 `maxRecordChars = 32,768` 截断（`clipText`）                                                   | 无字符上限（100 行 × 171 字均值，长 unit 可达 3,418 字）                            | **缺失**                                                           |
| 按页 / 窗口读    | log 3 工具里没有按页读；sessions `read` 按显式 `fromSeq`–`toSeq` 窗口读                                         | `raw_read({ page })` 返回**整页全部 unit**：大书 140 页、一页均值 57.7、最大 231 条 | **过宽（主因）**                                                   |
| 工具调用预算     | 无固定次数上限，模型自行决定何时停                                                                              | `PLAN_LIMITS["bitter-3"].searches = 6`（三工具合计硬上限）；40 题调用合计 231 次    | 有硬上限但模型仍会超尝试（见 §3）                                  |
| 提示词引导       | 系统提示要求先 `log_search` / `log_query` / `log_describe` 再答，没有「整页读」引导                             | 明确写「也可以先用 `raw_query` 看 unit 表有哪些页与标题，再用 `raw_read` 读原文」   | **引导整页 / 宽表搬上下文**                                        |
| evidence 定义    | 无此指标                                                                                                        | `answer.evidence` = 所有原始工具返回过的 unitId 并集（去重）                        | 与 SAG 臂「返回给模型的 top-8 hits 并集」同口径，但条数量级差 5–7× |
| rubric / 指标    | accuracy / cost / latency                                                                                       | 额外有确定性 rubric，其中 `evidence-utilization = cited / evidence`                 | 单发 RAG 口径移用到多调用 agentic search                           |

## 3. 定量定位（修复前原始三臂）

数据来源：`reports/benchmark/2026-12-23T12-27-06/turns.jsonl`（120 轮）。

| 指标                             | SAG-1       | shallow-2      | Bitter-3            |
| -------------------------------- | ----------- | -------------- | ------------------- |
| evidenceUnitIds 均值 / 中位/最大 | 8.0 / 8 / 8 | 11.6 / 13 / 16 | **58.5 / 45 / 173** |
| citedIds 均值                    | 5.3         | 6.2            | 7.9                 |
| citedFromEvidence 均值           | 5.225       | 6.075          | **7.875**           |
| evidenceUtilization 均值         | 0.613       | 0.515          | 0.212               |
| rubric 通过率                    | 0.475       | 0.525          | 0.025               |
| evidence-utilization 项通过      | 34/36       | 35/36          | **13/36**           |
| cost 项通过（≤12,000 token）     | 39/40       | 37/40          | **10/40**           |
| recall@8（gold 题 n=36）         | 0.769       | 0.773          | 0.644               |
| 总 token                         | 303,150     | 389,805        | **685,642**         |
| 检索调用合计                     | 47          | 67             | 231                 |

关键证据：

- **分子不低，是分母爆炸**：`Bitter-3` 的 `citedFromEvidence` 均值 7.875，是三臂最高
  （SAG-1 5.225、shallow-2 6.075）；利用率低完全来自 evidence 分母 58.5。
- **evidence 分布**：`Bitter-3` 40 题 evidence 降序
  `[3,5,5,8,9,13,14,15,15,15,16,16,16,16,16,18,24,26,41,41,49,53,56,65,67,71,73,74,83,87,95,95,106,107,117,139,157,167,172,173]`；
  22/40 题超过 30 条，19/40 题超过 50 条。对比大书 unit 结构：140 页、平均 57.7 条/页、
  最大 231 条/页——一条 `raw_read({page})` 就足以解释 50–173 条 evidence。
- **高 evidence 与成本失败强相关**：evidence > 30 的 22 题里 21 题 token > 12,000
  （最高 36,728）；高 evidence 题（如 Q24 evidence 173、Q21 172、Q31 167、Q20 157、
  Q25 139）全部伴随 22k–34k token。
- **预算撞顶真实存在但按次数计**：40 题 `retrievalCalls` 合计 231（均 5.8），13/40 题
  工具步数 > 6；其中包含预算闸拦下后仍被记录为工具步的 `withheld` 尝试（直接执行的
  检索调用仍 ≤ 6）。模型常在一个 codemode 脚本里并发/循环发多次调用，提示词写 6 次后
  仍继续尝试，额外产生 `BUDGET_TEXT` 回合的 token；Tardigrade 本身没有次数上限。
- **口径核对**：`SAG-1` 每题 evidence 恒为 8（`DEFAULT_TOP_K=8`），`shallow-2` 8–16
  （1–2 次 `sag_search` 各 8 条并集）。loop 的 `evidence` 取 `sag_search` 返回的
  `hits`（judge 排序后的 top-8），不是 `trace` 里按 `evidenceThreshold` 过滤的子集；
  所以「JEV 只计过门槛、Bitter-3 计全部」的猜测不成立。真实差异是**每次返回量与调用次数**
  ——这已经是实现缺陷 + agentic search 的方案特性叠加。
- **成本项本身独立失败**：修复前 30/40 题超 12,000 token，即使 utilization 修好，成本项
  仍是最主要的 rubric 失败来源。

## 4. 修复内容（只动 Bitter-3，不动 SAG / JEV / rubric）

- `core/ai/raw/store.ts`：新增共享上限
  - `RAW_QUERY_MAX_ROWS = 20`（对齐 Tardigrade log 缺省 `maxResults=20`；原文 benchmark
    覆盖为 30；同时与本仓 `RAW_SEARCH_MAX_LIMIT=20` 一致）。
  - `RAW_READ_PAGE_LIMIT = 20`（按页读最多返回前 20 条 unit，避免整页 50–231 条进入上下文）。
- `core/ai/raw/index.ts`：导出上述常量。
- `app/raw/index.ts`：
  - `rawReadOf({ page })` 按 `pageOrder` 截到前 `RAW_READ_PAGE_LIMIT` 条；
  - `RAW_QUERY_MAX_ROWS` 由 100 改为 20（`raw_query` 超过 20 行标记 `truncated`）。
- `core/ai/tools/raw.ts`：`raw_read` / `raw_query` 描述写明 20 条 / 20 行上限。
- `app/chat/tools/system-prompt.ts`（仅 Bitter-3 专用提示）：
  - 工具说明补 20 条 / 20 行上限；
  - 工作方式改为「优先 `raw_search` 找候选，再用 `raw_read({ unitId })` 读原文；
    `raw_query` 只查必要列并写条件，不要把整页 / 整表搬进上下文」；
  - 提示用 `raw_query` 查内容时把 `text` 列选上。
- 单测：`app/raw/index.test.ts` 更新缺省行数上限断言（100 → 20），新增 25 行查询截断到
  20 行、同页 25 条 unit 按页读截到 20 条的用例。
- **未改**：`SearchPlan` 枚举、SAG / JEV 算法、rubric 口径、版本号。

## 5. 修复后复跑（Bitter-3）

- 复跑方式：只重跑 `Bitter-3`（规范值 `bitter-3`）40 题，相同题集（sha256
  `d5abcec986c050bce712295453eb69304c729c2c59c669d4e0c86c5fde9d92cb`）、大书
  `01MAGCA4VFESXT6P6WTFQCZDKC`、模型 `deepseek / deepseek-flash`、thinking off、
  seed=1、repeat=1；复用三臂 runner 的同一套采集与 rubric 函数，未开盲评（`--arms`
  工具强制至少两臂，因此用临时单臂 runner 跑 Bitter-3；未改仓库代码）。
- 产物：`reports/benchmark/2026-12-23T16-51-23/`
  （`manifest.json` / `turns.jsonl` / `summary.json` / `report.md`，`reports/` 不进库）。
- 花费：40 题被测合计 **580,954 tokens**（prompt 543,641 / completion 37,313），
  按 `--price 0.002/K` 估算 **≈ 1.16**；无评审调用。另做 1 次单题探针（v1-Q24，
  约 10k token）核对工具输出。

| 指标                        | Bitter-3 修复前 | Bitter-3 修复后    | 变化                                  |
| --------------------------- | --------------- | ------------------ | ------------------------------------- |
| evidence 均值 / 中位 / 最大 | 58.5 / 45 / 173 | **16.6 / 16 / 55** | -71.7% / -64%                         |
| evidence > 30 的轮数        | 22 / 40         | 5 / 40             | 分母收敛                              |
| citedFromEvidence 均值      | 7.875           | 5.300              | 模型少搬上下文后引用数下降            |
| evidenceUtilization 均值    | 0.212           | **0.329**          | +0.117                                |
| evidence-utilization 项通过 | 13/36           | **31/36**          | +18                                   |
| rubric 通过率               | 0.025（1/40）   | **0.225（9/40）**  | +0.200                                |
| rubric 分数均值             | 0.642           | 0.738              | +0.096                                |
| recall@8（gold 题 n=36）    | 0.644           | **0.699**          | +0.055                                |
| precision@8（gold 题 n=36） | 0.101           | 0.108              | +0.007                                |
| expectsHitRate 均值         | 0.800           | 0.765              | -0.035（随机波动）                    |
| cost 项通过                 | 10/40           | 18/40              | +8                                    |
| 单题 token 均值 / 中位      | 17,141 / 16,122 | 14,524 / 13,593    | -15.3%                                |
| 总 token                    | 685,642         | 580,954            | -104,688                              |
| 估算金额（0.002/K）         | 1.371           | 1.162              | -0.209                                |
| 模型调用合计                | 156             | 159                | +3                                    |
| 检索工具步合计              | 231             | 278                | +47（更多调用尝试，含预算拦下的步）   |
| hard-gate 失败              | 0               | 2                  | 见下说明                              |
| invalidCitations 合计       | 0               | 4                  | 见下说明                              |
| 检索耗时均值 / p50 ms       | 16 / 3          | 15.8 / 5           | 基本持平                              |
| totalMs 均值                | 5,496           | 7,153              | 机器负载 / 调用次数波动，不作严格结论 |

修复后三臂并排（SAG-1 / shallow-2 取原三臂同题基线，Bitter-3 取修复后）：

| 指标                     | SAG-1   | shallow-2 | Bitter-3（修复后） |
| ------------------------ | ------- | --------- | ------------------ |
| evidenceUnitIds 均值     | 8.0     | 11.6      | 16.6               |
| citedFromEvidence 均值   | 5.225   | 6.075     | 5.300              |
| evidenceUtilization 均值 | 0.613   | 0.515     | 0.329              |
| rubric 通过率            | 0.475   | 0.525     | 0.225              |
| recall@8                 | 0.769   | 0.773     | 0.699              |
| 总 token                 | 303,150 | 389,805   | 580,954            |

### 5.1 两套口径并列

旧口径（保留）：`evidenceUtilization = citedFromEvidence / |evidenceUnitIds|`，分母是
「模型从检索工具看到过的 unit 并集」。它对多次调用的 agentic search 天然不利：即使
每次调用都只返回 8–20 条，6 次调用的并集仍能有 16–55 条，而模型答案通常只引 5–8 条。
第二套辅助口径取与 `recall@8` **同一个 top-8 窗口**：`citedFromEvidence / |前 8 条
evidence|`（只在报告重算，不改 rubric）：

| 口径 / 臂                 | SAG-1 | shallow-2 | Bitter-3 修复前 | Bitter-3 修复后 |
| ------------------------- | ----- | --------- | --------------- | --------------- |
| 旧口径（全量 evidence）   | 0.613 | 0.515     | 0.212           | 0.329           |
| top-8 窗口辅助口径        | 0.653 | 0.512     | 0.354           | 0.385           |
| top-8 口径 ≥0.25 的通过率 | 0.950 | 0.900     | 0.875           | 0.875           |

注意：top-8 窗口对 `raw_query` / `raw_read` 是行顺序不是相关性排序，只能作辅助参考；
旧口径也不是「伪造」——它真实度量上下文选择性，只是把它当作跨臂主 rubric 闸门会把
agentic search 的固有特性（多调用换召回）混进「引用质量」。原文没有这个指标也说明它
不是该方案的评测目标。

## 6. 残余问题与后续建议

1. **成本仍是主失败项**：修复后仍有 22/40 题超 12,000 token（中位 13,593），主要是
   6 次调用 + 每轮 prompt 累积；单题成本预算（12,000）与多轮 agentic search 不匹配。
   可考虑按计划区分 costBudget，或把 `raw_*` 预算降到 4 次、给 `raw_query` 加 Tardigrade
   同款 32,768 字符 clip（本单只修了行数 / 页条数上限）。
2. **负例题无命中时无法作答**：修复后 `v1-Q39`（负例「书中是否有红楼梦贾宝玉」）所有
   检索 0 命中，loop 规则「无证据不许作答」把它判成 `error`；这是既有 loop 规则对负例的
   限制，不是本次 cap 引入（修复前该题靠宽查询拿到过几条无关 evidence）。建议单独决定
   是否允许「明确检索过且 0 命中」的负例作答。
3. **长 unitId 抄写错误**：`v1-Q37` 模型把 4 个 unitId 抄错（`4WMF...` 写成 `4VMF...` /
   `4WBF...` 写成 `4VBF...`），导致 4 条 invalidCitations；这是模型行为，cap 未改 id 格式。
4. **若要进一步向原文对齐**：可评估去掉整页读（只保留 `raw_read({unitId})` 与显式窗口）、
   给 `raw_search` 增 `type` 过滤、给 `raw_query` 加 32,768 字符输出截断；这些会改变
   Bitter-3 生产接口 / 提示，另开单更合适。
