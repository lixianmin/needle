# SAG Wiki 裁剪协议（24 候选 × 2 轮）vs shallow-2：seed=1 每集 50 题同题对照（2026-12-25）

按 `12-25T16-40-sag-wiki-24cand-2round-compare` spec 执行：把 SAG Wiki 从上一单的论文协议
（`candidate_k=100`、`max_hops=2` 即 3 轮评判、约 7 倍 token）裁剪到 `candidate_k=24`、
`max_hops=1`（2 轮评判、约 48 候选/题，与生产 `shallow-2` 的 2×24 候选同量级），在同题（seed=1，
每集 50 题）、同模型（`jev-1.14`）、同评判口径（`--context-tokens 64000 --batch-limit 1000`、
`--concurrency 10`、15s 总时限）下复跑三集，并与 `shallow-2` 同轮对照。

本轮实际花销：累计 input token **5,915,809**，output token **256,048**，估算花费 **$0.2592**
（硬闸：input token ≤ 10M、花费 ≤ $2）。六组实跑全部 0 error、0 截断。

## 1. 口径与参数理由

- **抽样**：每集 `seed=1` 整池 Fisher-Yates 取前 50 题（`runner.ts::sampleQuestionsOf`），
  两臂同题（`--sample 50 --seed 1`）。
- **SAG Wiki 裁剪臂**：`--arms sag2`（脚本内部 arm 名照旧），协议参数 `--candidate-k 24 --max-hops 1
--seed-k 10 --expansion-term-limit 20`（`topK` 取 `candidateK`）。
  - `candidate_k=24` 与生产 `retrieval.systemone.max_candidates` 缺省一致，单轮与 `shallow-2`
    每次召回上限相同。
  - `max_hops=1` 对应 2 轮评判（首轮 + 1 轮扩展），约 48 候选/题，与 `shallow-2` 的 2 次单轮
    × 24 候选同量级，是「同 token 量级」的直接来源。
  - 其余口径与上一单论文协议一致：`seed_k=10`、`expansion_term_limit=20`、`chunk_chars=2200`、
    单次 `sag_search` 总时限 15s。
- **`shallow-2` 臂**：同一次运行、同参数复跑（`--arms shallow-2` 下协议被脚本固定为每次
  `max_hops=0`、`candidate_k=24`、连续 2 次 `sag_search`，第二次排除已判片段）。本轮 `shallow-2`
  数字与上一单 50 题同 seed 复跑一致到小数点后约 1pt（评判侧小幅随机，见 §4 注）。
- **输出目录**：`reports/sag2/s50-24cand2round-both`（两臂同目录，`manifest.json` / `runs.jsonl` /
  `summary.json`；`reports/` 不入库）。
- **dry-run 估算说明**：`run.ts` 的 dry-run 估算器把 SAG Wiki 臂固定按论文协议 3 次 × 100 候选算，
  不随 `--candidate-k` / `--max-hops` 缩放；按 50 题口径保守打印 SAG Wiki 三集合计 10.25M input token，
  按实际参数（× 2/3 轮 × 24/100 候选）折算约 1.7M，加上 `shallow-2` 约 2.1M，远低于 10M 硬闸。
  实跑结果 5.92M input token / $0.2592 亦在闸内。未改脚本（本单不改实现）。
- **可选第三臂（`candidate_k=24, max_hops=2`，3 轮约 72 候选）未跑**：按本轮 SAG Wiki 裁剪臂实测
  input token 3,476,266 外推，3 轮约 5.21M，加上本轮已跑 5.92M 总额约 11.13M，超过 10M 硬闸，
  故按 spec「不做也能交付」省略。
- **token 与花费是估算口径**：按请求体形状加权（ASCII×0.25 / 非 ASCII×1），非端点回包 usage；
  花费按 (input+output) × $0.042 / 百万 token。

## 2. 复现命令

```bash
# 数据与索引（数据落 data/sag2-datasets/，不入库）
bun scripts/eval/sag2/run.ts --download --index-only --datasets all

# dry-run（估算器保守口径，见 §1 说明）
bun scripts/eval/sag2/run.ts --datasets all --sample 50 --seed 1 --arms sag2,shallow-2 \
  --candidate-k 24 --max-hops 1 --seed-k 10 --expansion-term-limit 20

# 两臂同轮三集实跑
bun scripts/eval/sag2/run.ts --go --datasets all --sample 50 --seed 1 --arms sag2,shallow-2 \
  --candidate-k 24 --max-hops 1 --seed-k 10 --expansion-term-limit 20 \
  --context-tokens 64000 --batch-limit 1000 --concurrency 10 --budget-usd 2 \
  --output reports/sag2/s50-24cand2round-both
```

## 3. 同题对照结果（seed=1，n=50/集）

### 3.1 召回指标（Recall@k / AllEvidence@k）

| 数据集          | 臂                 | R@1    | R@2    | R@5    | R@8    | R@10       | AE@2   | AE@5   | AE@8   | AE@10  |
| --------------- | ------------------ | ------ | ------ | ------ | ------ | ---------- | ------ | ------ | ------ | ------ |
| 2WikiMultiHopQA | SAG Wiki 裁剪 (50) | 0.4550 | 0.8600 | 0.9400 | 0.9400 | **0.9400** | 0.7200 | 0.8400 | 0.8400 | 0.8400 |
| 2WikiMultiHopQA | shallow-2 (50)     | 0.3950 | 0.6800 | 0.7500 | 0.7600 | 0.7600     | 0.4000 | 0.5000 | 0.5000 | 0.5000 |
| MuSiQue         | SAG Wiki 裁剪 (50) | 0.3183 | 0.5383 | 0.6900 | 0.7533 | **0.7583** | 0.2000 | 0.3600 | 0.4800 | 0.5000 |
| MuSiQue         | shallow-2 (50)     | 0.2867 | 0.4850 | 0.5700 | 0.6083 | 0.6350     | 0.1600 | 0.2600 | 0.3000 | 0.3200 |
| HotpotQA        | SAG Wiki 裁剪 (50) | 0.4500 | 0.9000 | 0.9900 | 0.9900 | **0.9900** | 0.8000 | 0.9800 | 0.9800 | 0.9800 |
| HotpotQA        | shallow-2 (50)     | 0.4200 | 0.7500 | 0.9200 | 0.9400 | 0.9400     | 0.5400 | 0.8400 | 0.8800 | 0.8800 |

- 2Wiki：裁剪后 SAG Wiki R@10 **+18.0pt**、AE@10 **+34.0pt** 于同题 `shallow-2`。
- MuSiQue：裁剪后 SAG Wiki R@10 **+12.3pt**、AE@10 **+18.0pt** 于同题 `shallow-2`。
- HotpotQA：裁剪后 SAG Wiki R@10 **+5.0pt**、AE@10 **+10.0pt** 于同题 `shallow-2`，与存量
  1,000 题量级（+4.5pt / +9.1pt）一致。

### 3.2 调用数、耗时、截断、token 与花费

| 数据集          | 臂                 | 题数 | error | 截断 | 平均 `sag_search` 调用/题 | 平均 `judge` 调用/题（尝试） | 平均耗时 ms | input token   | output token | 估算花费    |
| --------------- | ------------------ | ---- | ----- | ---- | ------------------------- | ---------------------------- | ----------- | ------------- | ------------ | ----------- |
| 2WikiMultiHopQA | SAG Wiki 裁剪 (50) | 50   | 0     | 0    | 1.00                      | 2.00（2.00）                 | 3237.90     | 1,101,435     | 46,912       | $0.0482     |
| 2WikiMultiHopQA | shallow-2 (50)     | 50   | 0     | 0    | 2.00                      | 2.00（2.04）                 | 3349.12     | 782,331       | 38,400       | $0.0345     |
| MuSiQue         | SAG Wiki 裁剪 (50) | 50   | 0     | 0    | 1.00                      | 2.00（2.00）                 | 3787.20     | 1,164,700     | 47,536       | $0.0509     |
| MuSiQue         | shallow-2 (50)     | 50   | 0     | 0    | 2.00                      | 2.00（2.04）                 | 3649.36     | 813,001       | 38,400       | $0.0358     |
| HotpotQA        | SAG Wiki 裁剪 (50) | 50   | 0     | 0    | 1.00                      | 2.00（2.12）                 | 4062.14     | 1,210,131     | 46,576       | $0.0528     |
| HotpotQA        | shallow-2 (50)     | 50   | 0     | 0    | 2.00                      | 2.00（2.00）                 | 2654.68     | 844,211       | 38,224       | $0.0371     |
| **合计**        |                    | 300  | 0     | 0    |                           |                              |             | **5,915,809** | **256,048**  | **$0.2592** |

- **token 比**（SAG Wiki 裁剪 / `shallow-2`，按单题 input token）：
  - 2Wiki：22,029 / 15,647 = **1.41 倍**；
  - MuSiQue：23,294 / 16,260 = **1.43 倍**；
  - HotpotQA：24,203 / 16,884 = **1.43 倍**；
  - 三集合计：3,476,266 / 2,439,543 = **1.42 倍**（上一单论文协议约 7 倍）。
- **延迟与截断**：裁剪后单题平均耗时 3.24s–4.06s（`shallow-2` 2.65s–3.65s，本轮并发负载下相近），
  三集 0/50 截断（上一单论文协议 2Wiki 15/50、MuSiQue 31/50，avgElapsedMs 12.0s / 13.9s）；
  `judge` 平均尝试次数回到 2.00–2.12（上一单 3.38 / 3.68），5s 单请求超时重试压力消失。
  实跑中有少量 `systemone 尝试失败` 超时日志（本轮共约 8 次），均由重试兜住，0 error。

## 4. 与上一单论文协议（100 候选 × 3 轮）及存量数字对照

| 数据集          | 口径                  | R@10   | AE@10  | input token/题 | 截断  | input 为 shallow-2 倍数 | 相对 shallow-2 的 R@10 / AE@10 增益     |
| --------------- | --------------------- | ------ | ------ | -------------- | ----- | ----------------------- | --------------------------------------- |
| 2WikiMultiHopQA | 论文协议（上一单 50） | 0.9750 | 0.9400 | 114,153        | 15/50 | ~7.3x                   | +21.5pt / +44.0pt                       |
| 2WikiMultiHopQA | 裁剪 24×2（本轮 50）  | 0.9400 | 0.8400 | 22,029         | 0/50  | 1.41x                   | +18.0pt / +34.0pt                       |
| MuSiQue         | 论文协议（上一单 50） | 0.8350 | 0.6600 | 118,127        | 31/50 | ~7.3x                   | +20.7pt / +34.0pt                       |
| MuSiQue         | 裁剪 24×2（本轮 50）  | 0.7583 | 0.5000 | 23,294         | 0/50  | 1.43x                   | +12.3pt / +18.0pt                       |
| HotpotQA        | 论文协议（存量 1000） | 0.9900 | 0.9820 | ~121,700       | —     | ~7x                     | +4.5pt / +9.1pt（对 1000 题 shallow-2） |
| HotpotQA        | 裁剪 24×2（本轮 50）  | 0.9900 | 0.9800 | 24,203         | 0/50  | 1.43x                   | +5.0pt / +10.0pt（对同题 shallow-2）    |

- **多跳收益保留比例**（以 R@10 / AE@10 相对 `shallow-2` 的增益计）：
  - 2Wiki：保留 **~84% / ~77%**（+18.0 / +21.5、+34.0 / +44.0）；
  - MuSiQue：保留 **~59% / ~53%**（+12.3 / +20.7、+18.0 / +34.0）；
  - HotpotQA：R@10 保留完整（0.9900 与存量 1,000 题一致），AE@10 0.9800 对 0.9820 基本持平。
- **成本下降**：单题 input token 较论文协议降到约 **1/5**（114k→22k、118k→23k），相对
  `shallow-2` 的倍数从 **~7 倍降到 ~1.4 倍**；15s 截断从 30%–62% 降到 0%。
- 注：本轮 `shallow-2` 同 seed 复跑与上一单报告在个别指标差 ≤1.0pt（HotpotQA R@10 0.94 vs 0.95，
  2Wiki R@10 相同、R@2/R@5 交换 1pt，MuSiQue R@10 0.635 vs 0.628），属评判侧随机与并发负载波动；
  同轮对照以本轮数字为准，不影响方向与量级。

## 5. 结论：同 token 量级下的取舍

1. **同 token 量级下 SAG Wiki 裁剪协议（24 候选 × 2 轮）全面优于 `shallow-2`**：三集 R@10 / AE@10
   全部更高（2Wiki +18.0 / +34.0pt，MuSiQue +12.3 / +18.0pt，HotpotQA +5.0 / +10.0pt），
   代价仅约 1.4 倍 input token、单题平均耗时多 0s–1.4s，且 0 截断。上一单「7 倍 token + 高截断」
   的主要障碍已被裁剪消除。
2. **裁剪保留了论文协议的大部分多跳收益**：2Wiki 保留 ~84% R@10 增益、MuSiQue 保留 ~59%；
   需要多跳二次扩展的集合（2Wiki / MuSiQue）仍明显领先，单跳为主的 HotpotQA 几乎无损失。
   代价是 MuSiQue / 2Wiki 的绝对 R@10 比论文协议低 3.5 / 7.7pt，属可接受的同预算取舍。
3. **生产取舍建议**：本仓在线检索可以 **优先考虑把裁剪后的 SAG Wiki（`candidate_k=24,
max_hops=1`）作为生产默认候选/替换 `shallow-2`**；若求稳，可先作为同等预算下的备选并做小流量
   A/B。理由：token 仅 +42%、无超时截断、`judge` 调用次数与 `shallow-2` 相同（2 次/题），
   而多跳召回领先显著。保留意见：本轮每集 50 题、`shallow-2` 未模拟线上下一跳查询改写收益，
   且 50 题方差大于 1,000 题；正式替换前建议按同一口径扩样或线上灰度复核。
4. **未做的事**：未跑 `candidate_k=24, max_hops=2`（3 轮）旁证臂（总额会越过 10M input token 硬闸）；
   未改生产实现、prompts 或脚本；未改已合并报告。
