# teacher 评测结果速查（从 benchmark-results 摘出）

口径提醒：v0/v1 自建集已 deprecated；三臂 = `SAG-1`（旧 deep1）/ `shallow-2`（旧 shallow2，生产默认）/ `Bitter-3`（旧 raw1，《The Bitter Lesson for Agent Memory》raw-log 臂）。原始逐题报告在 `benchmark-results/`。

## 1. 证据召回（HotpotQA / MuSiQue，100 题，seed=1，`2026-12-24-evidence-recall-benchmark.md`）

| 指标 | HotpotQA SAG-1 | HotpotQA shallow-2 | HotpotQA Bitter-3 | MuSiQue SAG-1 | MuSiQue shallow-2 | MuSiQue Bitter-3 |
| --- | --- | --- | --- | --- | --- | --- |
| Recall@8 | 0.995 | 0.990 | 0.790 | 0.902 | 0.841 | 0.592 |
| AllEvidence@8 | 0.990 | 0.980 | 0.580 | 0.800 | 0.660 | 0.240 |
| Recall@10 | 0.995 | 0.995 | 0.910 | 0.902 | 0.943 | 0.790 |
| AllEvidence@10 | 0.990 | 0.990 | 0.820 | 0.800 | 0.870 | 0.520 |

门槛 Recall@8 ≥ 0.95、AE@8 ≥ 0.90：HotpotQA 仅 SAG-1 与 shallow-2 达标；MuSiQue 三臂均未达标。

## 2. SAG Wiki vs shallow-2（seed=1，每集 50 题，同题同模型 `jev-1.14`）

### 2.1 论文协议（candidate_k=100，max_hops=2，3 轮；`2026-12-25-sag2-50q-compare.md`）

| 数据集 | 臂 | R@10 | AE@10 | 截断 | input token/题 |
| --- | --- | --- | --- | --- | --- |
| 2WikiMultiHopQA | SAG Wiki | 0.9750 | 0.9400 | 15/50 | 114,153 |
| 2WikiMultiHopQA | shallow-2 | 0.7600 | 0.5000 | 0 | 15,647 |
| MuSiQue | SAG Wiki | 0.8350 | 0.6600 | 31/50 | 118,127 |
| MuSiQue | shallow-2 | 0.6283 | 0.3200 | 0 | 16,260 |
| HotpotQA | shallow-2 (50) | 0.9500 | 0.9000 | 0 | 16,884 |
| HotpotQA | SAG Wiki（存量 1,000） | 0.9900 | 0.9820 | — | ~121,700 |

### 2.2 裁剪协议（candidate_k=24，max_hops=1，2 轮；`2026-12-25-sag-wiki-24cand-2round.md`）

| 数据集 | 臂 | R@10 | AE@10 | 截断 | input token/题 |
| --- | --- | --- | --- | --- | --- |
| 2WikiMultiHopQA | SAG Wiki 裁剪 | 0.9400 | 0.8400 | 0 | 22,029 |
| 2WikiMultiHopQA | shallow-2 | 0.7600 | 0.5000 | 0 | 15,647 |
| MuSiQue | SAG Wiki 裁剪 | 0.7583 | 0.5000 | 0 | 23,294 |
| MuSiQue | shallow-2 | 0.6350 | 0.3200 | 0 | 16,260 |
| HotpotQA | SAG Wiki 裁剪 | 0.9900 | 0.9800 | 0 | 24,203 |
| HotpotQA | shallow-2 | 0.9400 | 0.8800 | 0 | 16,884 |

裁剪后 R@10 增益：2Wiki +18.0pt / MuSiQue +12.3pt / HotpotQA +5.0pt；input token 仅 ~1.42 倍（论文协议 ~7 倍）。

## 3. 公开集三臂试点（20 题/集，`2026-12-23-public-datasets-pilot.md`）

| 数据集 | 指标 | SAG-1 | shallow-2 | Bitter-3 |
| --- | --- | --- | --- | --- |
| HotpotQA（多跳） | rubric 通过率 / recall@8 | 0.550 / 0.975 | 0.600 / 1.000 | 0.050 / 0.750 |
| CMRC2018（单跳） | rubric 通过率 / recall@8 | 0.550 / 0.950 | 0.700 / 0.900 | 0.450 / 0.850 |
| DuReader_robust（单跳） | rubric 通过率 / recall@8 | 0.350 / 0.900 | 0.400 / 0.900 | 0.400 / 0.850 |
| MMLongBench-Doc（长 PDF） | rubric 通过率 / recall@8 | 0.050 / 0.550 | 0.050 / 0.500 | 0.000 / 0.500 |

MMLongBench-Doc 被标 `blocked`（19/60 轮 error，纯文本抽页对多模态题的上限）。

## 4. Bitter Lesson / DolphinBench（`2026-12-24-bitter-lesson-dolphin-repro.md`）

重新实现官方 `raw-log` 臂（逐字事件日志 + SQLite FTS5 + 只读工具），3 persona × 200 = 600 题全量跑通：
`accuracy = 94.17%`（565/600，0 错误）；输入 459.4M token（cache 命中 93.1%）、输出 5.32M；成本估算 $9.48–18.97（实际 ≈$10）。
原博客 raw-log 臂为 85.7% / $4.73；本次答题与裁判模型均为 `deepseek-flash`，与博客模型不同，只作同 harness 对照。

## 5. 自建集 v1 三臂（40 题，deprecated；`2026-12-23-v1-3arm.md`）

rubric 通过率 SAG-1 0.475 / shallow-2 0.525 / Bitter-3 0.025；recall@8 0.769 / 0.773 / 0.644；盲评胜率 0.175 / 0.250 / 0.300。

## 6. 其它

- `2026-12-24-hotpotqa-recall-para-sent.md`：HotpotQA 20 题离线复算句级 Recall@8 — SAG-1 0.967 / shallow-2 1.000 / Bitter-3 0.717。
- `2026-12-25-shallow2-llm-rewrite.md`：shallow-2 + LLM 下一跳改写臂 vs shallow-2 vs 裁剪 SAG Wiki（三集 50 题）。
- `2026-12-23-bitter3-utilization.md`、`2026-12-24-sag2-repro-compare.md`、`2026-12-24-web-search-trigger-ab*.md`、`format-ab/` 等。
