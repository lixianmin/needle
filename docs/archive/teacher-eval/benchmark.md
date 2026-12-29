# Benchmark 设计

本仓的评测目标：把「一项改动后哪里更好 / 哪里更差」变成可复现、可自动验收、可与基线对比的基准。本文只给设计，不实现，不改门禁，不改现有 `scripts/eval/*`。

现状依据：

- 工程门禁在 `gates.yaml`（`typecheck` / `lint` / `format` / `test`），只能判「坏没坏」。
- 题单在 `scripts/eval/retrieval-questions.json`（10 题，带 `expects` / `kind` / `bookId`）。
- 对照脚本按维度散落：`scripts/eval/retrieval-plan-ab.ts`、`quality-ab.ts`、`quality-blind.ts`、`format-ab.ts`、`format-blind.ts`、`judge-ab.ts`、`forced-search.ts`、`thinking-levels.ts`、`codemode-mode.ts`。已有的可复用纯模块在 `ab-report.ts`、`format-stats.ts`、`format-metrics.ts`、`format-retention.ts`、`external-annotation.ts`、`retrieval-plan-report.ts`。
- 结果落盘在 `reports/`（`.gitignore` 忽略），各脚本目录与 JSON 形状不一致。
- `docs/specs/12-10T16-52-eval-rubric/spec.md` 规定了确定性 rubric 的口径，但仓库里当前**没有** `scripts/eval/rubric.ts`（该单 `tasks.md` 也未勾）。本设计沿用其口径，不假设它已存在。

## 1. 评测对象与维度

被测对象是一条完整问答链路的可配置面：

- 对话模型与 `thinkingLevel`；
- 检索：`searchForChat`（`app/sag/search.ts`）、`core/ai/sag/`、评判器网关、`max_hops` / 计划；
- 工具与 agent loop：`app/chat/agent-loop.ts`、`app/chat/tools/`、codemode 模式、联网工具；
- 回答排版与渲染：`current` Markdown 容器与 `html` 自包含 HTML；
- 提示词、配置、索引与切片。

### 1.1 进自动分的维度

| 维度                 | 指标                                                                      | 来源 / 口径                                                                                                                                                          | 是否阻断               |
| -------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 硬闸                 | `error`、`invalidCitations`、`formatValid`                                | `error` 为空；引用必须全部来自本轮 evidence（`core/chat/citation.ts`，HTML 用同口径的 HTML 标记解析）；排版按对应解析器（`web/src/chat/format.tsx` / `html.ts`）合法 | 是                     |
| 回答覆盖             | `expectsHitRate`                                                          | `format-retention.ts` 的归一化子串命中率；`expects` 支持 `\|` 分隔同义组；每题阈值 0.6（沿用 `12-10T16-52-eval-rubric`）                                             | 是                     |
| 引用质量             | `citationDensity`、`evidenceUtilization`、`invalidCitations`              | 引用句数 / 总句数 ≥ 0.3；被引 evidence 数 / evidence 总数 ≥ 0.25；不在 evidence 里的引用数必须为 0（沿用 `12-10T16-52-eval-rubric`）                                 | 是                     |
| 检索召回             | `recall@8`、`invalidRetrieval`、`hops`                                    | 有 `goldUnitIds` 的题：`evidenceUnitIds` 命中 gold 的比例（按 top-8 口径，与 `ab-report.ts` 的 `OVERLAP_K = 8` 一致），阈值 ≥ 0.6；检索失败或超时单列                | 是（标了 gold 的题）   |
| 回答质量（自动代理） | `supportedClaims`、`claimAccuracy`、`knowledgePerSec`、`knowledgePerKTok` | 复用 `format-retention.ts` 与 `format-blind.ts` 的声明核验与密度公式；不依赖人的主观打分                                                                             | 否（观察）             |
| 延迟                 | `totalMs`、`firstByteMs`、`firstScreenMs`（首包 + renderMs）              | 每轮墙钟；`firstByteMs` 与 `renderMs` 口径沿用 `format-retention.ts` 的 `firstScreenMsOf`；只在空载机器上可比（见 §4.4）                                             | 是（仅空载条件成立时） |
| 成本                 | `promptTokens`、`completionTokens`、`reasoningTokens`、`totalTokens`      | 以 `promptTokens + completionTokens` 为「计费 token」；`reasoningTokens` 已包含在 completion 里，单列观察；单题默认预算 12000 token（沿用 rubric spec）              | 是                     |
| 稳定性               | 同题多轮的引用集合 Jaccard、指标方差                                      | 同一 `(题, 配置)` 重复 `repeat` 轮，计算引用集合 Jaccard 与关键指标的离散度；种子固定后可复现                                                                        | 否（观察）             |

### 1.2 需要评委的维度（自动跑但不进最小阻断集）

- **盲评三轴**：`factual` / `coverage` / `supported`，1–5 分；排版对照另加 `readability` / `richness` 两轴。口径复用 `scripts/eval/quality-blind.ts` 与 `format-blind.ts`。
- **声明溯源**：`scripts/eval/external-annotation.ts` 的 `book` / `external` / `other` / `noise` 句数，用于联网和外部资料对照。
- **评委要求**：
  - 评委模型不得等于被测模型；若配置相同，运行直接标记 `judgeSelf = true`，该轮不参与质量判定。
  - 材料只给「甲 / 乙」、问题、答案与引用段落，不含计划名、模型名、格式名或改动说明。
  - 甲乙顺序由固定种子决定（照 `quality-blind.ts` 的 `blindOrderOf` 口径），同一 `(seed, 题号, 轮次)` 可复现。
  - 评委 prompt 版本写进 manifest；评委失败轮记 `judgeFailed`，不静默按 0 分算。评委失败率 > 10% 时整次运行无效，不能当通过。
  - 统计沿用 `format-stats.ts`：Wilson 95% CI、配对差 bootstrap 95% CI、重采样 2000 次。

### 1.3 不进自动分的维度

- 真实用户长期记忆与主观偏好：需要人类实验，`format-retention.ts` 的 `immediateRecall` 只作为代理。
- 纯视觉审美：截图供人类复核（`scripts/shots.ts`），不进阻断分。
- 依赖外网且不稳定的搜索质量：只作对照报告，不单独阻断。
- 具体人民币金额：不内置价格表；需要金额时由命令行注入单价并写进 manifest，避免价格漂移。

## 2. 数据集

### 2.1 来源与分层

1. **现有 10 题**（`scripts/eval/retrieval-questions.json`）：转为统一格式；`expects` 改写成可机械命中的短句，同义用 `|` 分隔（该改写是 `12-10T16-52-eval-rubric` 任务 3.1，尚未完成）。
2. **书籍单元**：按 `app/dao/unit.ts` 的 `unit`（按书、章、页、正文），从已导入书籍抽题并标注 gold；每题必须能指出原文页码范围。
3. **真实会话日志**：从 `app/dao/chat.ts` 的 `chat` / `chat_message` 抽候选问题，只保留问题文本与作用域；必须脱敏、去除附件路径、按归一化文本去重，不能直接拿模型旧答案当 gold。
4. **负例**：书中没有答案的问题，验证不乱编引用与承认不知道。

分层配额（v1 起）：事实题 ≈ 50%、多跳题 ≈ 30%、概念题 ≈ 15%、负例 ≈ 5%；跨至少 2–3 本书。v0 可先只有一本书，但至少含 2 道负例。

### 2.2 字段形状与存放

建议路径（实现时新建）：

- 题集：`scripts/eval/datasets/benchmark/<version>/questions.jsonl`（一行一题）。
- 元数据：`scripts/eval/datasets/benchmark/manifest.json`，登记每个 version 的文件、`sha256`、创建日期、来源、是否当前基线可用。
- 版本号用不可变目录（`v0`、`v1`…）。一旦发布，旧版本不原地修改；改题必须发新版本并在 manifest 留旧版记录。

单题字段（JSONL 一行）：

```json
{
  "id": "v0-Q01",
  "version": "v0",
  "bookId": "01M8G9M4DZFG6VB4JVXZRRTR6K",
  "scope": { "kind": "book" },
  "kind": "fact",
  "text": "Agent 的核心循环包含哪几个步骤？",
  "expects": ["思考", "行动", "观察"],
  "answerType": "short",
  "answerable": true,
  "mustCite": true,
  "goldUnitIds": [],
  "costBudget": 12000,
  "source": "existing",
  "sourceRef": "scripts/eval/retrieval-questions.json#Q01"
}
```

字段口径：

- `kind`：`fact` / `multi-hop` / `concept` / `negative`。
- `expects`：数组，每项是归一化子串；同义组用 `|` 分隔（如 `未提及|没有提到|无法回答`）。
- `goldUnitIds`：可选，标注后用于 `recall@8`；需同时在该 version 的 manifest 记录语料指纹（`book.file_hash` 与 `app/dao/unit.ts` 的 `unitSignatureOf`），重导书导致 id 变化时发新题集版本。
- `answerable=false` 的负例题不要求 `mustCite`，但要求不产生 `invalidCitations`。
- `sourceRef` 只作溯源，运行时**不得**注入模型提示词。

### 2.3 规模与版本

- **v0（最小集）**：12 题 = 现有 10 题 + 2 道负例；一本书；用于把评分链路和基线跑通。
- **v1**：40 题，至少 2–3 本书，给 ≥80% 题标 `goldUnitIds`。
- **v2**：100 题以上，书籍单元与脱敏会话日志各占一部分，保持同一分层比例。

语料与模型配置的版本随运行一起记录：git `HEAD`、`book.file_hash`、`unitSignature`、`schema_version`、provider/model、检索配置、评委模型。题集版本、语料指纹或模型配置变化后，不能直接与旧基线比较。

### 2.4 扩充、去重与防泄漏

- 新题必须来源可追：`source` + `sourceRef`，且 `sourceRef` 不进入模型上下文。
- 去重：先用 `core/text/normalize.ts` 归一化 + 小写做精确哈希去重；再用 2-gram 集合比较，Jaccard ≥ 0.8 视为疑似重复，进人工复核队列。
- 防泄漏：
  - 题集与 gold 不放进系统提示、few-shot、工具描述或任何被测请求；
  - 评估器代码（`scripts/eval/`）不打包进服务端运行镜像；
  - 同一道题不能同时出现在开发对照和保留集；保留集只在基线更新或重大变更时跑；
  - 不把旧模型答案复制进 `expects`。

## 3. 评分口径与阈值

### 3.1 每轮确定性 rubric

沿用 `12-10T16-52-eval-rubric/spec.md` 的五项，并对齐本设计字段：

1. `hard-gate`（二值）：本轮无 `error`；`citedIds − evidenceUnitIds = ∅`；`formatValid = true`。
2. `citation-density`：`cited / sentences ≥ 0.3`（正文句子数与引用 id 口径分别用 `core/chat/sentence.ts` 与 `core/chat/citation.ts`）。
3. `expects-coverage`：`expectsHitRate ≥ 0.6`，归一化口径复用 `format-retention.ts` 的 `normalizeExpectText`（基于 `core/text/normalize.ts`），同义组用 `|`。
4. `evidence-utilization`：`cited / evidence ≥ 0.25`；无 evidence 时判失败并标明原因。
5. `cost`：`promptTokens + completionTokens ≤ costBudget`（缺省 12000，可按题覆盖）。
6. `retrieval-recall@8`（仅标了 `goldUnitIds` 的题）：`|evidence ∩ gold| / |gold| ≥ 0.6`。

总分：适用项通过数 / 适用项总数；硬闸失败直接记该轮不通过，不管其他项。退化输入（空答案、无引用、无 evidence）不抛错，记失败并带原因。

### 3.2 评委分

- 评委只看盲材料，输出固定 JSON（沿用 `quality-blind.ts` / `format-blind.ts` 的校验器）。
- 能自动算的分：
  - 三轴/五轴均值、胜 / 平 / 负；
  - 胜率差与配对差 95% bootstrap CI；
  - `claimAccuracy`、`supportedClaims`、`knowledgePerSec`、`knowledgePerKTok`。
- “有显著差异”沿用现有阈值：任一轴均值差 ≥ 0.5；胜率差再结合 bootstrap CI 不跨 0 判断。现有 `quality-blind.ts` 里的 `WIN_RATE_GAP_THRESHOLD = 60` 只用于旧脚本的简化结论，基准判定以 CI 口径为准，不混用。

### 3.3 阻断阈值（默认）

以下阈值是基准的默认值，写进代码常量并在报告里打印口径；不得跑完数据后临时改。需要变更阈值时，必须改代码并走一次评审。

| 项目                   | 阻断条件                                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 运行完整性             | 存在 `error`；或评委失败率 > 10%；或基线/数据集/模型配置不兼容（先判为不可比，退回修运行，不放过）                                 |
| 硬闸                   | 出现新的 `invalidCitations`；或硬闸失败轮数高于基线；或任何 `error` 轮                                                             |
| 覆盖与引用             | `expectsHitRate` 均值相对基线下降 > 0.05（绝对差）；或某题从基线通过变为 3 轮中至少 2 轮失败；或 `citationDensity` 均值下降 > 0.05 |
| 检索召回（有 gold 时） | 全题 `recall@8` 均值下降 > 0.05；或单题 `recall@8` 下降 > 0.15                                                                     |
| 成本                   | 每轮 `totalTokens` 均值高于基线 × 1.15；或单题越过 `costBudget` 的轮次增加                                                         |
| 延迟（仅空载可比时）   | `totalMs` 的 p50 或 p90 高于基线 × 1.20；机器非空载（见 §4.4）时只报告，不阻断                                                     |
| 评委质量（启用评委时） | 被改动涉及回答质量时：任一轴均值下降 ≥ 0.5，且配对胜率差 95% CI 上界 < 0（排除平局也要看）；否则只报告                             |

不进阻断的指标：稳定性 Jaccard、`knowledgePerSec` / `knowledgePerKTok`、外部资料采纳率、截图审美、单次绝对延迟（非空载时）。

## 4. 运行方式、落盘与基线

### 4.1 一次跑的命令

统一入口（实现时新增）`scripts/eval/benchmark.ts`：

```bash
# 1) 只看题单与调用量估算，不花钱、不调模型
ENV=dev bun scripts/eval/benchmark.ts --suite v0 --repeat 3 --seed 1

# 2) 真跑，并和基线比较
ENV=dev bun scripts/eval/benchmark.ts \
  --suite v0 --repeat 3 --seed 1 --go \
  --baseline scripts/eval/baselines/benchmark/v0.json
```

- 默认 dry-run（照现有 `--go` 约定）；`--go` 才调模型。
- `--repeat` 缺省 3，`--seed` 缺省 1；种子用于题序、甲乙顺序和 bootstrap 重采样。
- 入口固定 `ENV=dev` / `pro` 的配置来源；同一批对照只在一个环境跑。
- 一轮都开新会话（避免前一轮历史污染），开跑前只做一次 `syncBook`，不把建索引时间算进单轮延迟。
- 退出码：`0` 通过；`1` 触发阻断阈值；`2` 配置/依赖/不可比（缺 key、数据集或基线不兼容、环境不合格）。
- 预估与硬上限：dry-run 打印预计轮数、题数、模型调用数与 token 估算；`--go` 时默认总 token 硬上限 2,000,000（v0 首次实跑后按实测中位数的 3 倍校准并写进常量），超过即中止并写部分结果。另支持 `--max-tokens` 显式覆盖，`--price` 可选注入单价用于报告金额。

### 4.2 结果落盘

原始产物落在 `.gitignore` 已忽略的 `reports/benchmark/<东八区时刻>/`：

- `manifest.json`：git sha、是否 dirty、题集 version 与 `sha256`、语料指纹、schema version、provider/model、`thinkingLevel`、检索与评判器配置、评委模型/prompt 版本、seed、repeat、`uptime`、并发门禁数、空载判定、时间（东八区）、硬上限与设置。
- `turns.jsonl`：每轮问题 id、配置、`answer`、引用集合、evidence ids、`usage`、延迟字段、确定性 rubric 各项、`error`、评委结论与错误（有则写）。
- `summary.json`：每项指标均值/分位/CI、硬闸计数、rubric 通过率、逐题结果、与基线的配对差和阻断项列表。
- `report.md`：人读摘要（表格 + 结论 + 口径）。

不写 key、不写本地密钥路径、不把整段提示词里的敏感内容落盘。

### 4.3 基线选定与更新

- 基线文件：`scripts/eval/baselines/benchmark/v0.json`（实现时新增，入库的是**小摘要**，不是完整答案）。内容至少包含：题集 version + `sha256`、语料指纹、模型/检索/评委配置、seed、repeat、逐题聚合指标、全局聚合指标、生成它的 git sha 与运行日期。
- 选定：在当前 `main` 上跑一次全量通过后，由实现单落一份基线；之后只有人类确认基线更新或维护流程（新单）才替换。基线文件不随普通代码提交自动改。
- 更新条件：同一题集 version、同一模型/检索配置；本次运行没有阻断项；更新提交 message 写明对应 `reports/` 路径与运行 git sha。
- 不兼容处理：题集 hash、语料指纹、模型、检索配置、seed/repeat 任一项不一致，`--baseline` 直接以退出码 2 结束并说明哪项不一致；不允许拿不兼容基线硬比。

### 4.4 环境控制

延迟和成本容易被环境误判，规则固定：

- 跑前记录 `uptime` 与同仓并发门禁数；若机器负载 ≥ 4 或本仓有其它门禁在跑，manifest 标记 `env: busy`。
- `env: busy` 时延迟指标只报告、不阻断；要用于阻断必须在空载重跑。
- 每次运行的 git 状态必须干净（或 manifest 记录 dirty 并禁止更新基线）。
- 并发度为 1（一条基准独占运行），不与 `gates` / 其它 eval 并行（同 `docs/01.memory.md` 第 13、25、26、33 条）。

## 5. 与现有 `scripts/eval` 及门禁的关系

### 5.1 复用与替换

| 现有文件                                                                                                          | 关系                   | 说明                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `scripts/eval/retrieval-questions.json`                                                                           | 保留，作为 v0 来源     | v0 冻结后旧脚本仍可用；新基准读 `datasets/benchmark/`，不在旧文件上原地改                                                    |
| `scripts/eval/ab-report.ts`                                                                                       | 直接复用               | `distributionOf`、`overlapOf`、`thresholdOf`、`TIMEOUT_MS` 等统计与阈值常量                                                  |
| `scripts/eval/format-stats.ts`                                                                                    | 直接复用               | Wilson CI、bootstrap CI、配对差、分位、Cohen kappa                                                                           |
| `scripts/eval/quality-blind.ts`                                                                                   | 复用纯逻辑             | 盲评材料、甲乙随机、硬闸、prompt 解析与汇总口径                                                                              |
| `scripts/eval/format-blind.ts`                                                                                    | 复用纯逻辑             | 五轴盲评、原子声明核验、`claimAccuracy`                                                                                      |
| `scripts/eval/format-metrics.ts` / `format-retention.ts`                                                          | 复用纯逻辑             | 格式合法、客观代理、`expectsHitRate`、密度与首屏                                                                             |
| `scripts/eval/external-annotation.ts`                                                                             | 复用纯逻辑             | 外部资料与噪声分档                                                                                                           |
| `scripts/eval/retrieval-plan-report.ts`                                                                           | 复用形状与汇总         | `TurnMetrics` / 分位统计；新 runner 的采集适配到同一形状                                                                     |
| `scripts/eval/quality-ab.ts`                                                                                      | 抽采集器，不整脚本复用 | 现在是多轴总入口；把可独立调用的采集部分抽成 benchmark runner 的依赖，旧入口保留                                             |
| `scripts/eval/retrieval-plan-ab.ts`、`forced-search.ts`、`thinking-levels.ts`、`codemode-mode.ts`、`format-ab.ts` | 保留为专项实验脚本     | 它们回答「某个轴该不该改」；benchmark 回答「改完是否退化」。专项脚本先保留，benchmark 只消费其中纯模块与采集能力，不批量重写 |
| `scripts/eval/judge-ab.ts`                                                                                        | 保留为网关标定工具     | 它标定证据评判器阈值，不属于常规质量基准                                                                                     |
| 各脚本散落的 `reports/<轴>/` 输出与自写表格                                                                       | 由统一基准替代         | 新基准固定写 `reports/benchmark/`，统一 `manifest/turns/summary/report`                                                      |

补充：`scripts/eval/rubric.ts` 目前不存在。最小实现单应首先按 `12-10T16-52-eval-rubric` 的口径补出它，benchmark runner 直接调用它，不另写一套。

### 5.2 不进 `gates.yaml`

建议**不进**工程门禁，理由：

1. 需要真实模型与评判器 key（`res/config/secrets.local.yml` / 网关），CI 与本地未必有；
2. 花钱且耗时，`quality-ab` 默认就要先打印估算、加 `--go` 才跑；
3. 有随机性与延迟噪声，会制造假红；门禁要求确定性；
4. 现有 `gates.yaml` 全档已要几分钟，评测应作为按需层。

替代流程：把它做成独立的按需检查。改动触及以下路径时，评审/合并前应人工触发一次 `benchmark --go` 并把 `reports/benchmark/<时间戳>/summary.json` 路径贴进 worklog：

- `app/chat/**`、`app/sag/**`、`core/ai/**`、`core/chat/citation.ts`、`core/chat/sentence.ts`、`web/src/chat/**`、提示词与工具描述、`res/config/*` 中的模型/检索段。

不触发的情况：纯文档、纯重构且无行为变化的改动不要求跑。

### 5.3 成本上限

- dry-run 必看；没有 `--go` 不花钱。
- 单次运行 token 硬上限见 §4.1；超限即中止。
- v0 目标单次 ≤ 12 题 × 3 轮 + 可选盲评，按「先确定性、后评委」两层跑；评委只在质量相关改动开启，避免每次都多一轮模型调用。
- 报表记录 token 用量，不内置价格；需要金额时由 `--price` 注入。

## 6. 落地路线与最小可落地第一步

### 6.1 最小可落地第一步（实现单直接照此开工）

只做确定性基准，不接评委、不改 `quality-ab.ts` / `format-ab.ts` 等旧脚本：

- **题集**：新建 `scripts/eval/datasets/benchmark/v0/questions.jsonl`（12 题：现有 10 题 + 2 道负例），`scripts/eval/datasets/benchmark/manifest.json` 记录 v0 与 `sha256`；把 10 题的 `expects` 改成可机械命中的短句（同义组用 `|`）。
- **评分模块**：新增 `scripts/eval/rubric.ts` 与对应单测，按 `12-10T16-52-eval-rubric` 的 `normalize` / `expectsHitRate` / `rubricOf` 口径；引用解析复用 `core/chat/citation.ts`，句子切分复用 `core/chat/sentence.ts`。
- **运行入口**：新增 `scripts/eval/benchmark.ts`，参数为 `--suite v0 --repeat 3 --seed 1 [--go] [--baseline <json>]`：
  - dry-run 打印题数、轮数与调用量估算后退出；
  - `--go` 用现有 `app/chat/agent-loop.ts` 路径每题跑完整问答，采集 `turns.jsonl` 与 `summary.json`；
  - 落盘 `reports/benchmark/<东八区时刻>/`，写齐 §4.2 的 manifest；
  - 首版只算：硬闸、`expects-coverage`、`citation-density`、`evidence-utilization`、`cost`、`totalMs`、token、逐题通过与否；
  - 未标 `goldUnitIds` 的 v0 不计算 `recall@8`（字段保留，v1 启用）。
- **落盘形状**：`manifest.json` / `turns.jsonl` / `summary.json` / `report.md`，字段固定如 §4.2。
- **基线**：新增 `scripts/eval/baselines/benchmark/v0.json` 小摘要文件；首次由人类确认的 `--go` 真跑产物写入，之后按 §4.3 更新。
- **判定阈值（首版）**：
  - 阻断：新出现 `error` / `invalidCitations`；硬闸失败数 > 基线；`expectsHitRate` 均值下降 > 0.05；或任一题从通过变为 3 轮中 ≥2 轮失败；`citationDensity` 均值下降 > 0.05；`totalTokens` 均值 > 基线 × 1.15；空载条件下 `totalMs` p50/p90 > 基线 × 1.20。
  - 只报告不阻断：非空载的延迟、单轮耗时绝对值、稳定性 Jaccard、token 明细。
  - 退出码 `0/1/2` 按 §4.1。
- **验收**：纯函数单测覆盖正例/反例/退化输入；dry-run 不联网、不发请求；人类确认后 `--go` 真跑一次并把 `reports/benchmark/.../summary.json` 路径与阻断结果写进实现单 worklog；`bun run gates:fast` 通过。
- **不做**：不改 `gates.yaml`，不改旧 eval 脚本，不接盲评，不改 `package.json` version，不新增依赖。

### 6.2 第二步：接入评委与扩题

- 给 `scripts/eval/benchmark.ts` 加 `--judge` 开关：复用 `quality-blind.ts` / `format-blind.ts` 的盲评与硬闸，校验评委模型 ≠ 被测模型，记录评委失败率。
- 题集 `v1`：40 题、至少 2–3 本书、≥80% 标 `goldUnitIds`；`recall@8` 进入阻断。
- 用 `--repeat 3 --seed 1` 固定复现；基线更新走人工确认。
- 交付验收：同一命令能同时出确定性分与盲评五轴/三轴；阻断项只按 §3.3；新增/变更题集有 manifest 与 hash。

### 6.3 第三步：扩题与接入流程

- 题集 `v2`：100+ 题，书籍单元与脱敏会话日志各占一部分；补去重与防泄漏检查脚本/单测（校验题集不进提示词）。
- 在评审/合并流程里加按路径触发规则：触及 §5.2 路径时要求贴出基准 report 路径；其它改动不强制。
- 成本与稳定性：按实测校准 token 上限与 repeat 轮次，记录问题/波动；是否让特定维度（如 `html` 格式、联网）在独立 suite 上常跑，由人类决定，不自动进门禁。
- 每步都保持基准运行独立于 `gates.yaml`，不把网络依赖引入工程门禁。
