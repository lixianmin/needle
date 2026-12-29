# DolphinBench raw-log 臂复现（Bitter Lesson）

- 日期：2026-12-24 ~ 2026-12-25
- 变更：12-24T16-31-bitter-lesson-dolphin-repro
- 结论：600/600 全量跑通，官方口径 accuracy **94.17%**（565/600，0 错误），
  答题 token 输入 459.4M（cache 命中 93.1%）/ 输出 5.32M，
  成本按官方 peak 价上限 $18.97、off-peak $9.48（实际跑程主要在 off-peak，账单预计 ≈ $10），
  在 ≤15 USD 预算内。原博客 raw-log 臂 85.7% / $4.73。

## 目的

复现《The bitter lesson for agent memory》的 DolphinBench raw-log 臂。
原方法：原始事件日志逐字入库（SQLite + FTS5），agent 用只读工具
（`log_describe` / `log_search` / `log_query`）自行检索与查 SQL，不做提取与摘要。

## 口径（与官方一致）

- 数据：`mem0ai/dolphinbench` 官方 release（`manifest.json` 逐文件 sha256 校验通过，
  harness 的 `read_release` 强校验）。3 persona × 200 tests = 600 tasks；
  历史：alex 5011 msgs / morgan 3400 / riley 5128（各约 500K user tokens）。
- Harness：`clavia-labs/agent-memory-benchmarks` 的 `benchmarks/dolphinbench/run_log.py`
  （tardigrade stock `log` 臂，pinned `593ca91`），系统 prompt 与工具原样。
- 工具：tardigrade 内置 `log` 库（`log_describe` / `log_search` / `log_query`，SQLite + FTS5 porter
  tokenizer，maxResults 30、query 只读 SQL 快照）+ DolphinBench mock MCP apps（stdio，
  按 test 注入工具清单与状态基线）。
- 入库：`--ingest-json` 模式逐字记录 `{seq, date, content}`，$0 LLM 成本
  （实测 3400–5128 msgs / persona，1.3–2.4 秒）。
- 评分：官方 `graders.mechanical.grade_tool_trace`（机械断言 + LLM judge 逐 criterion，
  全部通过才算 passed），`accuracy = passed / 600`；与博客同一份 `grade.py` 口径，评分规则零改动。

## 模型差异（与原博客不可直接比的原因）

|          | 原博客                            | 本次复现                                                                                                  |
| -------- | --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 答题模型 | GPT-5.6 Luna 等（reasoning high） | `deepseek-flash`（DeepSeek-V4.1-Flash-1214），thinking off                                                |
| 裁判模型 | Azure GPT-5.6 Sol（medium）       | `deepseek-flash`（同一模型，temperature 0）                                                               |
| 单价     | 各自价目                          | peak：输入 cache-miss $0.3/M、cache-hit $0.006/M、输出 $1.2/M；off-peak 减半（2026-12-24 抓取官方价目页） |

答题与裁判用同一模型（本仓可用模型只有 deepseek-flash），裁判偏宽松的风险不能排除；
数字只作「同 harness、不同模型」的对照，不构成对博客结论的复验。

## 本机最小改动（均不改评分规则）

1. `benchmarks/dolphinbench/log.ts`：provider 定义原硬编码 openai-responses / api.openai.com，
   改为 env 驱动（`MODEL_BASE_URL` / `MODEL_PROTOCOL=openai-chat-completions` / `MODEL_API_KEY`）；
   ingest 与 test 两处同改——base journal 持久化 model ref，两处不一致会被 host model policy 拒
   （实测撞过：`model openai/deepseek-flash is excluded`）。
   `--reasoning-effort none` 时不发 reasoning 参数（deepseek-flash thinking off）。
2. judge 经 env 切到 DeepSeek（`DOLPHINBENCH_JUDGE_BACKEND=openai` +
   `DOLPHINBENCH_JUDGE_ENDPOINT=https://api.deepseek.com/chat/completions` +
   `DOLPHINBENCH_JUDGE_KEY_ENV=DEEPSEEK_API_KEY`），零文件改动。
3. patched judge 加同一请求重试 2 次：deepseek-flash 偶发在 JSON 对象后带尾注，
   `_extract_json` 抛错 + `raise_on_judge_error=True` 会崩掉整个 run（实测崩过一次，
   resume 后无损失）；rubric 与 prompt 不变，只加传输鲁棒性。另加 judge token usage 打点用于计费。

以上改动只落在 /tmp 的克隆里，不入库；数据与轨迹也不入库。

## Dry-run（预算估算，2026-12-24）

alex 001/002 两 task：2/2 passed；单 task 18–26s、13–17 次模型调用、
输入 200–416K tokens（cache 命中 87–92%）、输出 3.4–4.9K；
按 peak 价单 task ≈ $0.013–0.018，外推 600 tasks 答题 ≈ $11 + judge < $1 ≈ $12 ≤ 15 USD。

## 结果（600/600，2026-12-25 01:11 UTC 完成）

|          | accuracy              | 输入 tokens | cache 命中 | 输出 tokens | 模型调用 |
| -------- | --------------------- | ----------- | ---------- | ----------- | -------- |
| alex     | 94.5%（189/200）      | —           | —          | —           | —        |
| morgan   | 93.5%（187/200）      | —           | —          | —           | —        |
| riley    | 94.5%（189/200）      | —           | —          | —           | —        |
| **合计** | **94.17%（565/600）** | 459,371,437 | 93.1%      | 5,320,089   | 0 错误   |

成本（按 token 实测 + 官方价目折算）：

| 口径          | 答题   | judge | 合计   |
| ------------- | ------ | ----- | ------ |
| peak 全价上限 | $18.51 | $0.46 | $18.97 |
| off-peak      | $9.25  | $0.23 | $9.48  |

实际跑程 UTC 00:05–01:12，其中 01:00–01:12（riley 尾部约 85 task）落 peak 段，
**实际账单预计 ≈ $10，≤ 15 USD 预算**（DeepSeek 按请求时刻的 peak/off-peak 计费，
精确账单以 API 后台为准）。

### 过程中的预算事件

217/600 时按 peak 全价外推 $17 > 15 USD，按 spec「超出先停」停跑一次；
核算发现当时仍在 off-peak（01:00 UTC 才进 peak，单价减半），立即重启，
剩余 383 个 task 基本在 off-peak 窗口内跑完，实际成本远低于保守外推。

### 与原博客对照

- 原博客 raw-log 臂：**85.7% / $4.73**（GPT-5.6 Luna，reasoning high，OpenAI 价）。
- 本次：**94.17% / ≈$10**（deepseek-flash，thinking off，DeepSeek 价，主要 off-peak）。
- accuracy 高 8.5pp、成本高约一倍；模型与 judge 均不同，且 raw-log 的 context 按需检索
  （cache 命中 93%），token 单价与计费时段对 cost 影响远大于臂本身，两行数字不可直接比。
- 方向性结论与博客一致：原始日志 + 自检索不做提取/摘要，在该 benchmark 上是强基线
  （博客口径里它同时优于 Mem0 70.7% / $96.21）。

## 限制

1. judge 是 deepseek-flash 非官方 Azure gpt-5.6-sol，且与答题同源模型，judge 偏差方向未知。
2. deepseek-flash thinking off 对比原文 reasoning high：本文数字不说明模型能力排序。
3. `field_llm_judge` 的 criterion 含长尾细节（计数、分项），非 thinking 模型偶发遗漏属预期；
   未做 per-check 失败归类（超出本单范围）。
4. 成本是估算不是账单；精确值以 DeepSeek API 后台为准。

## 下一步（是否接进本仓事件日志）

- 本仓 `bitter-3` 计划已实现同思路的 `raw_search` / `raw_read` / `raw_query`（对书 unit 的 FTS5 +
  只读 SQL），DolphinBench 结果支持这条路线作为强基线的判断。
- 若接事件日志：参考 tardigrade `log` 库三个工具的形状（describe 给 schema 与样本、search 走
  FTS5 带 porter tokenizer 与 maxResults 上限、query 跑只读 SQL 快照 + 逐行墙钟），以及
  「逐字入库、入库 $0、查询时按需拉取」的成本结构（93% cache 命中是成本可控的关键）。
- 是否值得再做一轮：与 shallow-2 / SAG 的同口径对照归 SAG2 单（spec 不做范围），本轮不下结论。
