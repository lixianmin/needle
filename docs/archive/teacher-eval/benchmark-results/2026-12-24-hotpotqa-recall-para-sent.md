# HotpotQA supporting-fact Recall@8（段级与句级）（2026-12-24）

本报告按 `12-24T07-09-hotpotqa-recall-para-sent` spec 执行：固定 HotpotQA supporting-fact
Recall@8 口径（门槛 **≥ 0.95**），在既有试点产物上离线复算 20 题三臂的段级与句级两个维度，
**未重跑模型，额外模型花费 $0**。

结论先行：**shallow-2 两维度均 1.000 达标；SAG-1 段级 0.975、句级 0.967 达标；Bitter-3 段级
0.750、句级 0.717 未达标。** 句级漏召回全部发生在对应支持段未进入 top-8 的题上，未发现段落已召回
但句级文本匹配失败的情况。

## 1. 口径

- 样本与臂：HotpotQA 20 题（`seed=1`，`repeat=1`，三臂共 60 轮）；原始产物
  `reports/benchmark/2026-12-23T17-53-14`。旧臂标签 `deep1` / `shallow2` / `raw1`
  按规范映射为 `SAG-1` / `shallow-2` / `Bitter-3`。
- k = 8：每轮只看 `turns.jsonl` 的 `evidenceUnitIds` 前 8 个 unit；按题宏平均（先算每题
  命中率，再对 20 题等权平均）。
- **维度一（段级）**：top-8 返回证据覆盖该题 `goldUnitIds`（支持段落 unit）的比例：
  `|top8 ∩ goldUnitIds| / |goldUnitIds|`；无 `goldUnitIds` 的题记满分 1（本集 20 题均有）。
- **维度二（句级）**：用原始 HotpotQA `supporting_facts` 的每一条 `(title, sent_id)` 定位
  `context` 中的 gold 支持句（共 50 条事实，按事实条数计）。该句命中当且仅当 top-8 返回证据中
  存在对应该标题段落的 unit，且其文本包含该 gold 句；匹配规则为 **归一化后子串匹配**：
  NFKC → 小写 → 非字母数字字符压成单个空格 → trim（即忽略大小写、空白与标点差异，句内词序不变）。
  无句级 gold 的题记满分 1（本集无此类题）。
- 阈值：两个维度分别与 **0.95** 比较。

## 2. 结果表

| 维度               | SAG-1     | shallow-2 | Bitter-3 | 门槛  | 达标臂           |
| ------------------ | --------- | --------- | -------- | ----- | ---------------- |
| 段级 Recall@8      | **0.975** | **1.000** | 0.750    | ≥0.95 | SAG-1、shallow-2 |
| 句级 Recall@8      | **0.967** | **1.000** | 0.717    | ≥0.95 | SAG-1、shallow-2 |
| 是否达标（两维度） | 达标      | 达标      | 未达标   | —     | —                |

（20 题/臂；段级与句级均为题级宏平均，四舍五入到 3 位；SAG-1 句级精确值 `29/30`，Bitter-3 句级 `43/60`。）

与旧试点的段级结果完全一致：SAG-1 0.975 / shallow-2 1.000 / Bitter-3 0.750；句级为本轮新增维度，
旧试点没有该数字。

## 3. 与旧试点对照与复算口径

- 旧试点报告：`docs/benchmark-results/2026-12-23-public-datasets-pilot.md`（HotpotQA 20 题，
  段级 recall@8 为 SAG-1 0.975 / shallow-2 1.000 / Bitter-3 0.750）。本轮离线复算得到相同段级值。
- 本轮复用旧试点 `turns.jsonl`、原始 `rows.json`（含 `supporting_facts.title` / `sent_id` 与
  `context.sentences`）以及导入时的 `teacher_dev.db`（unit → 标题段落文本映射）；这些数据齐备，
  因此按 spec「离线优先」未用当前 main 重跑，**没有新增模型调用**。
- 该试点产物早于 `12-23T16-31-bitter3-evidence-util` 修复合入，所以 Bitter-3 数字仍是**修复前**
  实现；需要修复后数字时应另起重跑（本轮预算消耗 $0，旧试点 HotpotQA 三臂估算约 $0.96 已记在旧报告）。

## 4. 漏召回清单

### 4.1 SAG-1（1 题）

| 题 id                             | 问题摘要                                              | 漏段（goldUnitId）                         | 漏句（title#sent_id）                         |
| --------------------------------- | ----------------------------------------------------- | ------------------------------------------ | --------------------------------------------- |
| `hotpot-5ae0bae555429906c02dab08` | Which travel parody series featured American actor... | Hidden America with Jonah Ray (`...AGPXP`) | `Hidden America with Jonah Ray#0`; `...Ray#3` |

（该题另有 1 个支持段 Ralph Garman 命中，句级 3 条事实中命中 1 条。）

### 4.2 shallow-2（0 题）

20 题两维度均无漏召回。

### 4.3 Bitter-3（10 题）

| 题 id                             | 问题摘要                                                                                     | 漏段（goldUnitId）                           | 漏句（title#sent_id）                              |
| --------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------- |
| `hotpot-5ae0bae555429906c02dab08` | Which travel parody series featured American actor...                                        | Hidden America with Jonah Ray (`...AGPXP`)   | `Hidden America with Jonah Ray#0`; `...Ray#3`      |
| `hotpot-5a8325b35542990548d0b18f` | Who held the record for the longest service in the Australian Parliament...                  | Bronwyn Bishop (`...6TZFX`)                  | `Bronwyn Bishop#0`                                 |
| `hotpot-5a7625c7554299109176e668` | What podcast was the cheif executive officer of Nerdist Industries a guest on?               | Comedy Film Nerds (`...5XYCM`)               | `Comedy Film Nerds#0`; `Comedy Film Nerds#4`       |
| `hotpot-5ab5ed505542997d4ad1f255` | Who is Bruce Spizer an expert on, known as the most influential act...                       | The Beatles (`...512WCM`)                    | `The Beatles#1`                                    |
| `hotpot-5a7c960655429935c91b5244` | The 1974 Texas Tech Raiders football team represented what public research university...     | Texas Tech University (`...SSSS4CV`)         | `Texas Tech University#0`                          |
| `hotpot-5ae33c4d5542992f92d82262` | Robert Suettinger was the national intelligence officer under which former Governor...       | Bill Clinton (`...FM1P9T2`)                  | `Bill Clinton#0`; `Bill Clinton#1`                 |
| `hotpot-5a7b3f4d5542992d025e67bb` | Which songwriting duo composed music for "La La Land"...                                     | A Christmas Story: The Musical (`...9QQBDZ`) | `A Christmas Story: The Musical#0`; `...Musical#1` |
| `hotpot-5ae63dad55429929b0807afe` | When was the British author who wrote the novel on which "Here We Go Round..." born?         | Hunter Davies (`...XYW5H2C`)                 | `Hunter Davies#0`                                  |
| `hotpot-5aba5d2e55429901930fa799` | What was the name of a woman from the book titled "Their Lives..."?                          | Their Lives (`...XTXGY7J`)                   | `Their Lives#0`; `Their Lives#1`                   |
| `hotpot-5ae738f75542991bbc9761c4` | What year was the brother of this first round draft pick by the Washington Redskins drafted? | Boss Bailey (`...RAH6SVG`)                   | `Boss Bailey#1`; `Boss Bailey#3`                   |

（完整 unit id 与逐句原文见复算命令输出；表中 `...` 为 id 尾部缩写。）

## 5. 根因初判

1. **段级漏召回都是 top-8 未返回某个支持段**：Bitter-3 在 10/20 题各漏 1 个支持段（每漏段使该题
   段级记 0.5），SAG-1 只漏 1 题中的 `Hidden America with Jonah Ray` 段，shallow-2 无漏段。
2. **句级漏召回完全由段级漏召回导致**：所有漏句都落在该题未进 top-8 的支持段上；没有任何一题
   出现「支持段已命中但 gold 句子串匹配失败」，说明当前去标点/空白归一化规则工作正常。
3. 初步方向是检索排序/召回覆盖问题（多跳题只召回其中一个支持段，另一个被挤到 top-8 之外），
   不是句级指标实现或题集映射问题；本轮不改检索算法，未做更深层检索轨迹定位。

## 6. 复现命令

```bash
# 指标单测（直接 import 源码）
bun run test scripts/eval/public/adapters.test.ts

# 离线复算段级 + 句级 Recall@8（不调模型、花费 $0）
bun scripts/eval/public/hotpot-recall-score.ts --suite public-hotpotqa \
  --run /Users/xmli/.paseo/worktrees/2gmwc203/innocent-kolibri/reports/benchmark/2026-12-23T17-53-14 \
  --raw /Users/xmli/.paseo/worktrees/2gmwc203/innocent-kolibri/data/public-datasets/hotpotqa/rows.json \
  --db /Users/xmli/.paseo/worktrees/2gmwc203/innocent-kolibri/data/teacher_dev.db

# 快档门禁
bun run gates:fast
```

## 7. 限制

- 20 题、repeat=1，样本小；1 个命中即 0.05 量级，结果只作单点观测。
- Bitter-3 数字来自修复前试点产物，不能代表当前 main 的 Bitter-3 实现。
- 句级匹配基于 `context.sentences` 原始句与返回段落文本的归一化子串匹配，对原文改写或段落截断敏感；
  本集 data/required 映射齐备，未触发重跑。
- 原始 `rows.json` 与 `teacher_dev.db` 只在本地工作区，不进库。
