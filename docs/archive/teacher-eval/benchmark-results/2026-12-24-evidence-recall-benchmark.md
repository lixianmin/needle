# 证据召回评测（HotpotQA + MuSiQue，三臂，100 题/集）（2026-12-24）

本报告按 `12-24T08-40-evidence-recall-benchmark` spec 执行：只评证据召回（不评答案），
段级 **Recall@k** 与 **AllEvidence@k**（k=8 与 10），门槛 **Recall@8 ≥ 0.95**、
**AllEvidence@8 ≥ 0.90**；在 HotpotQA 与 MuSiQue 各 100 题（seed=1）上用当前 main 的三臂
`SAG-1` / `shallow-2` / `Bitter-3` 实跑。两集共用 `scripts/eval/retrieval/recall.ts` 纯函数模块。

结论先行：**HotpotQA 上 SAG-1（Recall@8 0.995 / AllEvidence@8 0.990）与 shallow-2
（0.990 / 0.980）两项门槛均达标，Bitter-3（0.790 / 0.580）两项均未达标。MuSiQue 上三臂均未达标
（SAG-1 0.902 / 0.800、shallow-2 0.841 / 0.660、Bitter-3 0.592 / 0.240）**；MuSiQue 的漏召回集中在
多跳题漏 1～多个支持段，是当前需要优先改进的检索覆盖问题。两集合计花费约 **$13.52**（≤ $15 预算）。

## 1. 口径

- **段级 Recall@k**：每轮取 `turns.jsonl` 的 `evidenceUnitIds` 前 k 个 unit，计算覆盖该题去重后
  `goldUnitIds` 的比例 `|top-k ∩ gold| / |gold|`；按题等权宏平均（先算每题比例，再对 100 题平均）。
  无 gold 的题记满分 1。
- **AllEvidence@k**：全部 gold 段都进入 top-k 的题记 1，否则记 0；按题等权宏平均（即全中题比例）。
  无 gold 的题记 1。
- **k**：同时报 k=8 与 k=10（k=10 对齐 SAG2 论文 R@10 口径）。
- **门槛**：Recall@8 ≥ 0.95、AllEvidence@8 ≥ 0.90，逐集逐臂分别判定。
- **题集与抽样**（固定 seed=1，`sampleWithSeed` Fisher-Yates 后取前缀，实现见
  `scripts/eval/retrieval/recall.ts`）：
  - **HotpotQA**（`public-hotpotqa`）：HF `hotpotqa/hotpot_qa` distractor validation 前 200 行，
    过滤「至少 2 个 supporting title 且都在 context 中」后 200 题可用，seed=1 抽 100 题。一题一本
    （10 个段落各一户 md），段落=unit；`goldUnitIds` 为支持段落对应 unit（每题 2 段）。
  - **MuSiQue**（`public-musique`）：HF `dgslibisey/MuSiQue` 的 `musique_ans_v1.0_dev.jsonl`
    （2,417 题），过滤 id/question/answer 非空、可解析段落非空，并要求 `is_supporting=true` 段落
    ≥ 2 个；全部段落（2～4 个支持段 + 干扰段）作一题一本语料，段落=unit，seed=1 抽 100 题。
    原始数据只落 `data/public-datasets/musique/`（`data/` 忽略，不入库），许可 CC BY 4.0。
- 原始数据不提交仓库；题集与 fixture 入库：`scripts/eval/datasets/public/hotpotqa/questions.jsonl`、
  `scripts/eval/datasets/public/musique/questions.jsonl`、`scripts/eval/datasets/public/fixtures/musique-rows.json`，
  manifest `public-hotpotqa`（100 题）与新增 `public-musique`（100 题）。

## 2. 三臂结果表

### 2.1 HotpotQA（100 题，seed=1，repeat=1）

| 指标           | SAG-1     | shallow-2 | Bitter-3 |
| -------------- | --------- | --------- | -------- |
| Recall@8       | **0.995** | **0.990** | 0.790    |
| AllEvidence@8  | **0.990** | **0.980** | 0.580    |
| Recall@10      | **0.995** | **0.995** | 0.910    |
| AllEvidence@10 | **0.990** | **0.990** | 0.820    |

### 2.2 MuSiQue（100 题，seed=1，repeat=1）

| 指标           | SAG-1 | shallow-2 | Bitter-3 |
| -------------- | ----- | --------- | -------- |
| Recall@8       | 0.902 | 0.841     | 0.592    |
| AllEvidence@8  | 0.800 | 0.660     | 0.240    |
| Recall@10      | 0.902 | **0.943** | 0.790    |
| AllEvidence@10 | 0.800 | **0.870** | 0.520    |

### 2.3 门槛判断

| 数据集   | 臂        | Recall@8（≥0.95） | AllEvidence@8（≥0.90） | 结论       |
| -------- | --------- | ----------------- | ---------------------- | ---------- |
| HotpotQA | SAG-1     | 0.995 达标        | 0.990 达标             | 两项达标   |
| HotpotQA | shallow-2 | 0.990 达标        | 0.980 达标             | 两项达标   |
| HotpotQA | Bitter-3  | 0.790 未达标      | 0.580 未达标           | 两项未达标 |
| MuSiQue  | SAG-1     | 0.902 未达标      | 0.800 未达标           | 两项未达标 |
| MuSiQue  | shallow-2 | 0.841 未达标      | 0.660 未达标           | 两项未达标 |
| MuSiQue  | Bitter-3  | 0.592 未达标      | 0.240 未达标           | 两项未达标 |

## 3. 运行统计、调用数与花费

- 被测模型 `deepseek/deepseek-flash`，thinking off；评委 `deepseek-v4-pro`（`--judge-model`），
  三臂盲评按既有 `benchmark-ab.ts` 流程执行（本轮只汇报证据召回指标，不使用答案 EM/F1 或盲评分数）。
- 价格口径沿用试点 `--price 0.002` /K token 的估算，非厂商账单；所有 token 含 agent loop 与盲评。
- HotpotQA 运行产物 `reports/benchmark/2026-12-24T08-48-07`（100 题，无 error 轮）。
  - SAG-1：model 201 次 / 检索 100 次，检索均值 1057.24 ms，总耗时均值 3601.82 ms，tokens 585,804，$1.1716
  - shallow-2：model 217 次 / 检索 117 次，检索均值 840.40 ms，总耗时均值 3490.90 ms，tokens 659,640，$1.3193
  - Bitter-3：model 371 次 / 检索 363 次，检索均值 3.63 ms，总耗时均值 3620.90 ms，tokens 1,193,778，$2.3876
  - 盲评 100 次 / 0 失败，tokens 471,400，$0.9428；**合计 $5.8212（tokens 2,910,622）**。
- MuSiQue 运行产物：`reports/benchmark/2026-12-24T09-55-31`（前 92 题，因 `--max-tokens 3500000`
  在 3,508,638 token 处中止）+ 续跑 `reports/benchmark/2026-12-24T11-39-13`（余 8 题，24 turns）；
  合并 turns 在 `reports/benchmark/2026-12-24-musique-100-merged/turns.jsonl`（100 题 / 300 turns）。
  含 2 个 error 轮（SAG-1 1、shallow-2 1），按既有口径计入分母。
  - SAG-1：model 207 次 / 检索 102 次，检索均值 1642.28 ms，总耗时均值 4864.55 ms，tokens 610,168，$1.2203
  - shallow-2：model 277 次 / 检索 176 次，检索均值 1418.72 ms，总耗时均值 5710.29 ms，tokens 925,906，$1.8518
  - Bitter-3：model 490 次 / 检索 562 次，检索均值 5.73 ms，总耗时均值 6332.34 ms，tokens 1,735,921，$3.4718
  - 盲评 100 次 / 0 失败，tokens 575,580，$1.1512；**合计 $7.6952（tokens 3,847,575）**。
- **两集总花费估算 $13.5164 ≈ $13.52（tokens 6,758,197）≤ $15 预算**；
  dry-run 估算两集共 $11.40（每集 100 题 × 3 臂 × 1 轮 + 100 次盲评，2,850,000 token/集）。
  首次 MuSiQue 跑因硬上限中止后只补跑剩余 8 题，未重跑已完成题；总花费已含中止轮与续跑轮。

## 4. 与 SAG2 论文 R@10 对照

SAG2（arXiv:2610.22588）表内 R@10：HotpotQA **99.00%**、2WikiMultiHopQA **97.43%**、
MuSiQue **86.62%**（各 1,000 题；检索评测用 BM25 + decision model 的多轮检索）。

| 数据集   | SAG2 论文 R@10（1,000 题） | 本报告 R@10（100 题，三臂）                    | 差异说明                                                                                                                               |
| -------- | -------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| HotpotQA | 99.00%                     | SAG-1 99.5% / shallow-2 99.5% / Bitter-3 91.0% | 样本 100 vs 1,000；本评测一题一本文本 10 段，语料远小于论文全域检索；本报告是端到端 agent 跑出的证据 unit 召回，不是论文检索-only 管线 |
| MuSiQue  | 86.62%                     | SAG-1 90.2% / shallow-2 94.3% / Bitter-3 79.0% | 样本 100 vs 1,000；本评测一题一本约 20 段，仍比论文全域语料小；SAG-1/shallow-2 的 R@10 高于论文数字不能直接外推，Bitter-3 低于论文     |

（2WikiMultiHopQA 本轮未接入；MuSiQue 为优先第二集，下载/解析未受阻。）

## 5. 漏召回统计与下一步建议

- **逐题漏召回题数（k=8 / k=10）**：
  - HotpotQA：SAG-1 1 / 1 题（漏 1 / 1 个 gold 段）；shallow-2 2 / 1 题（漏 2 / 1 个 gold 段）；
    Bitter-3 42 / 18 题（漏 42 / 18 个 gold 段）。
  - MuSiQue：SAG-1 20 / 20 题（漏 30 / 30 个 gold 段）；shallow-2 34 / 13 题（漏 45 / 15 个 gold 段）；
    Bitter-3 76 / 48 题（漏 108 / 59 个 gold 段）。
  - 与 AllEvidence 对应：HotpotQA 的 AE@8 分别为 0.990 / 0.980 / 0.580；MuSiQue 为 0.800 / 0.660 / 0.240。
- **主要现象**：
  1. HotpotQA 上 SAG-1/shallow-2 已接近满分，Bitter-3 在 k=8 有 42 题漏至少一个支持段，但 k=10 降到
     18 题，说明问题在排序截断（top-8 后仍有支持段）。
  2. MuSiQue 对三臂都明显更难：SAG-1 k=8 与 k=10 相同（20 题漏段均未在 top-10 补救），shallow-2
     与 Bitter-3 的 k=10 比 k=8 明显回升（AE@8→AE@10：0.660→0.870、0.240→0.520），同样是支持段被排在
     后面或整段未召回；多跳题常有 2～4 个支持段，漏 1 段即 AE=0。
  3. 漏召回明细中的 gold 段标题见 §8；多数为多跳题只命中其中 1 个支持段，或 Bitter-3 的原始工具调用
     只返回部分段落。
- **下一步建议（本轮不改检索算法，仅记录）**：
  1. 优先在 MuSiQue 上分析覆盖与截断：提高多跳候选覆盖（检索轮次/扩展查询）或调大返回 k 仅作为诊断，
     不直接当修复；对 shallow-2/Bitter-3 的 k=8→10 回升题逐题看漏段排名。
  2. 对 Bitter-3 的 `raw_*` 检索，检查多跳支持段被挤出的原因（候选构造与返回条数），与 SAG-1/shallow-2
     的差距主要在排序覆盖而非句级匹配。
  3. 后续若扩到 1,000 题再与 SAG2 论文直接比较；本轮 100 题仅作样本内观测与门槛验收。

## 6. 复现命令

```bash
# 下载/构建第二集与扩样（data/ 不入库）
ENV=dev bun scripts/eval/public/download.ts --skip-hotpot --skip-multihop --skip-mmlong --skip-cmrc --skip-dureader
ENV=dev bun scripts/eval/public/build.ts --only public-hotpotqa
ENV=dev bun scripts/eval/public/build.ts --only public-musique

# 共用召回模块与公开集单测
bun run test scripts/eval/retrieval/recall.test.ts scripts/eval/public/adapters.test.ts

# dry-run 估算（每集 100 题估算 $5.70，两集约 $11.40）
ENV=dev bun scripts/eval/benchmark-ab.ts --suite public-hotpotqa \
  --arms SAG-1,shallow-2,bitter-3 --seed 1 --repeat 1 \
  --judge-model deepseek-v4-pro --price 0.002
ENV=dev bun scripts/eval/benchmark-ab.ts --suite public-musique \
  --arms SAG-1,shallow-2,bitter-3 --seed 1 --repeat 1 \
  --judge-model deepseek-v4-pro --price 0.002

# 实跑（HotpotQA 一次完成；MuSiQue 首次在 92 题触及 max-tokens 后只补跑剩余 8 题）
ENV=dev bun scripts/eval/benchmark-ab.ts --suite public-hotpotqa \
  --arms SAG-1,shallow-2,bitter-3 --seed 1 --repeat 1 \
  --judge-model deepseek-v4-pro --price 0.002 --max-tokens 3500000 --go
ENV=dev bun scripts/eval/benchmark-ab.ts --suite public-musique \
  --arms SAG-1,shallow-2,bitter-3 --seed 1 --repeat 1 \
  --judge-model deepseek-v4-pro --price 0.002 --max-tokens 3500000 --go

# 共用召回汇总（任意集、任意 run；输出 Recall@k / AllEvidence@k / 漏召回 JSON 与表格）
bun scripts/eval/retrieval/recall-score.ts --suite public-hotpotqa --run reports/benchmark/2026-12-24T08-48-07
bun scripts/eval/retrieval/recall-score.ts --suite public-musique --run reports/benchmark/2026-12-24-musique-100-merged

# 快档门禁
bun run gates:fast
```

## 7. 限制

- 每集 100 题、repeat=1；1 题变化对应 0.01 Recall / 0.01 AllEvidence 量级，结果只作本轮单点观测。
- 一题一本（HotpotQA 10 段 / MuSiQue 约 20 段）使语料远小于 SAG2 论文的 Wiki 全域检索；本报告只
  在相同设置内做三臂对照，不与论文数字做同口径排名。
- MuSiQue 包含 2 个 error 轮（SAG-1 1、shallow-2 1），按既有评测口径计入分母；首次运行在 92 题后
  触及 `--max-tokens` 硬上限，续跑同一 seed 补完余 8 题，未改算法、臂实现或题集。
- 只评证据召回（段级 gold unit）；不评答案 EM/F1，不采信盲评结果；盲评成本仅为 `benchmark-ab.ts`
  既有流程的附带开销，已计入总花费。
- 原始数据集只在本地 `data/public-datasets/`（不入库）；花费为按 `--price 0.002` 估算，不是账单。

## 8. 漏召回清单（k=8 与 k=10）

### HotpotQA · k=8

#### HotpotQA · SAG-1 · k=8（1 题）

| 题 id                             | 问题摘要                                                                    | 漏召回 gold 段           |
| --------------------------------- | --------------------------------------------------------------------------- | ------------------------ |
| `hotpot-5ae057fd55429945ae959328` | Robert Smith founded the multinational company headquartered in what cit... | General Mills（…QVE3GG） |

#### HotpotQA · shallow-2 · k=8（2 题）

| 题 id                             | 问题摘要                                                                    | 漏召回 gold 段              |
| --------------------------------- | --------------------------------------------------------------------------- | --------------------------- |
| `hotpot-5ae748d1554299572ea547b0` | Marcus Wayne Garland spent nine seasons with an American professional ba... | Wayne Garland（…YJMHM9）    |
| `hotpot-5a879adb5542996e4f30887f` | What other political position did the person who introduced the DISCLOSE... | Chris Van Hollen（…YVCZ01） |

#### HotpotQA · Bitter-3 · k=8（42 题）

| 题 id                             | 问题摘要                                                                    | 漏召回 gold 段                                    |
| --------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------- |
| `hotpot-5a774e9c55429972597f14f3` | David Huntsinger has worked with this gospel singer born in the month of... | Larnelle Harris（…RP8GFD）                        |
| `hotpot-5ae7eaf65542994a481bbe1d` | When was the former Indian cricketer who made his ODI debuts during the ... | Zaheer Khan（…KS01F4）                            |
| `hotpot-5a8e1027554299653c1aa15f` | Which year and which conference was the 14th season for this conference ... | 2009 Big 12 Conference football season（…WVC2Y2） |
| `hotpot-5a713ea95542994082a3e6e4` | Alvaro Mexia had a diplomatic mission with which tribe of indigenous peo... | Indigenous peoples of Florida（…CYX8GY）          |
| `hotpot-5a8c4c625542995e66a475a1` | Which airplane was this Major test-flying after whom the base, that 514t... | Hill Air Force Base（…C6SDP4）                    |
| `hotpot-5ae2070a5542994d89d5b313` | Which performance act has a higher instrument to person ratio, Badly Dra... | Wolf Alice（…CJA17H）                             |
| `hotpot-5ab29c24554299449642c932` | Are Giuseppe Verdi and Ambroise Thomas both Opera composers ?               | Ambroise Thomas（…56AX97）                        |
| `hotpot-5a7cbf8c554299452d57b9f4` | Which came out first, Dinosaur or McFarland, USA                            | McFarland, USA（…MZC7K3）                         |
| `hotpot-5ab28019554299722f9b4d51` | What amount was the settlement that the character from the Son of al Qua... | Omar Khadr（…K066Y8）                             |
| `hotpot-5a887bc0554299206df2b2b6` | The Argentine PGA Championship record holder has won how many tournament... | Roberto De Vicenzo（…07ARPF）                     |
| `hotpot-5ae33c4d5542992f92d82262` | Robert Suettinger was the national intelligence officer under which form... | Bill Clinton（…M1P9T2）                           |
| `hotpot-5a8ee6915542990e94052bad` | What season was the character introduced that becomes the main antagonis... | The Legend of Korra（…VEF7SR）                    |
| `hotpot-5a7c960655429935c91b5244` | The 1974 Texas Tech Raiders football team represented what public resear... | Texas Tech University（…SSS4CV）                  |
| `hotpot-5aba5d2e55429901930fa799` | What was the name of a woman from the book titled "Their Lives: The Wome... | Their Lives（…TXGY7J）                            |
| `hotpot-5a79311755429970f5fffe67` | A Japanese manga series based on a 16 year old high school student Ichit... | Masakazu Katsura（…D8AT71）                       |
| `hotpot-5ab6ba245542995eadef007f` | Are Bamboo Mañalac and Danny Jones both musicians?                          | Danny Jones（…J5DR5K）                            |
| `hotpot-5ae748d1554299572ea547b0` | Marcus Wayne Garland spent nine seasons with an American professional ba... | Wayne Garland（…YJMHM9）                          |
| `hotpot-5ae74fc45542997b22f6a6b4` | What is the full name of the viral respiratory disease in which Yi Guan'... | Timeline of the SARS outbreak（…GT5JYG）          |
| `hotpot-5a7625c7554299109176e668` | What podcast was the cheif executive officer of Nerdist Industries a gue... | Comedy Film Nerds（…G5XYCM）                      |
| `hotpot-5ac3165c5542995ef918c10a` | Which American film director hosted the 18th Independent Spirit Awards i... | John Waters（…1DJFDS）                            |
| `hotpot-5ab5ed505542997d4ad1f255` | Who is Bruce Spizer an expert on, known as the most influential act of t... | The Beatles（…512WCM）                            |
| `hotpot-5a8db19d5542994ba4e3dd00` | Are Local H and For Against both from the United States?                    | For Against（…KCD9DM）                            |
| `hotpot-5a88658955429938390d3f47` | Rostker v. Goldberg held that the practice of what way of filling armed ... | Conscription in the United States（…AYWZ8J）      |
| `hotpot-5ae63dad55429929b0807afe` | When was the British author who wrote the novel on which "Here We Go Rou... | Hunter Davies（…YW5H2C）                          |
| `hotpot-5ae819ac55429952e35eaa16` | What station broadcast the episode "Marry Me a Little, Marry Me a Little... | Will &amp; Grace（…38TFBA）                       |
| `hotpot-5add61d65542995b365fab21` | What type of forum did a former Soviet statesman initiate?                  | World Summit of Nobel Peace Laureates（…611MJV）  |
| `hotpot-5ae738f75542991bbc9761c4` | What year was the brother of this first round draft pick by the Washingt... | Boss Bailey（…AH6SVG）                            |
| `hotpot-5ab2c5e255429916697740ba` | Which professional ice hockey position does the Captain of the National ... | Jonathan Toews（…5807QR）                         |
| `hotpot-5a74106b55429979e288289e` | Where is the company that Sachin Warrier worked for as a software engine... | Tata Consultancy Services（…TFSHP1）              |
| `hotpot-5a8bb29b554299240d9c2089` | Which American film actor and dancer starred in the 1945 film Johnny Ang... | George Raft（…ZFAR04）                            |
| `hotpot-5a85fb085542994775f606de` | What is the name of the executive producer of the film that has a score ... | Alien (film)（…5RW7B5）                           |
| `hotpot-5a86ebac55429960ec39b6d6` | Handi-Snacks are a snack food product line sold by what American multina... | Mondelez International（…ZM7WW6）                 |
| `hotpot-5ae2dfd155429928c423951b` | Which of the city at the south of Shelly Beach, New South Wales is a loc... | City of Newcastle（…GTBWH8）                      |
| `hotpot-5a722b8655429971e9dc9329` | Who was the writer of These Boots Are Made for Walkin' and who died in 2... | Lee Hazlewood（…FAGGT3）                          |
| `hotpot-5abcfc365542993a06baf9d6` | What year did the series on CBS, starring the actor who known for his ro... | CBS Television Workshop（…KX24JQ）                |
| `hotpot-5a75f0ea5542994ccc91866c` | What major truck road is located in Backford Cross?                         | A41 road（…A1TX4Z）                               |
| `hotpot-5a7a1cd85542990783324e65` | What was the 58th quadrennial American presidential election held after ... | Michigan Democratic primary, 2016（…2R7SKB）      |
| `hotpot-5a77c1505542997042120b1b` | Which song was behind the third single on the album "A Lot About Livin' ... | We'll Burn That Bridge（…3VMWZF）                 |
| `hotpot-5a7625e8554299109176e66a` | In which year was the King who made the 1925 Birthday Honours born?         | George V（…ERSPEF）                               |
| `hotpot-5aba7cfe554299232ef4a2fd` | The 2017–18 Wigan Athletic F.C. season will be a year in which the team ... | EFL Cup（…X4NW4C）                                |
| `hotpot-5a80721b554299485f5985ef` | The Livesey Hal War Memorial commemorates the fallen of which war, that ... | World War II casualties（…YY4H5V）                |
| `hotpot-5ae057fd55429945ae959328` | Robert Smith founded the multinational company headquartered in what cit... | General Mills（…QVE3GG）                          |

### HotpotQA · k=10

#### HotpotQA · SAG-1 · k=10（1 题）

| 题 id                             | 问题摘要                                                                    | 漏召回 gold 段           |
| --------------------------------- | --------------------------------------------------------------------------- | ------------------------ |
| `hotpot-5ae057fd55429945ae959328` | Robert Smith founded the multinational company headquartered in what cit... | General Mills（…QVE3GG） |

#### HotpotQA · shallow-2 · k=10（1 题）

| 题 id                             | 问题摘要                                                                    | 漏召回 gold 段           |
| --------------------------------- | --------------------------------------------------------------------------- | ------------------------ |
| `hotpot-5ae748d1554299572ea547b0` | Marcus Wayne Garland spent nine seasons with an American professional ba... | Wayne Garland（…YJMHM9） |

#### HotpotQA · Bitter-3 · k=10（18 题）

| 题 id                             | 问题摘要                                                                    | 漏召回 gold 段                                    |
| --------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------- |
| `hotpot-5a774e9c55429972597f14f3` | David Huntsinger has worked with this gospel singer born in the month of... | Larnelle Harris（…RP8GFD）                        |
| `hotpot-5a8e1027554299653c1aa15f` | Which year and which conference was the 14th season for this conference ... | 2009 Big 12 Conference football season（…WVC2Y2） |
| `hotpot-5a713ea95542994082a3e6e4` | Alvaro Mexia had a diplomatic mission with which tribe of indigenous peo... | Indigenous peoples of Florida（…CYX8GY）          |
| `hotpot-5ae33c4d5542992f92d82262` | Robert Suettinger was the national intelligence officer under which form... | Bill Clinton（…M1P9T2）                           |
| `hotpot-5a8ee6915542990e94052bad` | What season was the character introduced that becomes the main antagonis... | The Legend of Korra（…VEF7SR）                    |
| `hotpot-5a7c960655429935c91b5244` | The 1974 Texas Tech Raiders football team represented what public resear... | Texas Tech University（…SSS4CV）                  |
| `hotpot-5a79311755429970f5fffe67` | A Japanese manga series based on a 16 year old high school student Ichit... | Masakazu Katsura（…D8AT71）                       |
| `hotpot-5ae748d1554299572ea547b0` | Marcus Wayne Garland spent nine seasons with an American professional ba... | Wayne Garland（…YJMHM9）                          |
| `hotpot-5ae74fc45542997b22f6a6b4` | What is the full name of the viral respiratory disease in which Yi Guan'... | Timeline of the SARS outbreak（…GT5JYG）          |
| `hotpot-5a7625c7554299109176e668` | What podcast was the cheif executive officer of Nerdist Industries a gue... | Comedy Film Nerds（…G5XYCM）                      |
| `hotpot-5ac3165c5542995ef918c10a` | Which American film director hosted the 18th Independent Spirit Awards i... | John Waters（…1DJFDS）                            |
| `hotpot-5ab5ed505542997d4ad1f255` | Who is Bruce Spizer an expert on, known as the most influential act of t... | The Beatles（…512WCM）                            |
| `hotpot-5a88658955429938390d3f47` | Rostker v. Goldberg held that the practice of what way of filling armed ... | Conscription in the United States（…AYWZ8J）      |
| `hotpot-5ae819ac55429952e35eaa16` | What station broadcast the episode "Marry Me a Little, Marry Me a Little... | Will &amp; Grace（…38TFBA）                       |
| `hotpot-5a74106b55429979e288289e` | Where is the company that Sachin Warrier worked for as a software engine... | Tata Consultancy Services（…TFSHP1）              |
| `hotpot-5a8bb29b554299240d9c2089` | Which American film actor and dancer starred in the 1945 film Johnny Ang... | George Raft（…ZFAR04）                            |
| `hotpot-5a75f0ea5542994ccc91866c` | What major truck road is located in Backford Cross?                         | A41 road（…A1TX4Z）                               |
| `hotpot-5a80721b554299485f5985ef` | The Livesey Hal War Memorial commemorates the fallen of which war, that ... | World War II casualties（…YY4H5V）                |

### MuSiQue · k=8

#### MuSiQue · SAG-1 · k=8（20 题）

| 题 id                                        | 问题摘要                                                                    | 漏召回 gold 段                                                                                                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `musique-4hop2__161602_426860_88460_21074`   | Who runs the school system in the country that is the natural boundary b... | 2020 AFC U-23 Championship qualification（…240EMK）                                                                                                             |
| `musique-4hop1__711773_508773_85832_745702`  | Who's the son of the Italian navigator who explored the eastern coast of... | Paula Santiago（…Q1YBBG）                                                                                                                                       |
| `musique-3hop1__545624_2053_5289`            | What UK label was bought by the company which, along with ABC and the ne... | Here and Now (1992 TV series)（…J16A2M）                                                                                                                        |
| `musique-4hop3__531933_836463_161616_77103`  | When did the city where Souvenir's performer was born become the capitol... | Souvenir (Eric Johnson album)（…P7ERJT）；Live from Austin, TX (Eric Johnson album)（…P7ERJX）                                                                  |
| `musique-3hop1__287291_375759_84283`         | Who owns the record label that The Tri-Tone Fascination's performer belo... | Warner Records（…FD1EZX）；Powers of Ten (album)（…FD1EZY）                                                                                                     |
| `musique-4hop1__37608_32392_823060_610794`   | Which county has the location that shares a border with the city that be... | Separation of church and state in the United States（…Y2DQGM）；Forest Acres, South Carolina（…Y2DQH0）；Charleston, South Carolina（…Y2DQH1）；WWNQ（…Y2DQH6） |
| `musique-3hop1__857_846_7888`                | What are three natural attractions in the city where the Yongle emperor ... | Nanjing（…MYQV14）                                                                                                                                              |
| `musique-4hop3__316459_41402_599212_13584`   | A country gained control of Florida after the war in which Charles Edwar... | FC Barcelona（…NV4CW8）                                                                                                                                         |
| `musique-3hop2__304722_297619_63959`         | When was the last time Cian Hughton's team beat the 1894–95 FA Cup winne... | Second City derby（…J1R6NX）                                                                                                                                    |
| `musique-4hop1__668178_378185_282674_759393` | What is the capital of the county that shares a border with the county w... | John C. Petersen（…ZV6BZC）                                                                                                                                     |
| `musique-3hop1__398232_326948_59893`         | When were the monuments built in the Mother-in-Law performer's birthplac... | Robert E. Lee Monument (New Orleans, Louisiana)（…4ZWW30）                                                                                                      |
| `musique-2hop__32887_578772`                 | What is the dynasty the oldest wooden buildings in China be dated to an ... | Táng (surname)（…RZ37H2）                                                                                                                                       |
| `musique-2hop__88149_807969`                 | The all time top goal scorer in premier league in one season is a member... | Ahmed Salah Hosny（…R7AD37）                                                                                                                                    |
| `musique-2hop__91667_67223`                  | Who married the person telling the story in how i met your mother?          | The Mother (How I Met Your Mother)（…PPFMP3）；How I Met Your Mother（…5XQ2XS）                                                                                 |
| `musique-2hop__635185_141338`                | What company is the employer of Marie Rutkoski part of?                     | Brooklyn College（…JRVSED）                                                                                                                                     |
| `musique-3hop1__694534_160088_85460`         | What is the average salary of a working person of the same nationality a... | Household income in the United States（…C0VA47）                                                                                                                |
| `musique-3hop2__304722_590317_63959`         | When was the last time the team that Terry Twell was a member of beat th... | 1894–95 FA Cup（…EZW1VY）                                                                                                                                       |
| `musique-2hop__557284_160249`                | Which years did the war with Antigone's spouse occur?                       | Hieronymus of Cardia（…F5ZDJK）                                                                                                                                 |
| `musique-4hop2__161602_474028_88460_20999`   | How were the Portuguese expelled from the natural boundary between the c... | 2020 AFC U-23 Championship qualification（…73Y7BJ）；A Don（…73Y7BS）；Myanmar（…73Y7BW）；Geography of Myanmar（…73Y7BZ）                                      |
| `musique-3hop1__702699_792411_51423`         | What is the name of the castle in the birth city of the performer on the... | Gavin Bradley（…D4JJ4M）；Casa Loma（…D4JJ4Y）                                                                                                                  |

#### MuSiQue · shallow-2 · k=8（34 题）

| 题 id                                        | 问题摘要                                                                    | 漏召回 gold 段                                                                                                                      |
| -------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `musique-2hop__326140_9237`                  | When did the first mosque open where Federated States of Micronesia Mari... | Marshall Islands（…4HYWY4）                                                                                                         |
| `musique-4hop2__161602_426860_88460_21074`   | Who runs the school system in the country that is the natural boundary b... | 2020 AFC U-23 Championship qualification（…240EMK）                                                                                 |
| `musique-2hop__75207_46837`                  | When does the winter season begin in the place where fuser and alberto m... | Climate of Chile（…PEHYBA）                                                                                                         |
| `musique-3hop1__401538_132457_47686`         | Where do greyhound buses leave from in the city where the performer of W... | Danko Jones（…3WPKRA）                                                                                                              |
| `musique-4hop1__13170_32392_823060_610794`   | In which county is the city sharing a border with the capitol of the fir... | WWNQ（…YKH0VW）                                                                                                                     |
| `musique-4hop1__711773_508773_85832_745702`  | Who's the son of the Italian navigator who explored the eastern coast of... | Paula Santiago（…Q1YBBG）                                                                                                           |
| `musique-4hop1__94201_642284_131926_13165`   | What treaty ceded territory to the US extending west to the body of wate... | Riverside Plaza（…PBHQAQ）；Minneapolis（…PBHQB1）                                                                                  |
| `musique-3hop1__254856_400692_51423`         | What is the name of the castle found in the birthplace of the performer ... | Casa Loma（…Q86GV9）；Sekou Lumumba（…Q86GVK）                                                                                      |
| `musique-4hop3__310746_88460_30152_20999`    | There exists a country A that forms a boundary between Thailand and the ... | Myanmar（…NH45ZB）                                                                                                                  |
| `musique-3hop1__545624_2053_5289`            | What UK label was bought by the company which, along with ABC and the ne... | Here and Now (1992 TV series)（…J16A2M）                                                                                            |
| `musique-3hop1__24980_42197_18397`           | Where did the leader, who claimed that the republic that was coming to a... | Dissolution of the Soviet Union（…CWHMEF）                                                                                          |
| `musique-2hop__171254_383727`                | Who fathered the father of Alice Clere?                                     | William Boleyn（…ZJYG1Y）                                                                                                           |
| `musique-4hop3__531933_836463_161616_77103`  | When did the city where Souvenir's performer was born become the capitol... | Souvenir (Eric Johnson album)（…P7ERJT）；History of Austin, Texas（…P7ERJV）；Live from Austin, TX (Eric Johnson album)（…P7ERJX） |
| `musique-2hop__458131_174974`                | Who is the spouse of the Rabbit Hole's producer?                            | Planet Cake（…5Q8TKJ）                                                                                                              |
| `musique-3hop1__287291_375759_84283`         | Who owns the record label that The Tri-Tone Fascination's performer belo... | Warner Records（…FD1EZX）；Powers of Ten (album)（…FD1EZY）                                                                         |
| `musique-4hop1__37608_32392_823060_610794`   | Which county has the location that shares a border with the city that be... | WWNQ（…Y2DQH6）                                                                                                                     |
| `musique-3hop1__857_846_7888`                | What are three natural attractions in the city where the Yongle emperor ... | Nanjing（…MYQV14）；Sino-Tibetan relations during the Ming dynasty（…MYQV1C）                                                       |
| `musique-2hop__822965_165304`                | Who is the child of the actor who is a cast member of Love in Pawn?         | B-And-B（…25R0J4）                                                                                                                  |
| `musique-4hop3__316459_41402_599212_13584`   | A country gained control of Florida after the war in which Charles Edwar... | Charles Edmund Nugent（…NV4CWG）                                                                                                    |
| `musique-3hop2__304722_297619_63959`         | When was the last time Cian Hughton's team beat the 1894–95 FA Cup winne... | Second City derby（…J1R6NX）                                                                                                        |
| `musique-4hop1__668178_378185_282674_759393` | What is the capital of the county that shares a border with the county w... | John C. Petersen（…ZV6BZC）；Jerome Quinn（…ZV6BZP）                                                                                |
| `musique-3hop1__398232_326948_59893`         | When were the monuments built in the Mother-in-Law performer's birthplac... | Robert E. Lee Monument (New Orleans, Louisiana)（…4ZWW30）                                                                          |
| `musique-2hop__32887_578772`                 | What is the dynasty the oldest wooden buildings in China be dated to an ... | Táng (surname)（…RZ37H2）                                                                                                           |
| `musique-2hop__88149_807969`                 | The all time top goal scorer in premier league in one season is a member... | Ahmed Salah Hosny（…R7AD37）                                                                                                        |
| `musique-2hop__91667_67223`                  | Who married the person telling the story in how i met your mother?          | How I Met Your Mother（…5XQ2XS）                                                                                                    |
| `musique-2hop__66167_90991`                  | Who was picked over the player who has scored the most points in an NBA ... | List of National Basketball Association annual scoring leaders（…ACYB7B）                                                           |
| `musique-3hop1__694534_160088_85460`         | What is the average salary of a working person of the same nationality a... | Household income in the United States（…C0VA47）                                                                                    |
| `musique-2hop__567471_123283`                | Where did the producer of On Dangerous Ground study or work?                | On Dangerous Ground（…3KHDPW）；John Houseman（…3KHDPY）                                                                            |
| `musique-3hop2__304722_582839_63959`         | When was the last time the team employing Ronnie Morris beat the 1894-95... | Second City derby（…Y73Y95）                                                                                                        |
| `musique-2hop__347686_127399`                | In what year was the group who performed Attics To Eden formed?             | Madina Lake（…6QK3SW）                                                                                                              |
| `musique-2hop__46550_85990`                  | Who were the leaders of the opposition of the party that controlled the ... | Republican Party (United States)（…1Z3Y64）                                                                                         |
| `musique-3hop2__304722_590317_63959`         | When was the last time the team that Terry Twell was a member of beat th... | Second City derby（…EZW1VS）；1894–95 FA Cup（…EZW1VY）                                                                             |
| `musique-4hop2__161602_474028_88460_20999`   | How were the Portuguese expelled from the natural boundary between the c... | 2020 AFC U-23 Championship qualification（…73Y7BJ）；Geography of Myanmar（…73Y7BZ）                                                |
| `musique-3hop1__702699_792411_51423`         | What is the name of the castle in the birth city of the performer on the... | Gavin Bradley（…D4JJ4M）；Casa Loma（…D4JJ4Y）                                                                                      |

#### MuSiQue · Bitter-3 · k=8（76 题）

| 题 id                                       | 问题摘要                                                                    | 漏召回 gold 段                                                                                                  |
| ------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `musique-2hop__326140_9237`                 | When did the first mosque open where Federated States of Micronesia Mari... | Marshall Islands（…4HYWY4）                                                                                     |
| `musique-2hop__477492_240386`               | What is the record label of the Metalworks Studio founder?                  | TML Entertainment（…VZ3KM9）                                                                                    |
| `musique-2hop__75207_46837`                 | When does the winter season begin in the place where fuser and alberto m... | Climate of Chile（…PEHYBA）                                                                                     |
| `musique-2hop__14092_8311`                  | When was John's eldest son crowned?                                         | John, King of England（…KF354S）；Westminster Abbey（…KF3558）                                                  |
| `musique-2hop__564984_139312`               | The author of the novel "2030" was nominated for what award for his role... | Albert Brooks（…RX9GDQ）                                                                                        |
| `musique-3hop2__125104_127483_10557`        | What was the language Auctor comes from during the era of Rotrude's fath... | Middle Ages（…GJ6JXQ）                                                                                          |
| `musique-3hop1__129499_33897_81096`         | Who won the 1993 Indy Car race in the city with the largest population i... | Desert Diamond West Valley Phoenix Grand Prix（…MM13Q5）                                                        |
| `musique-3hop1__458916_651917_47686`        | Where do greyhound buses leave from in the birthplace of Spirit If...'s ... | Toronto Coach Terminal（…SVYWQ6）；Kevin Drew（…SVYWQS）                                                        |
| `musique-2hop__753260_71701`                | When did the Japanese get to Liang Jiahong's birthplace and the rest of ... | Twenty-First Army (Japan)（…R767SV）                                                                            |
| `musique-3hop1__401538_132457_47686`        | Where do greyhound buses leave from in the city where the performer of W... | Toronto Coach Terminal（…3WPKQV）；Danko Jones（…3WPKRA）                                                       |
| `musique-4hop1__131632_32392_823060_610794` | What county contains the city with a radio station that broadcasts to th... | Forest Acres, South Carolina（…TSZFZR）；WWNQ（…TSZFZT）；Charleston, South Carolina（…TSZG02）                 |
| `musique-3hop1__232315_831637_91775`        | What does seal stand for in the branch of the U.S. military that operate... | List of destroyer classes of the United States Navy（…96C6W0）；USS Tarawa (CV-40)（…96C6WA）                   |
| `musique-3hop1__617062_127905_92225`        | When is the opening day of the season of the league that Jim Wilson's te... | Cleveland Indians（…4E0EW0）；2018 Major League Baseball season（…4E0EW3）                                      |
| `musique-2hop__128945_47686`                | From where do buses leave the city CKIS-FM serves?                          | Toronto Coach Terminal（…2CDFNF）                                                                               |
| `musique-2hop__16446_58556`                 | What is the name of the food safety system of the federal agency that re... | Pharmaceutical industry（…4GZGHB）                                                                              |
| `musique-3hop2__304722_740784_63959`        | When was the last time Krystian Pearce's sports team beat the winner of ... | Second City derby（…N96AG1）                                                                                    |
| `musique-4hop1__711773_508773_85832_745702` | Who's the son of the Italian navigator who explored the eastern coast of... | Paula Santiago（…Q1YBBG）；John Cabot（…Q1YBBQ）                                                                |
| `musique-4hop1__94201_642284_131926_13165`  | What treaty ceded territory to the US extending west to the body of wate... | Riverside Plaza（…PBHQAQ）；Minneapolis（…PBHQB1）；Military history of the United States（…PBHQB7）            |
| `musique-3hop1__254856_400692_51423`        | What is the name of the castle found in the birthplace of the performer ... | Casa Loma（…Q86GV9）；Sekou Lumumba（…Q86GVK）                                                                  |
| `musique-4hop3__129682_29339_508306_70744`  | Who won more national championships between the university that contains... | 2004 United States presidential election（…ZEY8WP）；WSFN（…ZEY8WV）；Clemson–South Carolina rivalry（…ZEY8WZ） |
| `musique-4hop3__310746_88460_30152_20999`   | There exists a country A that forms a boundary between Thailand and the ... | Myanmar（…NH45ZB）；Geography of Myanmar（…NH45ZK）                                                             |
| `musique-2hop__95687_2684`                  | What was the name of the law passed by who was featured in the film the ... | Kanye West（…TCZ2SS）                                                                                           |
| `musique-3hop1__545624_2053_5289`           | What UK label was bought by the company which, along with ABC and the ne... | Sony Music（…J16A2K）；Here and Now (1992 TV series)（…J16A2M）                                                 |
| `musique-3hop1__24980_42197_18397`          | Where did the leader, who claimed that the republic that was coming to a... | Dissolution of the Soviet Union（…CWHMEF）                                                                      |
| `musique-2hop__171254_383727`               | Who fathered the father of Alice Clere?                                     | William Boleyn（…ZJYG1Y）                                                                                       |
| `musique-2hop__442175_56873`                | When did the team that Jamie Ward is a member of win the FA Cup?            | Nottingham Forest F.C.（…PD8RW5）                                                                               |
| `musique-4hop3__275416_24325_156850_10557`  | Despite being located in East Belgium, the Carnival of the birth place o... | Middle Ages（…4XYZTQ）                                                                                          |
| `musique-3hop1__131829_39743_24526`         | What is the average winter daytime temperature in the region containing ... | Richmond, Virginia（…84N6N3）                                                                                   |
| `musique-4hop3__531933_836463_161616_77103` | When did the city where Souvenir's performer was born become the capitol... | History of Austin, Texas（…P7ERJV）；Live from Austin, TX (Eric Johnson album)（…P7ERJX）                       |
| `musique-2hop__458131_174974`               | Who is the spouse of the Rabbit Hole's producer?                            | Planet Cake（…5Q8TKJ）                                                                                          |
| `musique-3hop1__287291_375759_84283`        | Who owns the record label that The Tri-Tone Fascination's performer belo... | Warner Records（…FD1EZX）                                                                                       |
| `musique-4hop2__567956_14670_8987_8529`     | Normalization occurred in Country A that invaded Country B because the m... | Josip Broz Tito（…7XJ1BD）；Prague underground (culture)（…7XJ1BF）；United States Army（…7XJ1BQ）              |
| `musique-2hop__678516_179720`               | Who was married to the creator of Ruby Loftus Screwing a Breech Ring?       | Staithes group（…XPHCFB）                                                                                       |
| `musique-3hop1__135659_87694_124169`        | When was the end of the Governor of the city containing the head of Cath... | Governor of Vatican City（…A8N7ET）；St. Peter's Basilica（…A8N7EV）                                            |
| `musique-3hop2__79978_90098_10557`          | What was the language from which the last name Sylvester originates duri... | Middle Ages（…KGTXHJ）                                                                                          |
| `musique-3hop1__222497_309482_27537`        | Why did Roncalli leave the place where the composer of Al gran sole cari... | Pope John XXIII（…50K5ZW）；Alessandro Zezzos（…50K601）                                                        |
| `musique-3hop1__857_846_7888`               | What are three natural attractions in the city where the Yongle emperor ... | Nanjing（…MYQV14）                                                                                              |
| `musique-3hop2__565959_467331_162182`       | In what region of the country where Mount Can is located is the city whe... | Mount Cẩn（…2NS391）；South Central Coast（…2NS39B）                                                            |
| `musique-2hop__822965_165304`               | Who is the child of the actor who is a cast member of Love in Pawn?         | B-And-B（…25R0J4）                                                                                              |
| `musique-2hop__827755_156034`               | What is the river that the Kettle Generating Station is located on a tri... | Nelson River（…MCFRFB）                                                                                         |
| `musique-2hop__589264_150107`               | Who published the Communications of the group that Zhengyou Zhang is a m... | Communications of the ACM（…69DXPN）                                                                            |
| `musique-3hop2__304722_297619_63959`        | When was the last time Cian Hughton's team beat the 1894–95 FA Cup winne... | Second City derby（…J1R6NX）；Cian Hughton（…J1R6NY）                                                           |
| `musique-3hop1__398232_326948_59893`        | When were the monuments built in the Mother-in-Law performer's birthplac... | Robert E. Lee Monument (New Orleans, Louisiana)（…4ZWW30）                                                      |
| `musique-2hop__32887_578772`                | What is the dynasty the oldest wooden buildings in China be dated to an ... | Táng (surname)（…RZ37H2）                                                                                       |
| `musique-2hop__88149_807969`                | The all time top goal scorer in premier league in one season is a member... | Ahmed Salah Hosny（…R7AD37）                                                                                    |
| `musique-2hop__91667_67223`                 | Who married the person telling the story in how i met your mother?          | How I Met Your Mother（…5XQ2XS）                                                                                |
| `musique-2hop__152052_141308`               | What company is the label responsible for Don't Let Me Wait Too Long a p... | Apple Records（…FDVPKW）                                                                                        |
| `musique-2hop__66167_90991`                 | Who was picked over the player who has scored the most points in an NBA ... | List of National Basketball Association annual scoring leaders（…ACYB7B）                                       |
| `musique-4hop3__719125_132409_371500_35031` | Where does the city where Veoh's headquarters is located rank in the top... | Papa Roach（…87RM1E）；San Diego（…87RM1P）                                                                     |
| `musique-2hop__88372_83837`                 | Who sings home alone tonight with the singer of you can crash my party a... | Crash My Party（…9CQMPH）                                                                                       |
| `musique-2hop__29367_29376`                 | What event caused the Liberal Party of Australia's longest-serving leade... | Liberal Party of Australia（…NPQ7E7）                                                                           |
| `musique-2hop__635185_141338`               | What company is the employer of Marie Rutkoski part of?                     | Brooklyn College（…JRVSED）                                                                                     |
| `musique-3hop1__120881_2053_5289`           | What label was bought in the UK by the other major New York broadcast th... | New York City（…FWDFD7）                                                                                        |
| `musique-2hop__608902_653666`               | Who is the mother of Katharine Smith Salisbury's brother?                   | History of Joseph Smith by His Mother（…BP18FR）                                                                |
| `musique-3hop2__87184_92991_76291`          | When did the party that controls the House of Representatives take contr... | Standing Rules of the United States Senate（…ZEYX6M）；2014 United States Senate elections（…ZEYX6V）           |
| `musique-3hop1__694534_160088_85460`        | What is the average salary of a working person of the same nationality a... | Household income in the United States（…C0VA47）                                                                |
| `musique-2hop__567471_123283`               | Where did the producer of On Dangerous Ground study or work?                | John Houseman（…3KHDPY）                                                                                        |
| `musique-3hop2__304722_582839_63959`        | When was the last time the team employing Ronnie Morris beat the 1894-95... | Second City derby（…Y73Y95）                                                                                    |
| `musique-2hop__71715_50429`                 | What is the population of the state where Dukes of Hazzard took place?      | Georgia (U.S. state)（…CQ2QNA）                                                                                 |
| `musique-2hop__347686_127399`               | In what year was the group who performed Attics To Eden formed?             | Madina Lake（…6QK3SW）                                                                                          |
| `musique-2hop__46550_85990`                 | Who were the leaders of the opposition of the party that controlled the ... | Republican Party (United States)（…1Z3Y64）                                                                     |
| `musique-3hop1__454441_55349_651302`        | What is the birthplace of the man who does the voice of Stan on the seri... | Dian Bachar（…0HZB1X）                                                                                          |
| `musique-2hop__13592_49388`                 | How many games in a season of the league in which Barcelona won titles i... | La Liga（…Z5Z6B5）                                                                                              |
| `musique-3hop1__103662_443779_52195`        | Who is the president of the newly declared independent country that is p... | East Timor（…0DSX4W）                                                                                           |
| `musique-3hop2__304722_590317_63959`        | When was the last time the team that Terry Twell was a member of beat th... | Second City derby（…EZW1VS）；1894–95 FA Cup（…EZW1VY）                                                         |
| `musique-2hop__62020_158262`                | When did the president of the Confederacy end his fight in the Mexican-A... | Jefferson Davis（…5AE3AD）；President of the Confederate States of America（…5AE3AE）                           |
| `musique-2hop__461639_83837`                | Who sing "Home Alone Tonight" with the performer of "country Man"?          | Country Man（…NCR429）                                                                                          |
| `musique-2hop__80637_19033`                 | Where did the wrestler who created the Money in the Bank Ladder Match wi... | Professional wrestling（…HS8FVP）                                                                               |
| `musique-2hop__557284_160249`               | Which years did the war with Antigone's spouse occur?                       | Hieronymus of Cardia（…F5ZDJK）                                                                                 |
| `musique-4hop2__71753_729371_70784_61381`   | When was the region immediately north of the region home to Israel and t... | Saudi Arabia（…31A4T3）；Geography of Saudi Arabia（…18DXG7）                                                   |
| `musique-4hop2__161602_474028_88460_20999`  | How were the Portuguese expelled from the natural boundary between the c... | 2020 AFC U-23 Championship qualification（…73Y7BJ）；A Don（…73Y7BS）；Geography of Myanmar（…73Y7BZ）          |
| `musique-2hop__57543_158262`                | When did the famous leader of the Confederate Military end his fight in ... | Military leadership in the American Civil War（…E8XC4S）；Jefferson Davis（…E8XC55）                            |
| `musique-3hop1__702699_792411_51423`        | What is the name of the castle in the birth city of the performer on the... | Gavin Bradley（…D4JJ4M）；Casa Loma（…D4JJ4Y）                                                                  |
| `musique-2hop__82378_158266`                | The top ballet company in the top bauxite producing country is what?        | Australia（…ERFTEC）；List of countries by bauxite production（…ERFTEK）                                        |
| `musique-2hop__178922_5385`                 | How many people work in the publisher of World Literature Today?            | Oklahoma City（…7S760M）                                                                                        |
| `musique-2hop__698577_851686`               | What is a notable work written by the author of The Timothy files?          | The Anderson Tapes (novel)（…YHD6J8）                                                                           |

### MuSiQue · k=10

#### MuSiQue · SAG-1 · k=10（20 题）

| 题 id                                        | 问题摘要                                                                    | 漏召回 gold 段                                                                                                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `musique-4hop2__161602_426860_88460_21074`   | Who runs the school system in the country that is the natural boundary b... | 2020 AFC U-23 Championship qualification（…240EMK）                                                                                                             |
| `musique-4hop1__711773_508773_85832_745702`  | Who's the son of the Italian navigator who explored the eastern coast of... | Paula Santiago（…Q1YBBG）                                                                                                                                       |
| `musique-3hop1__545624_2053_5289`            | What UK label was bought by the company which, along with ABC and the ne... | Here and Now (1992 TV series)（…J16A2M）                                                                                                                        |
| `musique-4hop3__531933_836463_161616_77103`  | When did the city where Souvenir's performer was born become the capitol... | Souvenir (Eric Johnson album)（…P7ERJT）；Live from Austin, TX (Eric Johnson album)（…P7ERJX）                                                                  |
| `musique-3hop1__287291_375759_84283`         | Who owns the record label that The Tri-Tone Fascination's performer belo... | Warner Records（…FD1EZX）；Powers of Ten (album)（…FD1EZY）                                                                                                     |
| `musique-4hop1__37608_32392_823060_610794`   | Which county has the location that shares a border with the city that be... | Separation of church and state in the United States（…Y2DQGM）；Forest Acres, South Carolina（…Y2DQH0）；Charleston, South Carolina（…Y2DQH1）；WWNQ（…Y2DQH6） |
| `musique-3hop1__857_846_7888`                | What are three natural attractions in the city where the Yongle emperor ... | Nanjing（…MYQV14）                                                                                                                                              |
| `musique-4hop3__316459_41402_599212_13584`   | A country gained control of Florida after the war in which Charles Edwar... | FC Barcelona（…NV4CW8）                                                                                                                                         |
| `musique-3hop2__304722_297619_63959`         | When was the last time Cian Hughton's team beat the 1894–95 FA Cup winne... | Second City derby（…J1R6NX）                                                                                                                                    |
| `musique-4hop1__668178_378185_282674_759393` | What is the capital of the county that shares a border with the county w... | John C. Petersen（…ZV6BZC）                                                                                                                                     |
| `musique-3hop1__398232_326948_59893`         | When were the monuments built in the Mother-in-Law performer's birthplac... | Robert E. Lee Monument (New Orleans, Louisiana)（…4ZWW30）                                                                                                      |
| `musique-2hop__32887_578772`                 | What is the dynasty the oldest wooden buildings in China be dated to an ... | Táng (surname)（…RZ37H2）                                                                                                                                       |
| `musique-2hop__88149_807969`                 | The all time top goal scorer in premier league in one season is a member... | Ahmed Salah Hosny（…R7AD37）                                                                                                                                    |
| `musique-2hop__91667_67223`                  | Who married the person telling the story in how i met your mother?          | The Mother (How I Met Your Mother)（…PPFMP3）；How I Met Your Mother（…5XQ2XS）                                                                                 |
| `musique-2hop__635185_141338`                | What company is the employer of Marie Rutkoski part of?                     | Brooklyn College（…JRVSED）                                                                                                                                     |
| `musique-3hop1__694534_160088_85460`         | What is the average salary of a working person of the same nationality a... | Household income in the United States（…C0VA47）                                                                                                                |
| `musique-3hop2__304722_590317_63959`         | When was the last time the team that Terry Twell was a member of beat th... | 1894–95 FA Cup（…EZW1VY）                                                                                                                                       |
| `musique-2hop__557284_160249`                | Which years did the war with Antigone's spouse occur?                       | Hieronymus of Cardia（…F5ZDJK）                                                                                                                                 |
| `musique-4hop2__161602_474028_88460_20999`   | How were the Portuguese expelled from the natural boundary between the c... | 2020 AFC U-23 Championship qualification（…73Y7BJ）；A Don（…73Y7BS）；Myanmar（…73Y7BW）；Geography of Myanmar（…73Y7BZ）                                      |
| `musique-3hop1__702699_792411_51423`         | What is the name of the castle in the birth city of the performer on the... | Gavin Bradley（…D4JJ4M）；Casa Loma（…D4JJ4Y）                                                                                                                  |

#### MuSiQue · shallow-2 · k=10（13 题）

| 题 id                                       | 问题摘要                                                                    | 漏召回 gold 段                                            |
| ------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------- |
| `musique-4hop1__711773_508773_85832_745702` | Who's the son of the Italian navigator who explored the eastern coast of... | Paula Santiago（…Q1YBBG）                                 |
| `musique-3hop1__254856_400692_51423`        | What is the name of the castle found in the birthplace of the performer ... | Casa Loma（…Q86GV9）                                      |
| `musique-3hop1__545624_2053_5289`           | What UK label was bought by the company which, along with ABC and the ne... | Here and Now (1992 TV series)（…J16A2M）                  |
| `musique-4hop3__531933_836463_161616_77103` | When did the city where Souvenir's performer was born become the capitol... | Live from Austin, TX (Eric Johnson album)（…P7ERJX）      |
| `musique-3hop1__857_846_7888`               | What are three natural attractions in the city where the Yongle emperor ... | Sino-Tibetan relations during the Ming dynasty（…MYQV1C） |
| `musique-2hop__32887_578772`                | What is the dynasty the oldest wooden buildings in China be dated to an ... | Táng (surname)（…RZ37H2）                                 |
| `musique-2hop__88149_807969`                | The all time top goal scorer in premier league in one season is a member... | Ahmed Salah Hosny（…R7AD37）                              |
| `musique-2hop__91667_67223`                 | Who married the person telling the story in how i met your mother?          | How I Met Your Mother（…5XQ2XS）                          |
| `musique-2hop__567471_123283`               | Where did the producer of On Dangerous Ground study or work?                | On Dangerous Ground（…3KHDPW）；John Houseman（…3KHDPY）  |
| `musique-2hop__46550_85990`                 | Who were the leaders of the opposition of the party that controlled the ... | Republican Party (United States)（…1Z3Y64）               |
| `musique-3hop2__304722_590317_63959`        | When was the last time the team that Terry Twell was a member of beat th... | Second City derby（…EZW1VS）；1894–95 FA Cup（…EZW1VY）   |
| `musique-4hop2__161602_474028_88460_20999`  | How were the Portuguese expelled from the natural boundary between the c... | 2020 AFC U-23 Championship qualification（…73Y7BJ）       |
| `musique-3hop1__702699_792411_51423`        | What is the name of the castle in the birth city of the performer on the... | Casa Loma（…D4JJ4Y）                                      |

#### MuSiQue · Bitter-3 · k=10（48 题）

| 题 id                                       | 问题摘要                                                                    | 漏召回 gold 段                                                                                         |
| ------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `musique-2hop__326140_9237`                 | When did the first mosque open where Federated States of Micronesia Mari... | Marshall Islands（…4HYWY4）                                                                            |
| `musique-2hop__75207_46837`                 | When does the winter season begin in the place where fuser and alberto m... | Climate of Chile（…PEHYBA）                                                                            |
| `musique-2hop__564984_139312`               | The author of the novel "2030" was nominated for what award for his role... | Albert Brooks（…RX9GDQ）                                                                               |
| `musique-3hop2__125104_127483_10557`        | What was the language Auctor comes from during the era of Rotrude's fath... | Middle Ages（…GJ6JXQ）                                                                                 |
| `musique-3hop1__129499_33897_81096`         | Who won the 1993 Indy Car race in the city with the largest population i... | Desert Diamond West Valley Phoenix Grand Prix（…MM13Q5）                                               |
| `musique-3hop1__458916_651917_47686`        | Where do greyhound buses leave from in the birthplace of Spirit If...'s ... | Kevin Drew（…SVYWQS）                                                                                  |
| `musique-2hop__753260_71701`                | When did the Japanese get to Liang Jiahong's birthplace and the rest of ... | Twenty-First Army (Japan)（…R767SV）                                                                   |
| `musique-4hop1__131632_32392_823060_610794` | What county contains the city with a radio station that broadcasts to th... | Forest Acres, South Carolina（…TSZFZR）；Charleston, South Carolina（…TSZG02）                         |
| `musique-3hop1__232315_831637_91775`        | What does seal stand for in the branch of the U.S. military that operate... | List of destroyer classes of the United States Navy（…96C6W0）                                         |
| `musique-3hop1__617062_127905_92225`        | When is the opening day of the season of the league that Jim Wilson's te... | Cleveland Indians（…4E0EW0）                                                                           |
| `musique-2hop__16446_58556`                 | What is the name of the food safety system of the federal agency that re... | Pharmaceutical industry（…4GZGHB）                                                                     |
| `musique-3hop2__304722_740784_63959`        | When was the last time Krystian Pearce's sports team beat the winner of ... | Second City derby（…N96AG1）                                                                           |
| `musique-4hop1__711773_508773_85832_745702` | Who's the son of the Italian navigator who explored the eastern coast of... | Paula Santiago（…Q1YBBG）；John Cabot（…Q1YBBQ）                                                       |
| `musique-4hop1__94201_642284_131926_13165`  | What treaty ceded territory to the US extending west to the body of wate... | Military history of the United States（…PBHQB7）                                                       |
| `musique-3hop1__254856_400692_51423`        | What is the name of the castle found in the birthplace of the performer ... | Casa Loma（…Q86GV9）                                                                                   |
| `musique-4hop3__129682_29339_508306_70744`  | Who won more national championships between the university that contains... | Clemson–South Carolina rivalry（…ZEY8WZ）                                                              |
| `musique-4hop3__310746_88460_30152_20999`   | There exists a country A that forms a boundary between Thailand and the ... | Myanmar（…NH45ZB）；Geography of Myanmar（…NH45ZK）                                                    |
| `musique-3hop1__545624_2053_5289`           | What UK label was bought by the company which, along with ABC and the ne... | Sony Music（…J16A2K）；Here and Now (1992 TV series)（…J16A2M）                                        |
| `musique-2hop__442175_56873`                | When did the team that Jamie Ward is a member of win the FA Cup?            | Nottingham Forest F.C.（…PD8RW5）                                                                      |
| `musique-4hop3__275416_24325_156850_10557`  | Despite being located in East Belgium, the Carnival of the birth place o... | Middle Ages（…4XYZTQ）                                                                                 |
| `musique-3hop1__131829_39743_24526`         | What is the average winter daytime temperature in the region containing ... | Richmond, Virginia（…84N6N3）                                                                          |
| `musique-4hop3__531933_836463_161616_77103` | When did the city where Souvenir's performer was born become the capitol... | History of Austin, Texas（…P7ERJV）；Live from Austin, TX (Eric Johnson album)（…P7ERJX）              |
| `musique-4hop2__567956_14670_8987_8529`     | Normalization occurred in Country A that invaded Country B because the m... | Josip Broz Tito（…7XJ1BD）；Prague underground (culture)（…7XJ1BF）；United States Army（…7XJ1BQ）     |
| `musique-3hop1__222497_309482_27537`        | Why did Roncalli leave the place where the composer of Al gran sole cari... | Alessandro Zezzos（…50K601）                                                                           |
| `musique-3hop1__857_846_7888`               | What are three natural attractions in the city where the Yongle emperor ... | Nanjing（…MYQV14）                                                                                     |
| `musique-3hop2__565959_467331_162182`       | In what region of the country where Mount Can is located is the city whe... | South Central Coast（…2NS39B）                                                                         |
| `musique-2hop__827755_156034`               | What is the river that the Kettle Generating Station is located on a tri... | Nelson River（…MCFRFB）                                                                                |
| `musique-3hop2__304722_297619_63959`        | When was the last time Cian Hughton's team beat the 1894–95 FA Cup winne... | Second City derby（…J1R6NX）                                                                           |
| `musique-2hop__32887_578772`                | What is the dynasty the oldest wooden buildings in China be dated to an ... | Táng (surname)（…RZ37H2）                                                                              |
| `musique-2hop__88149_807969`                | The all time top goal scorer in premier league in one season is a member... | Ahmed Salah Hosny（…R7AD37）                                                                           |
| `musique-2hop__91667_67223`                 | Who married the person telling the story in how i met your mother?          | How I Met Your Mother（…5XQ2XS）                                                                       |
| `musique-2hop__152052_141308`               | What company is the label responsible for Don't Let Me Wait Too Long a p... | Apple Records（…FDVPKW）                                                                               |
| `musique-4hop3__719125_132409_371500_35031` | Where does the city where Veoh's headquarters is located rank in the top... | San Diego（…87RM1P）                                                                                   |
| `musique-2hop__635185_141338`               | What company is the employer of Marie Rutkoski part of?                     | Brooklyn College（…JRVSED）                                                                            |
| `musique-3hop1__120881_2053_5289`           | What label was bought in the UK by the other major New York broadcast th... | New York City（…FWDFD7）                                                                               |
| `musique-3hop2__87184_92991_76291`          | When did the party that controls the House of Representatives take contr... | 2014 United States Senate elections（…ZEYX6V）                                                         |
| `musique-3hop1__694534_160088_85460`        | What is the average salary of a working person of the same nationality a... | Household income in the United States（…C0VA47）                                                       |
| `musique-3hop2__304722_582839_63959`        | When was the last time the team employing Ronnie Morris beat the 1894-95... | Second City derby（…Y73Y95）                                                                           |
| `musique-2hop__71715_50429`                 | What is the population of the state where Dukes of Hazzard took place?      | Georgia (U.S. state)（…CQ2QNA）                                                                        |
| `musique-2hop__46550_85990`                 | Who were the leaders of the opposition of the party that controlled the ... | Republican Party (United States)（…1Z3Y64）                                                            |
| `musique-3hop1__454441_55349_651302`        | What is the birthplace of the man who does the voice of Stan on the seri... | Dian Bachar（…0HZB1X）                                                                                 |
| `musique-3hop2__304722_590317_63959`        | When was the last time the team that Terry Twell was a member of beat th... | 1894–95 FA Cup（…EZW1VY）                                                                              |
| `musique-2hop__557284_160249`               | Which years did the war with Antigone's spouse occur?                       | Hieronymus of Cardia（…F5ZDJK）                                                                        |
| `musique-4hop2__71753_729371_70784_61381`   | When was the region immediately north of the region home to Israel and t... | Saudi Arabia（…31A4T3）；Geography of Saudi Arabia（…18DXG7）                                          |
| `musique-4hop2__161602_474028_88460_20999`  | How were the Portuguese expelled from the natural boundary between the c... | 2020 AFC U-23 Championship qualification（…73Y7BJ）；A Don（…73Y7BS）；Geography of Myanmar（…73Y7BZ） |
| `musique-2hop__57543_158262`                | When did the famous leader of the Confederate Military end his fight in ... | Military leadership in the American Civil War（…E8XC4S）；Jefferson Davis（…E8XC55）                   |
| `musique-3hop1__702699_792411_51423`        | What is the name of the castle in the birth city of the performer on the... | Casa Loma（…D4JJ4Y）                                                                                   |
| `musique-2hop__82378_158266`                | The top ballet company in the top bauxite producing country is what?        | Australia（…ERFTEC）                                                                                   |
