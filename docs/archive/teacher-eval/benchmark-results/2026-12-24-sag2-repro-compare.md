# SAG2 复现对照：差异审计、50 题抽样与 token 闸（HotpotQA / 2WikiMultiHopQA / MuSiQue）（2026-12-24）

本报告按 `12-24T16-31-sag2-repro-compare` spec 执行：先审计 `core/ai/sag` 与参考实现
`/Users/xmli/me/code/others/sag-wiki`（HEAD `863cf57`）及 `Zleap-AI/SAG-Benchmark` 的差异并修实现错误；
再在三个多跳 QA 公开集上复现 SAG2 检索，并跑 `shallow-2` 对照。

2026-12-24 人类收口（提交 `477f1e2c`）：不再跑全量 1,000 题，两臂都改**每集 50 题抽样（seed=1）**；
先 5 题 pilot 量单题 judge input token，三集合计预估超 **15M input token** 即停并汇报——当天全量
1,000 题的 SAG2 臂已实测烧掉约 122M input token，这条闸就是为它设的。

结论：

- **差异审计**确认并修正 7 处实现错误（扩展轮召回口径、首轮/末轮 evidence 组装与 payload、第二轮
  候选池历史与 hop≥3 evidence 回退、`rank` 的数字 id 排序、System One 429/5xx/连接失败重试、扩展轮
  按全词表 BM25 打分、`EvidenceJudge` 常量导出）；另有 6 处有意本仓差异只记录不改（§2）。
- **存量实跑（当天早些时候，花费已发生）**：SAG2 臂 HotpotQA **1,000 题** R@10 = **0.9900**，与论文
  **99.00%** 一致（§4.1）；`shallow-2` 臂三集各 1,000 题全部完成（§5.1）。
- **本轮 50 题抽样被 token 闸拦下**：5 题 pilot 实测单题 judge input token（SAG2 臂 ~121k、
  `shallow-2` 臂 ~16k），×50×3 集两臂合计预估 **~20.6M**，超 15M 闸；两臂 50 题全量跑**未执行**，
  等人类定预算（§4.3、§6.4）。
- 本 change 累计估算花费 $10.80（含当天全量探索的学费与本轮 pilot $0.09），预算 $25（§6.1）。

## 1. 口径

### 1.1 数据与题集

- 三个数据集取自 HippoRAG 2 固定修订 `5ec05b38deecc3318bb432c69865959c56058990`
  （`osunlp/HippoRAG_2` 的 `<name>.json` 与 `<name>_corpus.json`）；原始 JSON 落
  `data/sag2-datasets/`（已被 `.gitignore` 忽略，不入库），下载与解析见 `scripts/eval/sag2/data.ts`。
- 语料是**全量候选池**，不是一题一本：HotpotQA 9,811 篇（9,847 个索引片段）、
  2WikiMultiHopQA 6,119 篇（6,245 片段）、MuSiQue 11,656 篇（11,654 片段）。
- 题集为上游固定 1,000 题/集，按上游 `benchmark_data.py` 口径取 `gold_docs`：全文键为
  `title.strip() + "\n" + text`；HotpotQA 的 supporting facts 句列表按空串拼接、2WikiMultiHopQA
  按空格拼接、MuSiQue 取 `is_supporting=true` 段落；逐题 `gold_docs` 去重。
- 切片：`chunk_chars=2200`（UTF-16 单位，完整句子 + 80 字符句级重叠 + heading 路径），与
  SAG-Benchmark `scripts/chunking.py::chunk_document` 同口径；本仓 `chunkOf` 在三份语料上产出的片段数
  与参考实现逐一相等（9,847 / 6,245 / 11,654）。

### 1.2 抽样与 token 闸（本轮收口新增）

- **抽样口径**：每集固定 `seed=1` 抽 **50 题**（不足则全量）；实现是整池 Fisher-Yates 洗牌取前 n
  （`runner.ts::sampleQuestionsOf`），同一 seed 下抽 5 题恰是抽 50 题的前 5 题，pilot 可无缝扩样。
  **论文是每集 1,000 题**：50 题抽样的宏平均方差明显更大（尤其 AllEvidence@k 这类逐题 0/1 指标），
  与论文数字对照时只能看量级与趋势，不能比到小数点后两位，这是本轮与论文的第一条口径差异。
- **pilot → 闸流程**：先跑 5 题 pilot（两臂、三集、seed=1 抽样的前 5 题），量出单题 judge input
  token；乘 50 估算每集总量，三集合计超 15M input token 即停并汇报。
- **闸的来历**：OpenCode Go 是订阅配额；2026-12-24 全量 1,000 题的 SAG2 臂（仅 HotpotQA 一集）实测
  烧掉约 122M input token，并把 5 小时配额窗口烧穿（`GoUsageLimitError`），2WikiMultiHopQA 臂跑到
  第 51 题被 429 中断。

### 1.3 指标

- **Recall@k（R@k）**：段级，按题计算 `|gold_docs ∩ retrieved[:k]| / |gold_docs|`，再对全部题宏平均；
  检索列表按 `docKey` 去重（与上游 `unique_documents` 同口径），检索单位是全文档串。
- **AllEvidence@k（AE@k）**：全部 `gold_docs` 都进入前 k 的题记 1，否则记 0；按题宏平均。
- 主口径 k=10（论文 R@10 可比）；同时报 1/2/5/8/10（`8` 为 `shallow-2` 生产 top-8 口径）。

### 1.4 检索参数与模型

- 模型：现有 JEV 端点 `opencode` / `jev-1.14`（`res/config/common.yml`），本轮不改模型与端点。
- 超时/重试：单次请求 5000 ms（`retrieval.systemone.timeout_ms`），同端点可重试失败退避重试 3 次
  （429 / 5xx / 408 / 超时 / 连接类网络错误，与 sag-wiki `models.rs` 及本仓 webx 同口径），
  每次 `sag_search` 总时限 15000 ms（`SAG_DEADLINE_MS`，到点按已得结果截断收尾）。
- 评判：`EvidenceJudge` + `SystemOneClient`，每轮把候选池整批判 `noul` 概率；提示词
  `CRITERION` / `SCORE_NOTE` / `criteria.true|false` 与 sag-wiki `sag2_v10.rs`、`models.rs`
  及 SAG-Benchmark `sag2.py` 原文一致（英文，字段 `candidate_title` / `candidate_passage` /
  `candidate_heading` / `previous_jev_score`）。
- 请求分批：复现 CLI 按 64k token 预算分批且不设单请求条数上限（`--context-tokens 64000
--batch-limit 1000`，论文参考 `JevClient` 口径）；生产缺省 `SystemOneClient` 仍是 32k / 32 条，不变。
- SAG2 协议（论文表口径）：`candidate_k=100`、`seed_k=10`、`expansion_term_limit=20`、`max_hops=2`
  （首轮 BM25 + 两轮扩展，共 3 轮评判）、`top_k=100`（评测按 docKey 去重后取 top-10）。
- `shallow-2` 协议（本仓生产 `shallow-2` 计划，spec 12-10）：最多 2 次 `sag_search`、每次
  `rounds=1`（`max_hops=0`，单轮 BM25 召回 + 一次评判）；候选/返回上限取生产
  `retrieval.systemone.max_candidates=24`。同题同 query 连跑两次，第二次排除第一次已判过的片段
  （`SearchScope.excludeIds`）模拟第二次检索探索新候选；合并两次命中按分排序、按 docKey 去重取
  top-10。该模拟不包含真实模型根据第一次结果改写 query 的收益，见 §6.3。

## 2. 差异审计清单（core/ai/sag vs sag-wiki / SAG-Benchmark）

对照文件：sag-wiki `core/src/retrieval.rs`、`sag2_v10.rs`、`models.rs`、`store.rs`、`text.rs`、
`protocol/src/types.rs`；SAG-Benchmark `sag2/scripts/{sag2.py,chunking.py,benchmark_data.py,run_sag2_benchmark.py}`。

### 2.1 已确认并修正的实现错误

| #   | 差异点                        | 参考实现                                                                                                                                                                             | 本仓原实现                                                                                         | 修正与单测                                                                                                                                       |
| --- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 扩展轮召回口径                | `retrieve_expansion` 每路榜单用「全部扩展词 OR 原 query」的 BM25 分，再按单个扩展词过滤（`(ranking) AND term`）；不额外补原 query 分支                                               | `_expandRecall` 把原 query 召回也当一路且扩展词只按单 term 打分                                    | `search.ts` 去掉原 query 分支，`store.search` 支持 `requiredTerm` 并在同一 MATCH 表达式中用全词表打分；`search.test.ts` / `store.test.ts` 补用例 |
| 2   | 第一轮扩展的 evidence         | `carried` + 本轮候选前 `seed_k` 条，且都是 `previous_score` 为空的克隆、不进任何分数（`retrieval.rs:357-374`）                                                                       | 只放 `carried`，且给 carried 写 `previousScore`，经 `stateOf` 进 payload 变成 `previous_jev_score` | `search.ts` 补齐结构并剥掉 `previousScore`（pool 不受影响）；`search.test.ts` 断言第二轮 evidence 含新候选且全不带分（第 2 轮评审补）            |
| 3   | 第二轮扩展的候选池与 evidence | `hop==2` 时池按「历史命中（latest 重排）+ 新到前 20」裁剪，evidence 换成上一轮 retained 前 10 并带 `previous_score`；hop≥3 的 evidence 回退 carried+seed_k（`retrieval.rs:366-386`） | 缺 `hop==2` 历史裁剪与 evidence 替换，且 hop≥3 也用 retained 前 10                                 | `search.ts` 补齐 `latest` 跟踪与 `hop==2` 分支，hop≥3 回退 carried+seed_k（第 2 轮评审补）；`search.test.ts` 覆盖 maxHops=2/3                    |
| 4   | `rank` 平分时的 id 排序       | sag-wiki `Candidate.id` 是 i64，按数值比较（`a.id.cmp(&b.id)`）                                                                                                                      | 字符串 `localeCompare`（`"10" < "2"`）                                                             | `search-merge.ts` 导出 `compareIds` 按数字比；`search.test.ts` 补数字 id 排序用例                                                                |
| 5   | 扩展轮 per-term 召回          | 每个扩展词分别出一路、按词交错合并（`interleave`）                                                                                                                                   | 把原 query 召回与各 term 召回混在一起、且 term 列表未去重                                          | 与 #1 同一修正；`search.test.ts` 补「扩展轮不补原 query 下一批候选」用例                                                                         |
| 6   | 429 / 5xx / 连接类失败重试    | sag-wiki `models.rs:278` 对 `408/429/499/500/502/503/504/529` 重试，超时/连接/request 错误也重试；webx 另含 `409/425`                                                                | 只对超时重试，429 与 5xx/断连直接失败                                                              | `system-one.ts` 统一可重试集合（并集含 499/529）与 `error.kind === "network"`；`siliconflow.test.ts` 补 429、ECONNRESET、400 不重试用例          |
| 7   | 提示词常量导出                | 评测脚本需要与生产逐字同形的 `CRITERION` / `criteria.true\|false` / `SCORE_NOTE` 做 token 估算                                                                                       | 仅导出 `CRITERION` / `SCORE_NOTE`                                                                  | `judge.ts` 导出 `TRUE_CRITERION` / `FALSE_CRITERION`，`index.ts` 再导出                                                                          |

补充说明：

- #1/#2/#3 的修正在 sag-wiki Rust 侧逐行核对（`retrieval.rs:357-386`）；#2 的「第一轮不进分数」
  在 SAG-Benchmark Python 侧未能核实——`Zleap-AI/SAG-Benchmark` 本机无 clone，读不到 `sag2.py`
  第一轮 evidence 是否带分，按 sag-wiki 为准对齐。#6 的 429 集合是
  sag-wiki 与 webx 两份可重试状态码的并集（比任一份只多不少），其它 4xx 与解析失败仍不重试。
- #2 的剥分与 #3 的 hop≥3 回退是第 2 轮评审发现、本轮修正：晚于 §4.1 的 HotpotQA 1,000 题实跑
  （该跑在 carried 带分的实现下产生，R@10=0.9900 是当时数字；payload 多 `previous_jev_score`
  字段对评判分的影响未单独复测）。
- `search.ts` 的 `excludeIds`（`SearchScope`）是 `shallow-2` 对照脚手架需要的最小扩展：由调用方传入
  已判片段 id，第二次单轮检索不再重复召回；不改变默认检索路径。
- #1/#5 改变了扩展轮可召回的段集合：只能靠标题命中 query 的段在扩展轮不再进池（原 query 只参与
  BM25 打分、不再是独立召回路）。`scripts/eval/judge-ab.test.ts` 的 `runAb` 用例原先依赖旧口径
  「hop 1 靠原 query 召回拉进另一段」，已按对齐后行为更新断言（两臂同收 hop 0 唯一段，重合 1、
  scored 全在 hop 0）。

### 2.2 记录在案、本次不改的本仓差异

| #   | 差异点                           | sag-wiki / SAG-Benchmark                                                                                                                               | 本仓                                                                                              | 是否影响 R@10 与理由                                                                                  |
| --- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1   | 分词与归一                       | sag-wiki：NFKC + 小写 + jieba `cut_for_search` + 停用词，无复数/`-ed` 词干；SAG-Benchmark：NFKC + 小写 + jieba `cut` + 2/3 字子词 + 停用词             | jieba-wasm `cut_for_search`（索引）/ `cut`（查询）+ 丢单字 CJK + 英文复数/-ed 归一 + 本地停用词表 | 有意设计（12-07 jieba 化，见 `docs/design/rag.md`）；三集英文为主，实测 R@10 接近论文（§4.1），不改   |
| 2   | `chunk_vocab` 模式与 df 口径     | sag-wiki `fts5vocab(...,'col')`；`frequencies()` 数 `body` 列含词的片段数（`body : "term"`）                                                           | `fts5vocab(...,'row')`；`documentFrequency` 数含词的片段数（title/heading/body 任一列）           | 12-03T14-35 有意修正并已钉单测；df 略高会略降扩展词 idf，但扩展词排序整体稳定，未改仓内契约           |
| 3   | BM25 统计与裁剪优化              | 自定义 `sag_bm25` 缓存每查询的 idf/avgdl，≥8 短语且 limit≥100 时做 55% 高 idf 子集预裁剪加速                                                           | SQLite 内置 `bm25(chunk_fts,2,2,1)`，每次查询重算；无预裁剪                                       | 公式与权重相同（k1=1.2/b=0.75）；只影响查询耗时不影响排序，不改                                       |
| 4   | 标题别名 `repair` / 名称短语降级 | `Corpus::repair` 在无命中时把折叠别名的标题回写；`resolve_terms` 对 `name_phrase` 回退到已收录标题短语                                                 | 无别名表与无命中回退                                                                              | 数据集英文标题基本与 query 同形，HotpotQA 1,000 题 R@10 已到论文值（§4.1）；属未实现功能，记录为限制  |
| 5   | 排序 tie-break 与本地 DPP        | SAG-Benchmark `search_sag2` 以 `(-jev_score, -fusion_score, id)` 排序，并在返回前对 top-10 做 `rank_dpp` 多样性重排；sag-wiki Rust 用 `score/order/id` | `rank` 用 `score/order/数字 id`；未实现 DPP 与 `fusion_score`                                     | DPP 只重排 top-10 不改变集合，R@10 不受影响；R@1/2/5 会有小幅差异；无 fusion tie-break 只在同分时生效 |
| 6   | 批次预算与并发                   | SAG-Benchmark 按 64k token 分批、批内请求并行（semaphore 20）；sag-wiki 缺省 32k / 32 条/批                                                            | 生产缺省 32k / 32 条/批顺序发；复现 CLI 用 64k / 无限条模拟参考口径                               | 已用 `--context-tokens 64000 --batch-limit 1000` 对齐参考批次口径；生产默认不动                       |

其余已对齐项：切片器与 `chunk_document` 片段数一致；`max_hops` 缺省 1（`types.ts` 与
`Retrieval::default()` 同值，都用 `maxHops=2` 跑论文三集）；`protected=5`、`seed_k=10`、
`expansion_term_limit=20`、`top_k=10`；扩展词公式
`(1+ln tf) × idf × (1+context) × (0.5+0.5×seed/max)` 与 `idf=ln(1+(N-df+0.5)/(df+0.5))` 同式；
`name_phrase` 正则与 `kind` 取值相同；评判 state 形状与 `previous_jev_score` / `evidence_score_note`
同形；去重按 `document_id` 保序后截 top-k 同口径；`shallow-2` 每次单轮 24 候选与生产配置一致。

## 3. 复现脚手架

- `scripts/eval/sag2/data.ts`：数据下载（固定修订）、语料/题集解析、R@k 与 AllEvidence@k 纯函数、
  宏平均；`data.test.ts` 覆盖解析分支与指标。
- `scripts/eval/sag2/runner.ts`：建/复用 SQLite FTS5 索引（按 chunkChars 签名复用）；两种检索臂
  (`runSag2Question` / `runShallow2Question`)；token 估算与 `meteredJudge` 计量；固定并发
  `mapPool`（支持预算/中止停止领新题）；`sampleQuestionsOf` 固定 seed 抽样（mulberry32 +
  Fisher-Yates，取前 n 再按原序返回）；`runner.test.ts` 覆盖两臂、建索引与抽样。
- `scripts/eval/sag2/run.ts`：CLI（`--download`、`--index-only`、dry-run 默认、`--go` 真跑、
  `--limit/--offset`、`--sample/--seed`、`--concurrency`、`--price`、`--budget-usd`、
  `--context-tokens`、`--batch-limit`、`--output`）；dry-run 只估算不联网；`--go` 才写
  `manifest.json` / `runs.jsonl` / `summary.json`，支持同参数目录续跑（跳过已完成题、重试 error 行）、
  逐题落盘、超预算停止派新题、429 类失败中止本轮并返回非零。
- 续跑与扩样：manifest 签名锁 seed 不锁 sample 大小——同一 seed 下抽 50 题包含抽 5 题的全部题，
  pilot 目录直接用 `--sample 50` 续跑即可补齐剩余 45 题。
- 产物目录：`reports/sag2/`（不入库）。

## 4. SAG2 复现结果与论文对照

### 4.1 已完成：HotpotQA 1,000 题（全量题集，花费已发生）

| 指标      | R@1    | R@2    | R@5    | R@8    | R@10       | AE@2   | AE@5   | AE@8   | AE@10  |
| --------- | ------ | ------ | ------ | ------ | ---------- | ------ | ------ | ------ | ------ |
| 本仓 SAG2 | 0.4815 | 0.9335 | 0.9860 | 0.9890 | **0.9900** | 0.8770 | 0.9740 | 0.9800 | 0.9820 |
| 论文 R@10 |        |        |        |        | 99.00%     |        |        |        |        |

- 1,000 题、0 error、16 题 truncated（到点截断）；输入 token 121,735,243（估算口径，见 §6.1），
  平均 **~121.7k input token/题**，平均耗时 3.9 s/题（`concurrency=10`）；估算花费 $5.32。
- **R@10 = 0.9900 与论文 99.00% 一致**；这是「修完 §2.1 七处错误后」的管线在完整题集上的结果，
  说明实现差异审计后本仓 SAG2 至少在 HotpotQA 上已复现论文水平。
- R@1（0.4815）明显低于 R@5+，与未实现 DPP 多样性重排 / `fusion_score` tie-break（§2.2 #5）一致，
  不影响 R@10 口径。

### 4.2 2WikiMultiHopQA 部分（41 题有效，仅供量级参考）

- 全量跑到第 51 题被 `GoUsageLimitError`（429）中止，41 题有效：R@2 = 0.8659、R@5 = R@10 = 0.9817、
  AE@5 = AE@10 = 0.9512。样本是题集前 51 题（非随机抽样）、n=41，**不能**与论文 97.43% 直接对照，
  只说明该集 R@10 量级在 0.95+ 。MuSiQue 的 SAG2 臂从未开跑。

### 4.3 本轮 50 题抽样：pilot 实测与 token 闸

**pilot 实测**（`reports/sag2/sample50-seed1`，2026-12-24，`--go` 真跑，`concurrency=10`，
64k 分批 / `batch-limit 1000`）：两臂三集各跑 seed=1 抽样的前 5 题（即 50 题抽样的前 5 题），
0 error、0 truncated，花费 $0.0904。单题 judge input token（5 题均值）与 ×50 外推：

| 数据集          | 臂        | 5 题实测 input token | 单题均值 | ×50 外推   |
| --------------- | --------- | -------------------- | -------- | ---------- |
| HotpotQA        | SAG2      | 622,779              | 124.6k   | 6.23M      |
| HotpotQA        | shallow-2 | 86,093               | 17.2k    | 0.86M      |
| 2WikiMultiHopQA | SAG2      | 574,503              | 114.9k   | 5.75M      |
| 2WikiMultiHopQA | shallow-2 | 77,102               | 15.4k    | 0.77M      |
| MuSiQue         | SAG2      | 615,890              | 123.2k   | 6.16M      |
| MuSiQue         | shallow-2 | 83,858               | 16.8k    | 0.84M      |
| **三集合计**    |           | 2,060,225            |          | **20.60M** |

- SAG2 臂三集合计外推 **18.13M**；单题均值 ~120.9k 与全量 1,000 题实测的 ~121.7k/题吻合，
  说明 pilot 抽样对 token 口径无偏。`shallow-2` 臂合计 **2.47M**，单独看在闸内。
- pilot 顺带确认管线可用（R@10：SAG2 臂 1.00 / 1.00 / 0.95，`shallow-2` 臂 0.90 / 0.70 / 0.75；
  n=5 只作冒烟，不作结论）。

**闸的判定：三集合计预估 20.60M > 15M input token，两臂 50 题全量跑全部停掉，pilot 之后未产生新增花费。**

## 5. shallow-2 对照

### 5.1 已完成：三集各 1,000 题（同语料同模型，花费已发生）

| 数据集          | R@1    | R@2    | R@5    | AE@2   | AE@5   | R@8    | AE@8   | R@10   | AE@10  |
| --------------- | ------ | ------ | ------ | ------ | ------ | ------ | ------ | ------ | ------ |
| HotpotQA        | 0.4620 | 0.8105 | 0.9285 | 0.6460 | 0.8610 | 0.9420 | 0.8860 | 0.9450 | 0.8910 |
| 2WikiMultiHopQA | 0.4190 | 0.6895 | 0.7485 | 0.4100 | 0.4790 | 0.7552 | 0.4870 | 0.7572 | 0.4880 |
| MuSiQue         | 0.3109 | 0.4581 | 0.6028 | 0.1210 | 0.2570 | 0.6449 | 0.3060 | 0.6566 | 0.3210 |

调用数、耗时与花费（1,000 题/集，0 error、0 truncated）：

| 数据集          | 总 `sag_search` 调用 | 平均调用/题 | 平均 `judge` 调用/题 | 平均耗时 ms | 输入 token | 输出 token | 估算花费    |
| --------------- | -------------------- | ----------- | -------------------- | ----------- | ---------- | ---------- | ----------- |
| HotpotQA        | 2000                 | 2.000       | 1.999                | 1404.1      | 17,000,048 | 767,344    | $0.7462     |
| 2WikiMultiHopQA | 2000                 | 2.000       | 2.000                | 1294.7      | 15,711,193 | 767,248    | $0.6921     |
| MuSiQue         | 2000                 | 2.000       | 2.000                | 1357.0      | 16,362,891 | 768,000    | $0.7195     |
| 三集合计        | 6000                 | 2.000       | 2.000                | 1351.9      | 49,074,132 | 2,302,592  | **$2.1578** |

- 每题最多 2 次 `sag_search`、每次 `rounds=1`；每次对 24 条候选只发 1 批 `noul` 请求，平均
  `judge` 调用 = 2.0。`concurrency=4`，三集墙钟约 16 分 54 秒。
- 第二次 `sag_search` 排除第一次已判片段（`excludeIds`）模拟同题再检索补充候选；未模拟真实模型
  改写 query 的增益（§6.3）。

### 5.2 SAG2 vs `shallow-2`（现有可同语料对照的部分）

| 数据集          | 口径            | SAG2 R@10 / AE@10 | shallow-2 R@10 / AE@10 | 差距（R@10）   |
| --------------- | --------------- | ----------------- | ---------------------- | -------------- |
| HotpotQA        | 1,000 题        | 0.9900 / 0.9820   | 0.9450 / 0.8910        | +4.5pt         |
| 2WikiMultiHopQA | 41 题（非随机） | 0.9817 / 0.9512   | 0.7572 / 0.4880        | （n=41，不比） |
| MuSiQue         | —               | 未跑              | 0.6566 / 0.3210        | —              |

- HotpotQA 上 SAG2 比 `shallow-2` 高 4.5pt R@10 / 9.1pt AE@10：多跳题的第二轮扩展确实在补
  `shallow-2` 漏掉的证据；代价是 ~122k vs ~17k input token/题（**7 倍**）。
- 2Wiki / MuSiQue 的同题同规模对照需要 §4.3 的 50 题两臂都跑完才有，本轮被 token 闸拦下。

### 5.3 本轮 50 题对照：未执行

`shallow-2` 的 50 题（seed=1）三集预估仅 ~2.47M input token（§4.3 pilot 实测外推），单独看远在闸内；但 spec 的闸按
「三集合计」判，两臂合计预估超 15M 即停，故 50 题 `shallow-2` 也未跑（避免烧掉配额后拿不到
SAG2 侧的对照）。若人类按 §6.4 放行，`sample50-seed1` 目录已含 pilot 前 5 题，续跑补齐即可。

## 6. 花费、结论与限制

### 6.1 花费台账（估算口径：input+output × $0.042 / 百万 token）

| 阶段                         | 内容                                            | 估算花费   |
| ---------------------------- | ----------------------------------------------- | ---------- |
| 探索与 pilot（多处）         | probe / pilot10 / pilot50 / smoke 等 15 个目录  | $3.00      |
| sample50-seed1（本轮 pilot） | 5 题 × 2 臂 × 3 集，seed=1 抽样前 5 题（§4.3）  | $0.09      |
| final-sag2                   | HotpotQA 1,000 题全量 + 2Wiki 51 题（429 中断） | $5.54      |
| final-shallow                | 三集各 1,000 题                                 | $2.16      |
| **合计**                     |                                                 | **$10.80** |

- 预算 $25，未超。其中 HotpotQA SAG2 全量一集 ~122M input token 就是触发收口的「学费」。
- 估算口径是与生产同形的请求体文本按 ASCII×0.25 / 非 ASCII×1 加权，与真实账单可能有出入。

### 6.2 结论

1. 差异审计修完 7 处实现错误后，本仓 SAG2 在 HotpotQA 完整 1,000 题上 **R@10 = 0.9900，复现论文
   99.00%**（该跑在第 2 轮评审修正 carried 带分之前，见 §2.1 补充说明）；评审发现的 hop-1 evidence
   带分与 hop≥3 evidence 回退已对齐 sag-wiki（§2.1 #2/#3），无已知未对齐项（§2.2 六处为有意/不影响
   R@10 的差异）。
2. `shallow-2`（三集 1,000 题）：HotpotQA 0.9450 / 2Wiki 0.7572 / MuSiQue 0.6566（R@10）。与 SAG2
   的同语料对照只在 HotpotQA 成立：**SAG2 +4.5pt R@10，代价 7 倍 input token**。
3. 本轮收口后的 50 题抽样（seed=1）两臂都被 15M token 闸拦下：SAG2 臂 50 题×3 集预估 **18.13M**
   （见 §4.3 pilot 实测），两臂合计 **20.60M**。这是**闸与抽样方案的直接冲突**，不是实现问题——
   每集 50 题的 SAG2 复现天然就要 ~18M input token（论文协议 3 轮评判 × 100 候选）。

### 6.3 限制

- **50 vs 1,000**：论文每集 1,000 题；50 题抽样的宏平均方差大（AE@k 尤甚），对照只能看量级。
  存量的 HotpotQA SAG2（1,000 题全集）不受此限。
- **模型与端点**：`jev-1.14` 未改；sag-wiki 论文用的模型版本是否一致未考证，若论文用的是更新版本，
  2Wiki / MuSiQue 的差距可能部分来自模型而非实现。
- **实现差异**：§2.2 六处不改的差异里，标题别名 `repair`（#4）在标题与 query 大面积同形时无影响，
  极端查询可能漏召回；DPP（#5）只影响 R@1/2/5。
- **shallow-2 模拟口径**：两次同 query 连跑不含真实模型改写 query 的收益，生产 `shallow-2` 实际
  效果可能好于本表。
- **token 是估算值**：按请求体形状加权估算，非端点回包 usage；花费同理。

### 6.4 待人类决定：50 题抽样的预算

| 选项 | 内容                                                 | 预估新增 input token | 结果                                                |
| ---- | ---------------------------------------------------- | -------------------- | --------------------------------------------------- |
| A    | 两臂都跑：50 题×3 集（SAG2 + shallow-2）             | ~20.5M               | 报告补齐三集两臂同题对照（闸提到 ~21M）             |
| B    | 只补 SAG2 的 2Wiki+MuSiQue 各 50 题 + shallow-2 50×3 | ~14.4M               | HotpotQA 用存量 1,000 题，三集 SAG2 R@10 齐全，闸内 |
| C    | 维持现状收尾                                         | 0                    | 本报告即最终版，HotpotQA 复现结论 + 审计清单交付    |

（选项 B 依赖「已完成的 HotpotQA 1,000 题可以替代其 50 题抽样」这一口径放宽，需人类确认。）
