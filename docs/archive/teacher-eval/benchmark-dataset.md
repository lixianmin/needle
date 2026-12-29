# benchmark 大书数据集（v1）

> **DEPRECATED（2026-12-23）**：v0 / v1 自建题集不再用于 benchmark，仅保留作历史参考；评测改用公开集（见 `docs/benchmark-public-datasets.md`，以及试点报告 `docs/benchmark-results/2026-12-23-public-datasets-pilot.md`）。题集文件与历史结果不删除、sha256 不重算。

## 语料来源

- 书：《动手学深度学习》（`d2l-ai/d2l-zh`）。
- 仓库：`https://github.com/d2l-ai/d2l-zh`，commit `e6b18ccea71451a55fcd861d7b96fddf2587b09a`（2026-12-23 clone）。
- 许可：仓库代码 Apache-2.0；正文内容 CC BY-SA 4.0（按 spec 12-23T10-34-benchmark-large-book 记录）。
- 取用范围：`chapter_*` 目录下全部 `.md` 正文，排除 `*_origin.md`（英文原文，避免中英文重复语料）。共 140 个文件、约 2.1 MB 源文件。
- 原仓库与组装后的正文目录放在 `data/books-src/`（`data/` 已在 `.gitignore`，正文不入库）。

## 规模对比

| 项                 | 小书（v0 语料）              | 大书（v1 语料）                              |
| ------------------ | ---------------------------- | -------------------------------------------- |
| bookId             | `01M9FYRE36ETWBS3PXAPTM6H77` | `01MAGCA4VFESXT6P6WTFQCZDKC`                 |
| 类型               | pdf                          | md                                           |
| 标题（book.title） | 深入理解 AI Agent            | 使用Amazon EC2实例（导入器取到附录首篇标题） |
| 源文件 / 页数      | 1 / 326                      | 140 / 140                                    |
| 章节数             | 未计入                       | 842                                          |
| unit 数            | 3,325                        | 8,074                                        |
| unit 字符数        | 425,829                      | 1,372,633                                    |
| 相对小书           | 1.00×                        | 字符 3.23× / unit 2.43×                      |

`file_hash`（大书）：`417234c0cd2e81651c5148a9d7e5fad028d0977f9638bddadf513e071bf3ae3f`。
`file_hash`（小书）：`75255b99d51f39560d599e14bdb46e36f20a2ba434703789cdc6ff94044465b0`（导入未改动）。

## v1 题集

- 文件：`scripts/eval/datasets/benchmark/v1/questions.jsonl`（40 题），manifest 登记在 `scripts/eval/datasets/benchmark/manifest.json`；原 `current` 指向 `v1`，现已弃用并改为 `current: null`。
- 分层：
  - 事实 `fact`：18 题（45%）
  - 多跳 `multi-hop`：12 题（30%），每题 `goldUnitIds` 2–3 个，来自不同源文件（章/节）
  - 概念 `concept`：6 题（15%）
  - 负例 `negative`：4 题（10%），`answerable=false`、`mustCite=false`、`goldUnitIds=[]`
- 字段沿用 v0：`id/version/bookId/scope/kind/text/expects/answerType/answerable/mustCite/goldUnitIds/costBudget/source/sourceRef`。
- 构造口径：正例 `goldUnitIds` 全部指向导入后 `unit` 表的真实行（按 `source_path` + 正文锚点确定），`expects` 用 `|` 同义组，且每组按 `scripts/eval/rubric.ts` 的 `normalize`（NFKC、空白归一、小写）至少命中一个 gold 单元文本；负例为书中不存在的主题（Shor 算法代码、2026 世界杯赛程、红楼梦、红烧肉）。
- 校验：`scripts/eval/datasets/validate-benchmark.ts` 与 `scripts/eval/datasets/validate-benchmark.test.ts`。离线时只读 manifest / JSONL 检查字段、sha256、题数、分层、负例与多跳 gold 数量；`data/teacher_dev.db` 里确实有 v1 大书的 unit 时，再查 gold id 存在、归属同一本书、expects 命中与多跳跨节；无库或空库（别的测试在 `data/` 下建的空库）时跳过 gold 段，仍做离线校验。

## 复现

```bash
# 1. 拉取大书（仓库外/忽略目录）
git clone --depth 1 https://github.com/d2l-ai/d2l-zh.git data/books-src/d2l-zh

# 2. 组装正文目录：chapter_* 下 .md，排除英文 *_origin.md
mkdir -p data/books-src/d2l-zh-body
cp -R data/books-src/d2l-zh/chapter_* data/books-src/d2l-zh-body/
find data/books-src/d2l-zh-body -name '*_origin.md' -delete

# 3. 导入 dev 库（data/teacher_dev.db，新增一行 book，不动原有小书）
ENV=dev bun run import data/books-src/d2l-zh-body

# 4. 校验 v1 题集（dev 库有 v1 大书 unit 时含 gold 与 expects 命中检查）
bun scripts/eval/datasets/validate-benchmark.ts
bun run test scripts/eval/datasets/validate-benchmark.test.ts scripts/eval/benchmark.test.ts

# 5. 快档门禁
bun run gates:fast
```

重新导入同一份正文会按内容哈希认出已有书；若因换库得到新的 bookId / unit id，需同步更新 `v1/questions.jsonl` 的 `bookId` 与 `goldUnitIds`，并重算 manifest 的 `sha256`，再用校验器确认每条 expects 仍命中 gold。
