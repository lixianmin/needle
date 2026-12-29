# 公开评测集：选型、许可、字段与建题口径

最后更新：2026-12-23（change `12-23T17-04-public-dataset-eval`）

人类 2026-12-23 口径：v0/v1（自建小书 / d2l-zh 大书）不再作为 benchmark 数据集，
仅保留为 deprecated 历史记录；后续评测只用公开集。本轮按「英文 2 个 + 中文 2 个」
选型并实跑试点：

| 角色     | 数据集          | 语言 | 许可                   | 本轮规模（抽样） | 状态     |
| -------- | --------------- | ---- | ---------------------- | ---------------- | -------- |
| 多跳证据 | HotpotQA        | 英   | CC BY-SA 4.0           | 20 / 7405 (val)  | 已实跑   |
| 中文阅读 | CMRC2018        | 中   | CC BY-SA 4.0           | 20 / 3219 (val)  | 已实跑   |
| 中文阅读 | DuReader_robust | 中   | Apache-2.0             | 20 / 1417 (dev)  | 已实跑   |
| 长 PDF   | MMLongBench-Doc | 英   | CC BY-NC 4.0（仅研究） | 20 / 1091        | 已实跑   |
| 备选多跳 | MultiHop-RAG    | 英   | ODC-BY 1.0             | 适配器 + 单测    | 本轮未评 |

> MMLongBench-Doc 虽由中文团队构建，但 1091 道题与 135 篇文档均为英文内容
> （本地核对：含汉字问题 0 道）；所以另外纳入 CMRC2018 与 DuReader_robust 两个真正的中文集，
> 保证英中各 2 个。MultiHop-RAG 适配器与夹具已完成，本轮为控制时间/预算未抽样实跑。

原始数据全部落在 `data/public-datasets/`（`data/` 已被 `.gitignore` 忽略），
只把 20 题/集的抽样题集与一小份合成夹具提交入库。MMLongBench-Doc 为 CC BY-NC 4.0，
入库的仅是 20 条研究用抽样题（含答案/证据页），不提交 PDF 原文；若仓转商业用途需移除该套题与报告数据。

## 1. 选型明细

### 1.1 HotpotQA（英文，多跳 + 句子级证据）

- 地址：<https://huggingface.co/datasets/hotpotqa/hotpot_qa>，数据集仓提交
  `1908d6afbbead072334abe2965f91bd2709910ab`；下载走 HF datasets-server
  `config=distractor&split=validation` 前 200 行（覆盖多次抽样；validation 共 7405 题）。
- 许可：**CC BY-SA 4.0**（可入库，需署名 + 相同方式共享）。
- 规模与字段：113k 题；每行 `id/question/answer/type/level/supporting_facts{title,sent_id}/context{title,sentences}`。
- 证据粒度：**句子级**（`supporting_facts` 给标题 + 句子下标，通常 2 个不同段落），
  同时带 10 段 distractor 上下文。本题按「一题一本书、10 段各一户 md」导入，
  `goldUnitIds` 指向两个支持段落的 unit；kind 全部记 `multi-hop`。
- 样例：`"Were Scott Derrickson and Ed Wood of the same nationality?"` → `"yes"`。
- 适配器：`scripts/eval/public/adapters.ts#hotpotToSamples`；夹具
  `scripts/eval/datasets/public/fixtures/hotpot-rows.json`。

### 1.2 CMRC2018（中文，抽取式阅读）

- 地址：<https://huggingface.co/datasets/hfl/cmrc2018>，提交
  `137f2c45a24275fb68f6961c4d357f46288886aa`；datasets-server validation 前 100 行抽 20 题。
- 许可：**CC BY-SA 4.0**。
- 规模与字段：约 2 万题（validation 3219）；`id/context/question/answers{text[], answer_start[]}`，
  Wikipedia 段落 + 人工标注答案 span。
- 证据粒度：原集是**段落级 + 答案字符 span**。适配器按 `。！？；` 断句（保留字符区间），
  把答题 passage 拆成逐句 md 语料（一题一本书），`goldUnitIds` 指向覆盖答案 span 的句子 unit。
  kind 统一记 `fact`。
- 样例：`"《战国无双3》是由哪两个公司合作开发的？"` → `"光荣和ω-force"`。
- 适配器：`zhQaToSamples(... "cmrc2018")`；夹具在单测内联构造。

### 1.3 DuReader_robust（中文，阅读 + 噪声改写）

- 地址：HF 数据集卡片 <https://huggingface.co/datasets/PaddlePaddle/dureader_robust>
  （提交 `10003b9e4d5e0afaff73fcf366f02d49880ec17a`）；实际数据包
  `https://bj.bcebos.com/paddlenlp/datasets/dureader_robust-data.tar.gz`，取 `dev.json`。
- 许可：**Apache-2.0**（数据包内附 License.pdf / README）。
- 规模与字段：dev 1417 题；`data[].paragraphs[].qas[]`，含
  `id/question/answers[{text, answer_start}]` 与 `context`。
- 证据粒度：段落 + 答案 span；`answer_start` 大量为 `-1`（实测 dev 首条即 -1），
  适配器先用 `answer_start` 校验，失败再按答案文本在 `context` 中查找，再映射到断句 unit。
- 特点：问题来自真实搜索日志，含口语/省略/错别字与改写，难度高于 CMRC2018，
  适合看「答案包含率」而不只看严格 EM。
- 适配器：`scripts/eval/public/adapters.ts#parseDuReaderRobust` + `zhQaToSamples`。

### 1.4 MMLongBench-Doc（英文，长 PDF 多页 + 页级证据）

- 地址：<https://huggingface.co/datasets/yubo2333/MMLongBench-Doc>，提交
  `2ff6aa9237fc777b6627dc57a486e9225ac5fb86`；代码仓
  <https://github.com/mayubo2333/MMLongBench-Doc> 为 Apache-2.0，数据集卡与 README
  明确数据许可为 **CC BY-NC 4.0（仅研究/非商业）**。
- 规模与字段：135 篇 PDF（平均 47.5 页、约 2.1 万 token）、1091 题；字段
  `doc_id/doc_type/question/answer/evidence_pages/evidence_sources/answer_format`。
  22.5% 为 Not answerable（本轮过滤，只取可答题）；33% 为跨页题。
- 证据粒度：**页级**（`evidence_pages` 如 `[19, 20]`）+ 来源类型
  （`Pure-text` / `Chart` / `Table` / `Generalized-text` 等）。
- 适配器：抽样过滤 `doc_id` 对应 PDF ≤ 12 MB（控制下载量），固定 seed 1 抽 20 题（18 个 PDF）。
  用现成的 `pdfjs-dist` 抽每页文本，按「一页一个 md 文件」导入（一文档一本书），
  一页一个 unit，`goldUnitIds` 即证据页对应的 unit；`goldPages` 保留原始页号用于页级指标。
  kind：单页 `fact`，多页 `multi-hop`。
- 局限：本仓检索/回答是纯文本链路，图表/图片证据题（如 "How many goblets appear in the figure"）
  抽不到答案；实跑出现 19/60 轮「没有检索到可用证据」的 error，详见评测报告。

### 1.5 备选：MultiHop-RAG（英文，跨文档新闻证据）

- 地址：<https://huggingface.co/datasets/yixuantt/MultiHopRAG>，提交
  `71ac0d0bd1f951d2d6b70311f7d2ae404e1ffa82`；许可 **ODC-BY 1.0**。
- 字段：2556 条 query（含 301 条 null_query），609 篇 corpus；每条 query 带
  `question_type/answer/evidence_list[{title,url,source,fact,...}]`，证据事实为句子/片段级，
  通常跨 2–4 篇文档。
- 状态：`multiHopRagToSamples` 适配器与单测已写好（整份 corpus 成一本书、按 `fact`
  文本匹配段落 unit），因本轮语言配比与预算未纳入抽样实跑；下一轮可直接扩到 40 题。

## 2. 对比表

| 维度            | HotpotQA                   | CMRC2018             | DuReader_robust             | MMLongBench-Doc                | MultiHop-RAG（备选）        |
| --------------- | -------------------------- | -------------------- | --------------------------- | ------------------------------ | --------------------------- |
| 语言            | 英                         | 中                   | 中                          | 英                             | 英                          |
| 许可            | CC BY-SA 4.0               | CC BY-SA 4.0         | Apache-2.0                  | CC BY-NC 4.0                   | ODC-BY 1.0                  |
| 能否入库标注    | 可（署名/同协议）          | 可（署名/同协议）    | 可                          | 仅非商业研究；不含原文         | 可（署名）                  |
| 题量 / 本轮抽样 | 7405 val / 20              | 3219 val / 20        | 1417 dev / 20               | 1091 / 20                      | 2556 / 0（适配器就绪）      |
| 原证据粒度      | 句子 + 支持段标题          | 段落 + 答案字符 span | 段落 + 答案 span（-1 常见） | 页级 + 证据来源类型            | 文档 + fact 句（跨 2–4 篇） |
| 映射后粒度      | 段落 unit（每段一 unit）   | 句子 unit            | 句子 unit                   | 页 unit（每页一 unit）         | 段落 unit（按 fact 匹配）   |
| 答案类型        | 短答案（yes/no/实体/年份） | 抽取式短答案         | 抽取式短答案                | Str/Int/Float/List             | 短答案                      |
| 多跳            | 是（多支持段）             | 否（单段）           | 否（单段）                  | 部分（33% 跨页）               | 是（跨文档）                |
| 负例            | 无                         | 无                   | 无                          | 22.5% Not answerable（已过滤） | 301 条 null_query           |
| 语料/题本形态   | 一题一本（10 段）          | 一题一本（逐句）     | 一题一本（逐句）            | 一文档一本（逐页）             | 全量 corpus 一本            |
| 适配器/夹具     | 有                         | 有                   | 有                          | 有                             | 有                          |

## 3. 复现与脚本

```bash
# 1) 下载原始数据到 data/public-datasets/（忽略目录；不把原文入库）
bun scripts/eval/public/download.ts --limit 20 --seed 1
# 只重下某一集：--skip-hotpot / --skip-multihop / --skip-mmlong / --skip-cmrc / --skip-dureader

# 2) 构建题集与语料：导入 dev 库、回填 goldUnitIds、更新 manifest
ENV=dev bun scripts/eval/public/build.ts

# 3) 离线单测（纯函数，不联网、不依赖 DB）
bun run test scripts/eval/public/adapters.test.ts

# 4) 试点实跑（缺省 dry-run，加 --go 才花钱）
ENV=dev bun scripts/eval/benchmark-ab.ts --suite public-hotpotqa \
  --arms SAG-1,shallow-2,bitter-3 --seed 1 --repeat 1 \
  --judge-model deepseek-v4-pro --price 0.002
ENV=dev bun scripts/eval/benchmark-ab.ts --suite public-hotpotqa \
  --arms SAG-1,shallow-2,bitter-3 --seed 1 --repeat 1 \
  --judge-model deepseek-v4-pro --price 0.002 --go

# 5) 补充指标（EM/F1、contains、页级召回/精准、gold 引用命中）
ENV=dev bun scripts/eval/public/score.ts \
  --suite public-mmlongdoc --run reports/benchmark/<时刻>
```

产物：题集在 `scripts/eval/datasets/public/<name>/questions.jsonl`（每行保留原集
`sourceRef`、`goldAnswers`，MMLong 另有 `goldPages`），manifest 是
`scripts/eval/datasets/benchmark/manifest.json` 的 `public-*` 条目；`v0`/`v1` 标了
`deprecated: true` 但保留文件与旧报告。

抽样规则：固定 seed 1、每集 20 题（HotpotQA 从 validation 前 200 行过滤「至少 2 个支持段」后抽；
CMRC 从 validation 前 100 行抽；DuReader 从 dev 1417 题过滤答案可定位后抽；
MMLong 从可答题且文档 ≤ 12 MB 的子集抽）。抽样过程的 `sourceRef` 与 id 可回溯原集行。

## 4. 可借鉴：公开集建题 / 标注口径与对自建集的修改建议

观察到的公开集共性做法：

1. **答案与证据分离且可机器校验**：每题同时有 gold 答案（短答案/EM 口径）与 gold 证据
   （句/段/页）。证据不是「参考答案文本」，而是可定位的坐标（标题+句号、字符 span、页号）。
2. **证据粒度分层**：HotpotQA 句子级 + 支持段标题；CMRC/DuReader 段落 + 字符 span；
   MMLongBench 页级 + 证据来源类型（正文/表格/图表）。粒度决定指标：句子级 recall 与页级 recall
   不能混在一起报。
3. **多跳题要求跨段/跨文档支持**：HotpotQA 强制两个不同 title 的 supporting facts；
   MultiHop-RAG 强制证据分布在 2–4 篇文档；MMLongBench 标出跨页题比例。
4. **负例 / 不可答题单列**：MMLongBench 22.5% Not answerable、MultiHop-RAG 有 null_query，
   评测时单独看「不乱编 + 承认不知道」，不与可答题混算准确率。
5. **可核命题化的 expects**：公开集答案多为短实体/数字/日期，归一化后可直接 EM/F1；
   我们 v0/v1 的 `expects` 是自由子串组，容易宽松也容易漏同义表达。应把 expects 改成
   「答案命题 + 同义组 + 归一化规则」并向短答案/可数字核验靠拢。
6. **类型与防泄漏**：公开集把 `type`（comparison/bridge/…）、难度级别、`answer_format`
   写进题面元数据，运行时只给 question，不给 gold 证据与答案；题集、答案、证据都不进入系统提示或检索上下文。
7. **来源可追**：每题带 `sourceRef`（原集 id / URL / 页码 / 句号），换库或重新导入能按锚点重算 gold。
8. **筛选与去重**：公开集明确排除无答案、坏 span、答案不在原文的题（本适配器同口径过滤）；
   题面去重、长度/难度分层在题集版本里固定记录。

对自建集的具体修改建议（生成器只服务现有 AI Agent 小书 `01M9FYRE36ETWBS3PXAPTM6H77`，
不再针对 d2l-zh）：

1. **题集 schema 向公开集靠拢**：每题至少含 `question`、`goldAnswers: string[]`、
   `goldEvidenceRefs[{kind: paragraph|sentence|page, sourcePath|page, start?, end?}]`、
   `answerFormat`、`kind`、`difficulty?`；`goldUnitIds` 由导入后按锚点解析生成，不手抄随机 id。
2. **expects 命题化**：把 v0/v1 的 expects 改为「归一化后可核命题」：数字/日期/专名给等价集合，
   句子题给必要谓词组合；并保留原文本用于人读。生成后跑自动校验：每条 expects 至少命中一个 gold 单元。
3. **证据粒度与指标分开**：事实/概念题标段级 gold，多跳题强制跨 ≥2 节/段，
   长文档题用页级 gold；报告分别列 unit recall 与 page recall，不混算。
4. **负例与难度分层**：每 20 题至少 2 道负例（书内确实没有答案），标注「不可答」；
   多跳/事实/概念/负例比例写进生成器配置与 manifest，按公开集习惯单列负例通过率。
5. **防泄漏与来源审计**：生成器只读小书 01M9... 的 unit 表，记录 `bookId/file_hash/unitSignature`
   与 `sourceRef`；gold 与答案不得注入聊天/检索请求；换书重导后按 `sourceRef` 重新解析 gold id。
6. **去重与人审**：生成后做归一化文本哈希 + 2-gram Jaccard≥0.8 疑似去重；抽样 20–40 题人工复核
   「答案在证据中、问题不歧义、证据唯一」；不合格题退回生成器而不是手工改 JSONL。
