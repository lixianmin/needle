# 公开集标准指标重测（2026-12-23）

本报告按 `12-23T23-14-public-eval-standard-metrics` spec 执行：先核对 Bitter Lesson、SAG2 与四个公开集的官方评测口径，再用官方口径重算公开集试点产物（四集 × 三臂，离线、不重跑模型）。

结论先行：**旧试点报告里的 rubric 通过率高（0.35–0.70）不代表官方标准答案正确率高。** 按各集官方口径、对最终回答做固定首行短答案抽取后，四集三臂的 EM/accuracy 几乎全为 0（仅 HotpotQA Bitter-3 0.05、MMLongBench-Doc Bitter-3 0.10），F1 也只有 0.00–0.38；而且标准指标下的臂间排序与旧 rubric 排序不一致。旧 rubric 不应继续作为主结论，只能作补充诊断。

> 数据说明：本报告复用试点产物 `reports/benchmark/2026-12-23T17-53-14`（HotpotQA）、`18-13-35`（CMRC2018）、`18-33-29`（DuReader_robust）、`18-51-52`（MMLongBench-Doc），每集 20 题、seed=1、repeat=1，共 80 题 / 240 轮；错误轮（MMLong 19/60）仍计入分母。三臂显示名按规范名写作 `SAG-1` / `shallow-2` / `Bitter-3`，原始 turns 中旧标签为 `deep1` / `shallow2` / `raw1`。**试点运行于 `12-23T16-31-bitter3-evidence-util` 修复之前**（manifest git `8636f011`、`dirty=true`），所以 Bitter-3 数字只代表修复前的实现。

## 1. 口径对照

### 1.1 Bitter Lesson for Agent Memory

- 原文：Arjun Kumar, _The bitter lesson for agent memory_, 2026-12-02，<https://hatchery.build/blog/the-bitter-lesson-for-agent-memory>。仓库 README 仍链 `tardigrade.sh/notes/bitter-lesson-agent-memory`，该路径现为 404；正文以 Hatchery 文章为准。
- 实现：`clavia-labs/agent-memory-benchmarks`（仓库 README 与 `benchmarks/*`、`lib/sessions.ts`、`lib/wiki.ts`）与 `clavia-labs/tardigrade`（Tardigrade log library / sessions library）。评测产物在 HuggingFace `clavia-labs/agent-memory-benchmarks`。
- 数据集：DolphinBench、LongMemEval V1（S/M）、LongMemEval V2（Small Vision）、BEAM（100K/500K/1M/10M）、Continual Learning Bench `database_exploration`。
- 工具形状：单会话用 `log_describe` / `log_search` / `log_query`；跨会话用 `sessions_list` / `sessions_search` / `sessions_read` / `sessions_query`；wiki 臂另有 `wiki_list/read/search/links/note/notes/write/set_index`。原始事件日志逐字存储（SQLite/FTS5），检索时由 agent 查 SQL 与 FTS5，不在 ingest 时抽事实或写摘要。
- 指标与口径：
  - **DolphinBench**：官方机械检查 + LLM judge 的 `passed` 比例（`benchmarks/dolphinbench/grade.py`，输出 `accuracy` = passed/total，600 tasks）。
  - **LongMemEval V1**：按题型的二值 LLM judge `accuracy`（`benchmarks/longmemeval-v1/grader.py`，500 Qs；S/M 分报）。
  - **BEAM**：官方 rubric 平均分（`benchmarks/beam/grader.py`，每项 0/0.5/1，`accuracy` = 总均分；分 100K/500K/1M/10M）。
  - **LongMemEval V2**：上游官方指标（线上/企业轨迹；sessions+vision harness）。
  - **Continual Learning Bench**：`database_exploration` 的 mean reward（40 episodes，5 次均值）。
- cost / latency：cost 按 usage log 的 token 与模型定价表逐调用记账（如 `gpt-6.1-sol` input $2 / cached $0.1 / output $10 per 1M tokens，超过 272K 有高价档），文中报总 run cost；**没有把延迟作为主指标**，主比较是 accuracy–cost Pareto。
- 结论：raw event log + SQL/FTS5 agentic search 在五个 benchmark 上 beat/match 专门记忆系统（DolphinBench 85.7% / $4.73 对 Graphon 84.0% / $11.84、Mem0 70.7% / $96.21）；分数随模型能力上升（DolphinBench 87.2% → 90.5% → 93.8%）；dreaming/wiki 对弱模型有帮助、对最强模型无增益（CL-Bench 上 Opus 5.5 raw logs 0.768，+wiki 0.757；GPT-6.1 Terra 0.727 vs 0.723）。

### 1.2 SAG / sag-wiki / SAG2

- 论文：_SAG2: Embedding-Free Multi-Hop Retrieval with BM25 and Decision Models_，arXiv:2610.22588（v2 2026-11-10），<https://arxiv.org/abs/2610.22588>。
- 代码：`Zleap-AI/SAG-Benchmark`（论文复现）与本仓参考实现 `/Users/xmli/me/code/others/sag-wiki`（HEAD `863cf57`）；sag-wiki README、`docs/research/bm25-jev-retrieval-flow.html` 与 `core/src/retrieval.rs` / `sag2_v10.rs`。
- 检索维度：BM25 候选 → JEV/decision model 判「是否提供回答链上的必要事实」→ 从高分片段抽扩展词再检索（≤2 轮扩展，最多 3 轮评判）→ 本地多样化返回前 10 条。
- 指标：
  - **Recall@k（R@k）**：前 k 个去重结果中，该题标注支持片段被召回的比例；按题宏平均。
  - **AllEvidence@k（AE@k）**：全部支持片段都在前 k 的题比例。
  - **EnterpriseRAG-Bench**：document-level Recall@10（511,962 篇文档 / 470 题）。
  - 主表不含生成答案的 EM/F1；论文成本口径为 indexing + retrieval 的模型调用费用（MuSiQue 上 SAG2 $4.33 vs SAG $14.85）。
- 结论：MuSiQue / 2WikiMultiHopQA / HotpotQA 各 1,000 题 R@10 = 86.62% / 97.43% / 99.00%；EnterpriseRAG-Bench 文档 R@10 = 81.12%。SAG2 用 BM25 + decision model，无索引期 LLM/embedding；原始 SAG 依赖生成式 LLM 抽取事件–实体图。
- 与本仓关系：本仓 `core/sag` 对齐 sag-wiki 的 hop / JEV / 结构化切片，但本仓三臂评测的是**端到端回答**，所以本报告用四集的标准答案指标，而不是 SAG2 论文的检索 Recall@10（后者只衡量检索证据，不衡量回答正确性）。

### 1.3 四个公开集的官方标准指标

| 数据集          | 官方来源（论文 / 官方脚本）                                                                                                                                        | 官方主指标定义                                                                                                                                                                                                                            | 归一化 / 评分规则                                                                                                                                                                                                                                                                                                                        | 本仓适配与差异                                                                                                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| HotpotQA        | Yang et al., EMNLP 2018, arXiv:1809.09600；官方评测 `hotpotqa/hotpot` 的 `hotpot_evaluate_v1.py`                                                                   | Answer **EM / F1**；Supporting-fact **sp_em / sp_f1 / sp_prec / sp_recall**；**joint_em / joint_f1**                                                                                                                                      | Answer：小写、去 ASCII 标点、剥 `a/an/the`、压空白；pred 或 gold 为 `yes/no/noanswer` 且二者不等时 F1 直接 0；词级 bag F1。Supporting fact 按 `(title, sentence_id)` 集合算 TP/FP/FN                                                                                                                                                     | 本仓题集把 supporting facts 映射为支持段落 `goldUnitIds`（段落级、非句子级）；本报告用 `citedIds` 对 `goldUnitIds` 算段级 support 代理分，不能与官方 leaderboard 直接比。答案 EM/F1 按官方英文规则                                                     |
| CMRC2018        | Cui et al., EMNLP 2019, ACL D19-1600；官方仓库 `ymcui/cmrc2018` 的 `data/cmrc2018_evaluate.py`（v5）                                                               | **EM / F1**（官方另算 `AVERAGE=(EM+F1)/2`）                                                                                                                                                                                               | 大小写不敏感；EM 先 `remove_punctuation`（脚本内置标点表）再字符串相等；F1 用 `mixed_segmentation(rm_punc=True)`：汉字逐字、英文片段 `nltk.word_tokenize`，对 token 序列求 LCS 长度算 precision/recall/F1，多 gold 取最大                                                                                                                | 本仓实现同一标点表 + 汉字逐字/英文按 `[a-z0-9]+` 切；**与官方差异**：未用 NLTK `word_tokenize`，英文缩写/所有格与保留标点切分可能不同（中文主答案影响很小）                                                                                            |
| DuReader_robust | Tang et al., 2020, arXiv:2004.11142；官方仓库 `PaddlePaddle/Research` 的 `NLP/DuReader-Robust-BASELINE/evaluate.py`                                                | **EM / F1**（论文 §3.1 明确按中文 char level，去空格与标点；官方脚本报 F1、EM）                                                                                                                                                           | `_normalize`：小写、删脚本内置标点表；`_tokenize_chinese_chars`：CJK 字符与 `=` 逐字成 token，其余连续字符（含空格）为一段；对 token 序列求 LCS 算 F1，多 gold 取最大；EM 用归一化字符串相等                                                                                                                                             | 本仓逐字复刻官方标点表与切分（含非 CJK 连续缓冲不拆词）；无差异。注意：DuReader_robust（2020 阅读理解赛）官方是 **EM/F1**；DuReader 1.0 生成式问答才常用 ROUGE-L/BLEU-4                                                                                |
| MMLongBench-Doc | Ma et al., 2024, arXiv:2407.01523；官方仓库 `mayubo2333/MMLongBench-Doc` 的 `eval/eval_score.py`、`eval/extract_answer.py`、`eval/prompt_for_answer_extraction.md` | 三阶段协议：长回答 → GPT-4o 抽短答案 → 规则评分；报 **generalized accuracy** 与 **generalized F1**（平衡 answerable / unanswerable），并按 evidence source（TXT/LAY/CHA/TAB/FIG）与 evidence page（SIN 单页 / MUL 跨页 / UNA 不可答）分桶 | Int 精确相等（`int(float(pred))`）；Float 相对容差 1%（并可对百分比按 /100、×100 对齐）；Str/None：特殊类型（URL/文件/页码/电话/时间/日期/邮箱）精确相等，否则 ANLS（1−归一化 Levenshtein，阈值 0.5 以下记 0）；List：元素数必须相同、排序后逐项最低分；F1 用 answerable 上分数和 / answerable 分母与 / 非 “Not answerable” 预测分母计算 | **官方论文/脚本没有单独的 page recall 指标**；“Evidence Page”是题集按证据页数分组，不是检索召回。本报告标准指标只算官方 generalized accuracy/F1；旧报告里的 `pageRecall` 是本仓补充的检索指标。另：本仓没有 GPT-4o 抽取器，用固定首行规则近似（见 §2） |

### 1.4 本仓旧口径与为什么 rubric 不应作主指标

- 旧口径：`scripts/eval/rubric.ts` 的五项确定性 rubric（hard-gate、citation-density、expects-coverage、evidence-utilization、cost，带 gold 时加 recall@8），以及 `scripts/eval/public/metrics.ts` 的 bag-token EM/F1 / `contains` / page recall / goldCited。
- 问题：
  1. rubric 是**本仓自造标签**，不是四集原论文 / 官方代码的指标，无法与外部 leaderboard 或论文数字对齐。
  2. 它奖励的是格式、引用密度、证据利用率与子串覆盖，不是答案正确性；旧试点里 rubric 通过率 0.35–0.70，但官方口径 EM 几乎为 0。
  3. `expects` / `contains` 偏宽松，长回答只要包含 gold 子串就能过；官方 EM/F1 对多字冗余、错误数字与无关解释都会扣分。
  4. 本仓旧 EM/F1 用 bag-of-tokens + 中文逐字切分，不是 CMRC/DuReader 官方 LCS，也不是 MMLong 的规则评分器；英文归一化也和 HotpotQA 官方不同（例如旧实现把标点换空格、NFKC、剥中文标点）。
  5. 所以 rubric 保留作诊断补充，**主结论改用各集官方标准指标**。

## 2. 标准指标实现与答案抽取规则

代码：`scripts/eval/public/standard-metrics.ts`（纯函数 + 单测 `scripts/eval/public/standard-metrics.test.ts`），离线重算 CLI：`scripts/eval/public/standard-score.ts`。

- **答案抽取**：模型回答是带引用长篇解释，四集官方假设短答案（MMLong 官方用 GPT-4o 抽取）。本报告用固定、**不使用 gold** 的规则 `extractShortAnswer`：
  1. 去掉 `[u-数字]` / `[01+20位ID]` 引用；
  2. 跳过 `:::` 指令块、非 Answer/Conclusion/答案/结论 的 Markdown 标题、表格行、分隔线；
  3. 取首个非空正文行，去掉 `**`/`__`/反引号，剥去 `结论：`、`Answer:` 等前缀。
  4. MMLong Int/Float 题再从首行取首个数字/百分数（`extractMmlongAnswer`，模拟官方抽取器输出格式）。
- **HotpotQA**：`hotpotNormalize` / `hotpotAnswerScoreOf` 按官方脚本；`supportScoreOf` 按集合 TP/FP/FN。支持 fact 代理分用 `citedIds` vs `goldUnitIds`（段落级近似）。
- **CMRC2018**：`cmrcNormalizeForEm`（官方标点表）+ `cmrcSegment`（汉字逐字、英文 `[a-z0-9]+`）+ LCS F1；多 gold 取最大 F1、EM 任一命中。与官方差异：英文片段不用 NLTK `word_tokenize`。
- **DuReader_robust**：`dureaderNormalize` + `dureaderTokensOf`（官方 `_normalize` / `_tokenize_chinese_chars`）+ LCS F1；逐字对齐官方脚本。
- **MMLongBench-Doc**：`mmlongScoreOf` 按官方 `eval_score.py` 复刻 Int/Float/Str/List；`mmlongGeneralizedScoresOf` 按 `eval_acc_and_f1` 算 accuracy/F1。与官方差异：没有 GPT-4o 抽取器，List 预测非 Python 列表时按逗号切分（官方抽取器输出列表字面量）。
- **重算口径**：`standard-score.ts` 读既有 `turns.jsonl` 与题集 JSONL；不读数据库、不调模型、花费 **$0**。

## 3. 四集 × 三臂标准指标结果

> 每格为「抽取首行后官方指标」；括号内为该集 raw（不抽取、直接对整段最终回答）F1。EM 列在 MMLong 为 generalized accuracy。每集 20 题、seed=1、repeat=1；样本很小，1 个 EM 命中就会让均值变 0.05。旧 rubric 通过率取自 `docs/benchmark-results/2026-12-23-public-datasets-pilot.md` 供对照。

### 3.1 HotpotQA（英，多跳，20 题）

| 臂        |   标准 EM |   标准 F1 |    raw F1 | support EM / F1（段级代理） | 旧 rubric 通过率 |
| --------- | --------: | --------: | --------: | --------------------------: | ---------------: |
| SAG-1     |     0.000 |     0.124 |     0.035 |               0.500 / 0.823 |            0.550 |
| shallow-2 |     0.000 | **0.239** | **0.050** |           0.550 / **0.865** |        **0.600** |
| Bitter-3  | **0.050** |     0.236 |     0.046 |               0.550 / 0.862 |            0.050 |

### 3.2 CMRC2018（中，20 题）

| 臂        | 标准 EM |   标准 F1 |    raw F1 | 旧 rubric 通过率 |
| --------- | ------: | --------: | --------: | ---------------: |
| SAG-1     |   0.000 | **0.380** |     0.089 |            0.550 |
| shallow-2 |   0.000 |     0.359 |     0.075 |        **0.700** |
| Bitter-3  |   0.000 |     0.343 | **0.105** |            0.450 |

### 3.3 DuReader_robust（中，20 题）

| 臂        | 标准 EM |   标准 F1 |    raw F1 | 旧 rubric 通过率 |
| --------- | ------: | --------: | --------: | ---------------: |
| SAG-1     |   0.000 | **0.169** |     0.036 |            0.350 |
| shallow-2 |   0.000 |     0.151 |     0.038 |        **0.400** |
| Bitter-3  |   0.000 |     0.153 | **0.045** |        **0.400** |

### 3.4 MMLongBench-Doc（英，长 PDF，20 题；含 19 轮 error 计入分母）

| 臂        | 标准 accuracy | 标准 generalized F1 | raw F1 | 旧 rubric 通过率 | 旧 pageRecall（补充） |
| --------- | ------------: | ------------------: | -----: | ---------------: | --------------------: |
| SAG-1     |         0.000 |               0.000 |  0.000 |        **0.050** |             **0.550** |
| shallow-2 |         0.000 |               0.000 |  0.000 |        **0.050** |                 0.500 |
| Bitter-3  |     **0.100** |           **0.100** |  0.000 |            0.000 |                 0.500 |

### 3.5 跨集简单平均（不含置信区间，仅方向参考）

| 臂        | 标准 EM 均值 | 标准 F1 均值 | 旧 rubric 通过率均值 |
| --------- | -----------: | -----------: | -------------------: |
| SAG-1     |        0.000 |        0.168 |                0.375 |
| shallow-2 |        0.000 |        0.187 |            **0.438** |
| Bitter-3  |        0.038 |    **0.208** |                0.225 |

## 4. 与旧 rubric 报告的关系、结论与限制

### 4.1 与旧报告的关系

- 旧报告的 rubric 通过率、recall@8、evidenceUtilization、citationDensity 衡量的是「流程合规 / 引用 / 覆盖」等本仓自定义维度；本报告用四集官方标准答案指标替换其主结论，两者**不是同一把尺**。
- 旧报告也报过一版 EM/F1/contains，但那是 `metrics.ts` 的 bag-token 近似，且 `contains` 子串命中会把长篇解释判对；本报告按官方 LCS / 规则评分器重算，数值明显更低、也更可比。
- 旧报告里 MMLong 的 `pageRecall` 是本仓补充的检索页级召回，不是 MMLongBench-Doc 官方指标；官方只报 generalized accuracy/F1 并按证据页数分桶。

### 4.2 结论

1. **官方标准下三臂都远未达到可用水平**：四集 240 轮中只有 Bitter-3 在 HotpotQA 命中 1 题 EM、在 MMLong 命中 2 题（accuracy 0.10）；CMRC/DuReader 三臂 EM 全 0，F1 只有 0.15–0.38。长回答 + 短答案抽取规则与官方短答案假设不匹配，是最直接原因之一。
2. **标准指标与旧 rubric 排序多处不一致**：HotpotQA 旧 rubric 与标准 F1 都是 shallow-2 最高（0.600 / 0.239）；但 CMRC 旧 rubric 最高 shallow-2（0.700），标准 F1 最高 SAG-1（0.380）；DuReader 标准 F1 最高 SAG-1（0.169），旧 rubric 却是 shallow-2/Bitter-3 并列 0.400；MMLong 旧 rubric 是 SAG-1/shallow-2 0.050，标准 accuracy/F1 却是 Bitter-3 0.100。不能用旧 rubric 宣称某臂领先。
3. **没有稳定赢家**：跨集简单平均上 Bitter-3 F1 略高（0.208 vs shallow-2 0.187 / SAG-1 0.168），且 HotpotQA / MMLong 标准最高是 Bitter-3，CMRC / DuReader 最高是 SAG-1；但 EM 几乎全 0、每集仅 20 题，且 Bitter-3 是修复前产物；这点差异不足以判显著优劣。
4. **rubric 为什么不应作主指标**：自造、偏流程与子串覆盖、与官方口径不可比；标准指标暴露了答案正确性差距，说明下一步应先改回答形态（按官方要求输出短答案或引入受控抽取器）并扩样本，再比较三臂。

### 4.3 限制

1. **样本量**：每集 20 题、repeat=1，共 80 题 / 240 轮；没有跑多次重复，无法分离模型随机性与检索方差；EM 的 1 题粒度是 0.05。
2. **抽样窗口**：沿用试点过滤（Hotpot/CMRC 前 200/100 行、DuReader dev、MMLong PDF≤12MB 且有答案），不是全量随机。
3. **答案抽取差异**：本报告用固定首行规则 + MMLong 数字优先，不是官方 GPT-4o 抽取器，也不是人工抽取；对多段/多列表答案（MMLong List、CMRC 长句）可能过严。英文 CMRC 切分未用 NLTK 可能与官方有细微差异。
4. **Hotpot support 是段级代理**：`goldUnitIds` 是支持段落，不是官方句子级 `(title, sent_id)`；`citedIds` 也不是模型显式输出的 supporting facts。
5. **MMLong 多模态缺口**：纯文本 PDF 抽页导致 19/60 轮 error（answer 为空），错误轮按 0 分计入分母；官方是图像输入 + GPT-4o 抽取，这里只在同一输入条件下比较三臂。
6. **Bitter-3 是修复前代码**：试点在 `12-23T16-31-bitter3-evidence-util` 之前，Bitter-3 数字只代表旧实现；修复后未重跑公开集。
7. **未重跑模型 / 无新增花费**：本报告全部从既有 `turns.jsonl` 离线重算；旧试点花费约 $4.90 已记在旧报告，本轮额外模型花费 $0。

## 5. 复现命令

```bash
# 单测
bun run test scripts/eval/public/standard-metrics.test.ts

# 离线重算（把 <run> 换成 reports/benchmark/<时刻>）
bun scripts/eval/public/standard-score.ts --suite public-hotpotqa --run <run>
bun scripts/eval/public/standard-score.ts --suite public-cmrc2018 --run <run>
bun scripts/eval/public/standard-score.ts --suite public-dureader-robust --run <run>
bun scripts/eval/public/standard-score.ts --suite public-mmlongdoc --run <run>

# 快档门禁
bun run gates:fast
```
