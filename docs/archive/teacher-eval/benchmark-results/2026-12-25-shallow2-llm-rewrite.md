# shallow-2 + LLM 下一跳改写 vs shallow-2 vs 裁剪 SAG Wiki：seed=1 每集 50 题同题对照（2026-12-25）

按 `12-25T17-52-shallow2-llm-rewrite-compare` spec 执行：在评测脚手架新增 `shallow-2-rewrite`
臂（第一次 `rounds=1` 检索 → `deepseek-flash` 基于首轮 top-10 证据生成一条下一跳 query →
第二次 `rounds=1` 检索并排除首轮已判片段 → 合并按分排序、按 docKey 去重取 top 10），与同轮
`shallow-2`、裁剪 SAG Wiki（`candidate_k=24`、`max_hops=1`、2 轮评判，脚本 arm 名 `sag2`）在
三集（2WikiMultiHopQA / MuSiQue / HotpotQA）各 50 题（`seed=1`）上同题同模型对照。

本轮实际花销：累计 input token **8,517,841**（judge 8,328,804 + LLM 改写 189,037），
output token **373,471**（judge 370,976 + LLM 改写 2,495），估算花费 **$0.4251**
（judge $0.3654 + LLM 改写 $0.0597）。硬闸：累计 input token ≤ 15M、估算花费 ≤ $2，均通过。
三臂 × 三集共 450 条实跑记录，**0 error、0 截断**；`shallow-2-rewrite` 150 次改写调用全部有
token 计量（实际 usage，非估算），31 次空/非法输出回退原问题，0 网络/接口异常。

## 1. 口径、提示词与参数

- **数据与抽样**：三集各 `--sample 50 --seed 1`（整池 Fisher-Yates 取前 50 题，三臂同题）。
- **同轮参数**：`--arms shallow-2,shallow-2-rewrite,sag2 --candidate-k 24 --max-hops 1 --seed-k 10
--expansion-term-limit 20 --context-tokens 64000 --batch-limit 1000 --concurrency 10 --budget-usd 2`；
  评判模型 `jev-1.14`（opencode 端点），单次检索时限 15s（`--deadline-ms` 缺省 15000）。
- **`shallow-2` 臂**：连续 2 次单轮检索（每次 `rounds=1`、`max_hops=0`、24 候选），第二次排除第一次
  已判片段 id（`excludeIds`）；两次检索直接用同一原 query。
- **`shallow-2-rewrite` 臂**：
  1. 第一次检索同 `shallow-2` 首轮（`rounds=1`、24 候选、`max_hops=0`），取回 hits 与 judge 分数；
  2. 取首轮 **top-10** 证据（与生产 `sag_search` 返回给模型的 hits 条数一致），每条带
     `score / title / heading / text`，`text` 截断到 **512 字**（与生产返回给模型的摘要同口径），
     连同原问题交聊天模型 `deepseek-flash`；
  3. 聊天模型参数：`temperature 0`、`thinking: disabled`、`max_tokens 256`、`response_format
json_object`、单次请求超时 30s、网络重试 2 次；不重试模型输出格式错误（直接回退）；
  4. **固定解析口径**：模型只输出 JSON `{"query": "..."}`。按 `query` 字段取值，合并空白成单行、
     去首尾空白、去掉整体包裹的一句引号；空串、非字符串、非对象、超过 **200 字符**、请求抛错或
     非法 JSON 一律回退原问题；
  5. 第二次检索用改写后的 query，`rounds=1`（24 候选），排除首轮已判片段 id；
  6. 两轮 hits 合并 `rank` 按分排序、按 docKey 去重（`uniqueDocsOf`），取 top 10 文档计分。
- **固定系统提示词**（`scripts/eval/sag2/runner.ts::REWRITE_SYSTEM_PROMPT`，版本
  `shallow2-rewrite-v1`，完整文本也写入产物 `manifest.json`）：

  > 你是检索查询改写器。根据原始问题和第一轮检索到的证据片段，判断证据是否已经完整回答原始问题。
  > 如果证据已经完整回答问题：输出 {"query": ""}。
  > 如果证据不完整：做指代消解，并从证据的标题、小标题和正文里提取桥接实体或关键术语（可做同义或
  > 跨语言改写），把原始问题改写成一条适合下一跳检索的查询。
  > 只输出一个 JSON 对象，格式为 {"query": "..."}；query 不超过 200 个字符，不要输出多条，不要解释。

- **用户消息模板**：`原始问题：\n<question>\n\n第一轮证据（按 judge 分数从高到低）：\n[1]
score=0.901 title=... heading=...\ntext: <512 字截断> ...`（最多 10 条；无证据时写
  「第一轮没有召回证据」）。
- **回退口径**：模型返回 `{"query": ""}`（提示词里「证据已完整回答」分支）、空串、超 200 字或
  非法输出，或调用抛错时，第二次检索回退**原问题**，并记 `rewriteFallback=true`、
  `rewriteError` 与本次调用 token；本次 150 次改写中 31 次回退（HotpotQA 18、2Wiki 12、
  MuSiQue 1），回退原因全部为解析口径判定的空/非法输出，无接口异常。
- **计量**：judge token 走既有 `meteredJudge`（请求体加权估算）；LLM 改写用端点返回的
  `usage.prompt_tokens / completion_tokens`（本轮 `rewriteUsageEstimated=0`，全部实际 usage）。
  花费口径：judge 输入+输出 × $0.042/M token；LLM 改写按 DeepSeek 官方 peak 价目
  输入 $0.3/M、输出 $1.2/M（off-peak 减半）。估算不是账单，精确值以 API 后台为准。
- **dry-run 硬闸估算**：同参数 `--arms shallow-2,shallow-2-rewrite,sag2` 三集 50 题估算
  累计 input token **6,516,709**、估算花费约 **$0.37**（低于 15M / $2 硬闸；命令输出的
  `合计（3 臂 × 3 集）` 一行）。
- **复现命令**：

  ```bash
  # dry-run（不联网、不调模型）
  bun scripts/eval/sag2/run.ts --datasets all --sample 50 --seed 1 \
    --arms shallow-2,shallow-2-rewrite,sag2 \
    --candidate-k 24 --max-hops 1 --seed-k 10 --expansion-term-limit 20

  # 三臂三集同轮实跑
  bun scripts/eval/sag2/run.ts --go --datasets all --sample 50 --seed 1 \
    --arms shallow-2,shallow-2-rewrite,sag2 \
    --candidate-k 24 --max-hops 1 --seed-k 10 --expansion-term-limit 20 \
    --context-tokens 64000 --batch-limit 1000 --concurrency 10 --budget-usd 2 \
    --output reports/sag2/s50-llm-rewrite-3arm
  ```

  产物目录 `reports/sag2/s50-llm-rewrite-3arm/`（`manifest.json` / `runs.jsonl` /
  `summary.json`；`reports/` 不入库）。

## 2. 三臂对照结果（seed=1，n=50/集）

### 2.1 召回指标（Recall@k / AllEvidence@k）

| 数据集          | 臂                              | R@1    | R@2    | R@5    | R@8    | R@10       | AE@2   | AE@5   | AE@8   | AE@10  |
| --------------- | ------------------------------- | ------ | ------ | ------ | ------ | ---------- | ------ | ------ | ------ | ------ |
| 2WikiMultiHopQA | shallow-2                       | 0.4050 | 0.6700 | 0.7600 | 0.7600 | 0.7600     | 0.4000 | 0.5000 | 0.5000 | 0.5000 |
| 2WikiMultiHopQA | shallow-2-rewrite               | 0.4350 | 0.8100 | 0.9900 | 0.9900 | **0.9900** | 0.6400 | 0.9800 | 0.9800 | 0.9800 |
| 2WikiMultiHopQA | SAG Wiki 裁剪（24×2，本轮复跑） | 0.4450 | 0.8600 | 0.9400 | 0.9400 | 0.9400     | 0.7200 | 0.8400 | 0.8400 | 0.8400 |
| MuSiQue         | shallow-2                       | 0.3050 | 0.4867 | 0.5700 | 0.6017 | 0.6350     | 0.1400 | 0.2600 | 0.3000 | 0.3200 |
| MuSiQue         | shallow-2-rewrite               | 0.2867 | 0.5600 | 0.6800 | 0.7383 | **0.7550** | 0.2400 | 0.4400 | 0.4800 | 0.5200 |
| MuSiQue         | SAG Wiki 裁剪（24×2，本轮复跑） | 0.3117 | 0.5217 | 0.6850 | 0.7483 | 0.7483     | 0.2000 | 0.3800 | 0.4800 | 0.4800 |
| HotpotQA        | shallow-2                       | 0.4200 | 0.7400 | 0.9200 | 0.9400 | 0.9400     | 0.5200 | 0.8400 | 0.8800 | 0.8800 |
| HotpotQA        | shallow-2-rewrite               | 0.4200 | 0.7900 | 0.9600 | 0.9900 | **0.9900** | 0.6200 | 0.9200 | 0.9800 | 0.9800 |
| HotpotQA        | SAG Wiki 裁剪（24×2，本轮复跑） | 0.4500 | 0.8800 | 0.9900 | 0.9900 | 0.9900     | 0.7800 | 0.9800 | 0.9800 | 0.9800 |

- 2Wiki：`shallow-2-rewrite` 相对同轮 `shallow-2` R@10 **+23.0pt**、AE@10 **+48.0pt**；比同轮裁剪
  SAG Wiki 还高 R@10 +5.0pt、AE@10 +14.0pt。
- MuSiQue：相对 `shallow-2` R@10 **+12.0pt**、AE@10 **+20.0pt**；与裁剪 SAG Wiki 基本持平
  （R@10 +0.67pt、AE@10 +4.0pt，逐题 0/1 的 AE 受 50 题方差影响）。
- HotpotQA：相对 `shallow-2` R@10 **+5.0pt**、AE@10 **+10.0pt**；与裁剪 SAG Wiki 完全持平
  （0.9900 / 0.9800）。
- 本轮的 shallow-2 与裁剪 SAG Wiki 数字与上一单同 seed 复跑基本一致（≤2pt 评判侧波动：
  MuSiQue SAG Wiki 裁剪上一单 R@10 0.7583 / AE@10 0.5000，本轮 0.7483 / 0.4800）。

### 2.2 调用数、耗时、截断、token 与花费

| 数据集          | 臂                    | 题数 | error | 截断 | 平均 `sag_search`/题 | 平均 `judge` 调用（尝试） | 平均 LLM 改写/题 | 平均耗时 ms | judge input   | judge output | 改写 input  | 改写 output | judge 花费  | 改写花费    | 合计花费    |
| --------------- | --------------------- | ---- | ----- | ---- | -------------------- | ------------------------- | ---------------- | ----------- | ------------- | ------------ | ----------- | ----------- | ----------- | ----------- | ----------- |
| 2WikiMultiHopQA | shallow-2             | 50   | 0     | 0    | 2.00                 | 2.00（2.00）              | 0.00             | 3041.80     | 782,271       | 38,400       | 0           | 0           | $0.0345     | $0          | $0.0345     |
| 2WikiMultiHopQA | shallow-2-rewrite     | 50   | 0     | 0    | 2.00                 | 2.00（2.02）              | 1.00             | 4504.58     | 765,370       | 38,064       | 58,585      | 802         | $0.0337     | $0.0185     | $0.0523     |
| 2WikiMultiHopQA | SAG Wiki 裁剪（24×2） | 50   | 0     | 0    | 1.00                 | 2.00（2.06）              | 0.00             | 4133.70     | 1,113,898     | 46,976       | 0           | 0           | $0.0488     | $0          | $0.0488     |
| MuSiQue         | shallow-2             | 50   | 0     | 0    | 2.00                 | 2.00（2.00）              | 0.00             | 3407.74     | 812,928       | 38,400       | 0           | 0           | $0.0358     | $0          | $0.0358     |
| MuSiQue         | shallow-2-rewrite     | 50   | 0     | 0    | 2.00                 | 2.00（2.02）              | 1.00             | 4126.92     | 816,014       | 38,400       | 64,475      | 968         | $0.0359     | $0.0205     | $0.0564     |
| MuSiQue         | SAG Wiki 裁剪（24×2） | 50   | 0     | 0    | 1.00                 | 2.00（2.02）              | 0.00             | 4219.28     | 1,162,481     | 47,488       | 0           | 0           | $0.0508     | $0          | $0.0508     |
| HotpotQA        | shallow-2             | 50   | 0     | 0    | 2.00                 | 2.00（2.00）              | 0.00             | 2851.74     | 844,211       | 38,224       | 0           | 0           | $0.0371     | $0          | $0.0371     |
| HotpotQA        | shallow-2-rewrite     | 50   | 0     | 0    | 2.00                 | 2.00（2.02）              | 1.00             | 3993.66     | 836,707       | 38,224       | 65,977      | 725         | $0.0367     | $0.0207     | $0.0574     |
| HotpotQA        | SAG Wiki 裁剪（24×2） | 50   | 0     | 0    | 1.00                 | 2.00（2.06）              | 0.00             | 3865.62     | 1,194,924     | 46,800       | 0           | 0           | $0.0522     | $0          | $0.0522     |
| **合计**        |                       | 450  | 0     | 0    |                      |                           |                  |             | **8,328,804** | **370,976**  | **189,037** | **2,495**   | **$0.3654** | **$0.0597** | **$0.4251** |

- `shallow-2-rewrite` 150 次 LLM 改写调用全部成功计量 token；`rewriteFallbacks` 分别 HotpotQA 18、
  2Wiki 12、MuSiQue 1，共 31/150，全部回退原问题，`rewriteUsageEstimated=0`。
- 三臂 0 截断、0 error；`shallow-2-rewrite` 平均耗时比 `shallow-2` 多约 0.7–1.5s/题
  （多一次 DeepSeek 往返），与裁剪 SAG Wiki 同量级（3.99–4.51s vs 3.87–4.22s）。
- LLM 改写单次成本约 $0.00040/题；三集 150 题改写总花费 $0.0597，judge 花费 $0.3654。

## 3. 与上一单裁剪 SAG Wiki（24×2）的增益/成本对照

上一单（`docs/benchmark-results/2026-12-25-sag-wiki-24cand-2round.md`，同 seed=1 每集 50 题）
裁剪 SAG Wiki 相对同轮 `shallow-2` 的 R@10 / AE@10 增益：2Wiki **+18.0pt / +34.0pt**、
MuSiQue **+12.3pt / +18.0pt**、HotpotQA **+5.0pt / +10.0pt**。

| 数据集          | shallow-2 R@10 / AE@10 | LLM 改写 R@10 / AE@10 | LLM 改写增量      | 上一单裁剪 SAG Wiki R@10 / AE@10 | 裁剪增量          | LLM 改写追回比例（对裁剪 SAG Wiki 增益） |
| --------------- | ---------------------- | --------------------- | ----------------- | -------------------------------- | ----------------- | ---------------------------------------- |
| 2WikiMultiHopQA | 0.7600 / 0.5000        | 0.9900 / 0.9800       | +23.0pt / +48.0pt | 0.9400 / 0.8400                  | +18.0pt / +34.0pt | **128% / 141%**                          |
| MuSiQue         | 0.6350 / 0.3200        | 0.7550 / 0.5200       | +12.0pt / +20.0pt | 0.7583 / 0.5000                  | +12.3pt / +18.0pt | **98% / 111%**                           |
| HotpotQA        | 0.9400 / 0.8800        | 0.9900 / 0.9800       | +5.0pt / +10.0pt  | 0.9900 / 0.9800                  | +5.0pt / +10.0pt  | **100% / 100%**                          |
| 三集宏平均      | 0.7783 / 0.5667        | 0.9117 / 0.8267       | +13.3pt / +26.0pt | 0.8961 / 0.7733                  | +11.8pt / +20.7pt | **113% / 126%**                          |

- **追回幅度**：LLM 改写把裁剪 SAG Wiki 相对 `shallow-2` 的多跳增益追回到 98%–128%（R@10）与
  100%–141%（AE@10），三集宏平均 **113% / 126%**；2Wiki 与 MuSiQue 的 AE@10 还超过裁剪
  SAG Wiki。逐集绝对 pt：R@10 追回 18.0/12.0/5.0pt（最高 +23.0pt），AE@10 追回 34.0/18.0/10.0pt
  （最高 +48.0pt）。
- **成本对照（单臂各 150 题合计）**：

| 口径                          | input token（含改写） | output token（含改写） | 估算花费    | 相对 shallow-2 input | 相对 shallow-2 花费 | 平均耗时 ms | 截断  |
| ----------------------------- | --------------------- | ---------------------- | ----------- | -------------------- | ------------------- | ----------- | ----- |
| shallow-2                     | 2,439,410             | 115,024                | $0.1073     | 1.00×                | 1.00×               | 3,100.4     | 0     |
| **shallow-2-rewrite**         | **2,607,128**         | **117,183**            | **$0.1661** | **1.07×**            | **1.55×**           | **4,208.4** | **0** |
| 裁剪 SAG Wiki（24×2，本轮）   | 3,471,303             | 141,264                | $0.1517     | 1.42×                | 1.41×               | 4,072.9     | 0     |
| 裁剪 SAG Wiki（24×2，上一单） | 3,476,266             | 141,024                | $0.1519     | 1.42×                | 1.41×               | —           | 0     |

- LLM 改写相对 `shallow-2`：input token **+6.9%**、估算花费 **+55%**（多 $0.0588/150 题，绝对
  $0.00039/题）、平均耗时约 +1.1s/题；相对裁剪 SAG Wiki：input token **少 25%**
  （2.61M vs 3.47M），但估算花费 **高 9.5%**（$0.1661 vs $0.1517），原因是 DeepSeek 输入
  $0.3/M 约为 `jev-1.14` $0.042/M 的 7 倍、输出 $1.2/M 而 judge 输出免费。若 DeepSeek 落在
  off-peak（价目减半），改写花费约减半（$0.030），总成本约 $0.136，低于裁剪 SAG Wiki。

## 4. 结论：LLM 改写是否值得进生产

**值得进生产验证并优先替换 `shallow-2` 的「模型自己从命中证据生成下一跳 query」环节。** 证据：

1. **召回收益**：LLM 改写基于首轮 top-10 证据生成下一跳 query，在三集全面优于 `shallow-2`：
   R@10 +23.0 / +12.0 / +5.0pt、AE@10 +48.0 / +20.0 / +10.0pt；并追回（部分超过）裁剪 SAG Wiki
   （24×2）的增益 98%–128% / 100%–141%。2Wiki 提升最大（R@10 0.76→0.99），MuSiQue 的 AE@10
   0.32→0.52 也明显改善；HotpotQA 与裁剪 SAG Wiki 持平（0.99 / 0.98）。
2. **成本可控**：LLM 改写 input token 仅比 `shallow-2` 多 6.9%（+167.7k tokens/150 题），
   估算花费多 $0.0588/150 题（+55%，绝对值 $0.0004/题），平均耗时多约 1.1s/题，0 截断；
   LLM 改写 input 比裁剪 SAG Wiki 少 25%，只因 DeepSeek 单价高而 USD 估算略高 9.5%。
3. **工程复杂度低于 SAG Wiki 裁剪**：不需要改检索器内部扩展轮（`rounds=1`、`max_hops=0` 不变），
   只在两次 `sag_search` 之间加一次聊天改写调用；空/非法输出可安全回退原 query，本轮 31/150 次
   回退均正常完成二次检索，无错误行。

后续生产改动清单（按优先级）：

1. 在 `core/ai/sag` / `app/chat` 新增下一跳 query 改写模块（复用固定提示词 `shallow2-rewrite-v1`、
   `temperature 0`、`thinking disabled`、`max_tokens 256`、JSON `{"query": ...}` 固定解析与
   ≤200 字校验、失败回退原问题）；装配处沿用 `llm.provider` 的聊天客户端与 key 读取。
2. 接入 `shallow-2` 检索计划：第一次 `sag_search` 后把 top-10 证据（`score/title/heading/512 字
text`）与原问题交改写模块，第二次 `sag_search` 用改写后的 query；确认生产工具支持把首轮已判
   片段 id 作为 `excludeIds` 传给第二次调用（本轮评测口径已如此）。
3. 补齐可观测与预算护栏：记录每次改写的调用数、input/output token、花费、回退率与耗时；
   给改写加超时（本轮 30s）与预算/并发保护；在配置里固定模型 `deepseek-flash` 与单价口径。
4. 上线前按同口径扩样（1,000 题）或做小流量 A/B，重点核对 MuSiQue 的 R@10 是否稳定追平裁剪
   SAG Wiki、以及高并发下 DeepSeek 时延对整体检索时限的影响。
5. 可选降本实验：把证据条数从 10 降到 5、或按 cost 调整 DeepSeek 思考/模型档位；在 off-peak
   时段成本可再减半。

## 5. 限制

- **证据输入口径**：只测首轮 top-10 证据 + 每条 512 字摘要（与生产 `sag_search` 返回模型的口径
  一致）；更长正文、更多证据条数或完整文档未测。
- **单次改写**：只做 1 次首轮→改写→次轮，不做多轮 LLM 改写或改写后的再扩展；第二轮仍排除首轮
  已判片段 id。
- **固定模型与参数**：固定 `deepseek-flash`、`temperature 0`、`thinking disabled`、
  `max_tokens 256`，未比较其他聊天模型、温度或提示词版本；回退原因只记「空/非法输出」，无法从
  落盘区分「证据已完整回答」与「模型输出了坏 JSON」（本轮 31 次回退均为该统一原因）。
- **未含生产 loop 的其它上下文**：只评测检索两轮，不含聊天历史、模型工具调用决策、最终答案生成
  或生产提示词里的上下文；不代表端到端回答质量。
- **样本与计量**：每集 50 题（`seed=1`），50 题方差尤其在 0/1 的 AllEvidence 指标上明显；
  judge token 为请求体加权估算，LLM 改写 token 为端点实际 usage；花费为估算不是账单
  （DeepSeek 按峰值价上限计，judge 按 $0.042/M），未含实测网络波动/限流重试成本。
- **本轮未跑**：全量 1,000 题、mediator 多模型对照、多轮改写与生产代码/prompts/配置改动均不在
  本单范围。
