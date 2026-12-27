# SAG 判分 payload 线上评分回归报告

日期：2026-12-27
变更：`12-27T10-44-sag-live-score-regression`
被测代码：main `bd12fb3` 的 `@needle/ai/node`（`packages/ai/dist/node.js`）
端点：`https://api.siliconflow.cn/v1/systemone`
模型：`Kev-4b`
Key 处理：仅从 `SILICONFLOW_API_KEY` 读取；未打印、未落盘、未提交；报告中的错误信息与输出均经过 key 替换脱敏。

## 1. 回归集来源

从 teacher fixtures 构造 3 个 query、共 15 条候选（每个 query 5 条，覆盖相关与不相关段落）：

| case                | query 来源                                                                 | query                                                           | 轮次                                                                  | 候选数                                                         |
| ------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------- |
| `q1-multihoprag`    | `multihoprag-queries.json` 第 1 条 + `multihoprag-corpus.json` 拆段落/句子 | How many units did Beta ship and how much did its revenue rise? | 第一轮                                                                | 5（A-p1 / A-p2 / B-s1 / B-s2 / C-p1）                          |
| `q2-hotpot`         | `hotpot-rows.json` fixture-1 的 context 句子                               | Who founded Alpha and which city is its headquarters?           | 第一轮                                                                | 5（Alpha-s0 / Alpha-s1 / Paris-s0 / Paris-s1 / Distractor-s0） |
| `q3-musique-round2` | `musique-rows.json` fixture-1 段落 + fixture-3 段落                        | Who founded Alpha and where is Beta?                            | 第二轮（evidence 带 `previousScore`，state 含 `evidence_score_note`） | 5（Alpha .92 / Beta .88 / Gamma .41 / Beta-move / Rome）       |

- 新路径：`JevClassifier({ apiKey, clientKind: "siliconflow", retries: 0 })` → `EvidenceJudge.judge(query, candidates, evidence)`；
  未传 `requestId`，不写 `logs/llm`；`usage` 通过包装的 `fetchImpl` 从原始响应读取。
- 旧路径：直接 `POST https://api.siliconflow.cn/v1/systemone`，body 为 `{ model: "Kev-4b", state: JSON.stringify(state), questions: { "<key>": { type: "noul", instructions: {对象}, criteria } } }`，
  header 为 `Authorization: Bearer <SILICONFLOW_API_KEY>` 与 `content-type: application/json`。
- 新路径线上实际发送形状由 pi-ai `wireRequest` 映射：`state` 为对象、`type` 为 `"noul"`、`instructions` 为 JSON 字符串。
- 两组输入除 `state`（对象 vs JSON 字符串）与 `instructions`（字符串 vs 对象）外完全一致。

## 2. 请求与预算

总请求数 6（新路径 3 + 旧路径 3），全部 HTTP 200、attempts=1、无错误。预算上限 12 次，未触发停止条件。

| case              | path | HTTP | 成功 | attempts | usage input_tokens | usage output_tokens | duration_ms |
| ----------------- | ---- | ---- | ---- | -------- | ------------------ | ------------------- | ----------- |
| q1-multihoprag    | new  | 200  | 是   | 1        | 753                | 121                 | 673         |
| q1-multihoprag    | old  | 200  | 是   | 1        | 751                | 124                 | 332         |
| q2-hotpot         | new  | 200  | 是   | 1        | 738                | 130                 | 262         |
| q2-hotpot         | old  | 200  | 是   | 1        | 732                | 131                 | 276         |
| q3-musique-round2 | new  | 200  | 是   | 1        | 878                | 121                 | 315         |
| q3-musique-round2 | old  | 200  | 是   | 1        | 859                | 121                 | 301         |

用量合计：input 4,711 tokens，output 748 tokens，总计 5,459 tokens。按 Kev-4b $0.042/M input 估算 input 费用约
`4711 * 0.042 / 1,000,000 = $0.000198`；即使 output 按同价粗估总费用 < $0.0003，远低于 $0.05 预算上限。

## 3. 分数对照表

| case              | candidate     | 旧分（object instructions / string state） | 新分（string instructions / object state） | abs diff |
| ----------------- | ------------- | ------------------------------------------ | ------------------------------------------ | -------- |
| q1-multihoprag    | A-p1          | 0.0268                                     | 0.0520                                     | 0.0252   |
| q1-multihoprag    | A-p2          | 0.6650                                     | 0.7657                                     | 0.1007   |
| q1-multihoprag    | B-s1          | 0.4436                                     | 0.4000                                     | 0.0436   |
| q1-multihoprag    | B-s2          | 0.4166                                     | 0.3137                                     | 0.1029   |
| q1-multihoprag    | C-p1          | 0.0483                                     | 0.0443                                     | 0.0040   |
| q2-hotpot         | Alpha-s0      | 0.4568                                     | 0.5631                                     | 0.1063   |
| q2-hotpot         | Alpha-s1      | 0.5108                                     | 0.4358                                     | 0.0750   |
| q2-hotpot         | Paris-s0      | 0.2946                                     | 0.2262                                     | 0.0684   |
| q2-hotpot         | Paris-s1      | 0.3401                                     | 0.2710                                     | 0.0691   |
| q2-hotpot         | Distractor-s0 | 0.0549                                     | 0.0952                                     | 0.0403   |
| q3-musique-round2 | Alpha         | 0.9316                                     | 0.8989                                     | 0.0327   |
| q3-musique-round2 | Beta          | 0.8216                                     | 0.8232                                     | 0.0016   |
| q3-musique-round2 | Gamma         | 0.0938                                     | 0.0784                                     | 0.0154   |
| q3-musique-round2 | Beta-move     | 0.1695                                     | 0.2531                                     | 0.0836   |
| q3-musique-round2 | Rome          | 0.0693                                     | 0.0269                                     | 0.0424   |

## 4. 偏差统计与排序变化

- 样本数：15
- max abs diff：`0.1063`（`q2-hotpot / Alpha-s0`）
- mean abs diff：`0.05408`
- p95 abs diff：`0.1063`（nearest-rank，ceil(0.95×15)=15；线性插值口径为 `0.1039`）
- abs diff > 0.05 条数：`7 / 15`（A-p2、B-s2、Alpha-s0、Alpha-s1、Paris-s0、Paris-s1、Beta-move）

排序与 top-k 变化（按分数降序）：

- `q1-multihoprag`：旧序 `A-p2 > B-s1 > B-s2 > C-p1 > A-p1`；新序 `A-p2 > B-s1 > B-s2 > A-p1 > C-p1`。
  top-3 集合与顺序一致；末两位 `A-p1` / `C-p1` 互换。top-1、top-3、top-5 集合均未变。
- `q2-hotpot`：旧序 `Alpha-s1 > Alpha-s0 > Paris-s1 > Paris-s0 > Distractor-s0`；
  新序 `Alpha-s0 > Alpha-s1 > Paris-s1 > Paris-s0 > Distractor-s0`。
  **top-1 变化**（`Alpha-s1` → `Alpha-s0`，二者分差在新旧两侧都较小）；top-2、top-3、top-5 集合未变，前两位顺序互换。
- `q3-musique-round2`：旧序 `Alpha > Beta > Beta-move > Gamma > Rome`；新序完全相同，排序与 top-k 未变。
- 第二轮带 `previousScore` 的请求两条路径均返回 200，新路径正确携带 `evidence_score_note` 并通过 pi-ai 解析。

## 5. 结论

1. **接口接受新 payload**：新路径 3 次请求全部 HTTP 200、attempts=1、解析出全部 15 个 bool probability，无 400/401/422 或解析失败。
2. **新旧口径不等价（非逐位一致）**：绝对差均值 0.0541，最大 0.1063，7/15 条超过 0.05；多数候选分数偏移在 0.05 以内但存在系统性小幅漂移。
3. **排序大体稳定**：两个第一轮 case 的 top-3 集合不变，第二轮 case 排序完全一致；但 `q2-hotpot` 的 top-1 发生翻转，`q1` 末两位互换。用于阈值筛选/排序时需注意边界候选可能换位，不能把新旧分数视为可互换。
4. **opencode-go 未做线上回归**：环境中 `OPENCODE_API_KEY` 缺失，仅验证 SiliconFlow / `Kev-4b`。

## 6. 产物与清理

- 临时脚本 `/tmp/sag-live-score-regression.ts`、结果 `/tmp/sag-live-score-results.json`、运行输出 `/tmp/sag-live-run.out` 与 `/tmp/sag-live-run.err` 均已清理。
- 未修改 `packages/**`、`scripts/**`、版本号与 teacher fixtures。
- 报告中不包含 `SILICONFLOW_API_KEY` 明文或请求 Authorization header。

## 7. 补充回归：重复性与 2×2 形状隔离（q2-hotpot）

目的：解释第 3–4 节中的新旧分数差来源。选 top-1 翻转的 `q2-hotpot`，在同一批 5 条候选上做
同 payload 重复调用与 2×2 形状隔离。

### 7.1 请求记录

总请求数 6（≤10 预算），全部 HTTP 200、attempts=1、无错误；新 payload 仍走 `EvidenceJudge` +
`JevClassifier`（`retries: 0`）。

| run                   | state 类型 | instructions 类型 | 调用方式 | HTTP | attempts | input_tokens | output_tokens | duration_ms |
| --------------------- | ---------- | ----------------- | -------- | ---- | -------- | ------------ | ------------- | ----------- |
| old-run1              | string     | object            | direct   | 200  | 1        | 732          | 131           | 739         |
| old-run2              | string     | object            | direct   | 200  | 1        | 732          | 131           | 262         |
| new-run1              | object     | string            | chain    | 200  | 1        | 738          | 130           | 325         |
| new-run2              | object     | string            | chain    | 200  | 1        | 738          | 130           | 376         |
| mix-stateStr-instrStr | string     | string            | direct   | 200  | 1        | 739          | 130           | 271         |
| mix-stateObj-instrObj | object     | object            | direct   | 200  | 1        | 731          | 131           | 344         |

用量合计：input 4,410 tokens，output 783 tokens；按 $0.042/M input 估算约 $0.000185，远低于 $0.05。

### 7.2 重复性 / noise

- 旧 payload 两次调用：5 条候选分数完全一致，max diff = `0`；结果与第 3 节 `q2-hotpot` 旧分逐位相同。
- 新 payload 两次调用：5 条候选分数完全一致，max diff = `0`；结果与第 3 节 `q2-hotpot` 新分逐位相同。
- **结论：同一 payload 在该端点上确定性返回，noise = 0。** 新旧分数差不是随机波动，而是 payload 形状差异导致。

### 7.3 2×2 形状隔离分数

| candidate     | state=string, instr=object（旧） | state=string, instr=string | state=object, instr=object | state=object, instr=string（新） |
| ------------- | -------------------------------- | -------------------------- | -------------------------- | -------------------------------- |
| Alpha-s0      | 0.4568                           | 0.4682                     | 0.6147                     | 0.5631                           |
| Alpha-s1      | 0.5108                           | 0.3522                     | 0.5959                     | 0.4358                           |
| Paris-s0      | 0.2946                           | 0.1360                     | 0.4405                     | 0.2262                           |
| Paris-s1      | 0.3401                           | 0.1775                     | 0.5066                     | 0.2710                           |
| Distractor-s0 | 0.0549                           | 0.1124                     | 0.0509                     | 0.0952                           |

单因子效应（被改变的字段的均值差；abs mean 为 5 条候选绝对差均值，signed mean 为带符号均值）：

| 改变的字段                    | 固定条件            | abs mean | signed mean | max abs |
| ----------------------------- | ------------------- | -------- | ----------- | ------- |
| instructions: string − object | state=string        | 0.10974  | -0.08218    | 0.1626  |
| instructions: string − object | state=object        | 0.14118  | -0.12346    | 0.2356  |
| state: object − string        | instructions=object | 0.11188  | +0.11028    | 0.1665  |
| state: object − string        | instructions=string | 0.07588  | +0.06900    | 0.0949  |
| 两字段同时变（旧 → 新）       | —                   | 0.07182  | -0.01318    | 0.1063  |

按两个固定条件平均：instructions 类型变化平均 abs mean `0.12546`（signed `-0.10282`）；state 类型变化平均
abs mean `0.09388`（signed `+0.08964`）。

### 7.4 补充结论

1. **确定性已确认**：同 payload 两次逐位一致（noise = 0），因此第 4 节的新旧差来自 payload 形状，而非模型随机性。
2. **state 与 instructions 两种形状字段都参与**：instructions 从对象变字符串倾向于整体降分（signed 约 `-0.10`），
   state 从字符串变对象倾向于整体抬分（signed 约 `+0.09`）；两者部分抵消，旧→新净差反而比单字段变化小
   （abs mean `0.07182` vs 单因子 `0.094–0.125`）。
3. **不能把 0.05–0.1 的差归因于单一字段**：instructions 平均绝对效应（`0.1255`）略大于 state（`0.0939`），
   但二者同量级且存在交互；任一字段单独变化都会造成 0.05–0.24 的候选分数偏移。`q2-hotpot` 的 top-1 翻转
   在三个非旧形状（新、两个混合）中都出现，同样不是单一字段独有。
4. 本轮临时脚本 `/tmp/sag-live-round2.ts`、结果 `/tmp/sag-live-round2-results.json`、运行输出
   `/tmp/sag-live-round2.out` 与 `/tmp/sag-live-round2.err` 已清理；报告不含 key。
