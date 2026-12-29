# teacher 评测脚手架与报告（归档副本）

- 来源：`/Users/xmli/me/code/teacher`，HEAD `e4700afe`（2026-12-29 复制）。
- 内容：
  - `benchmark-results/`：评测报告（`docs/benchmark-results/` 原样拷贝）。
  - `benchmark-dataset.md`、`benchmark-public-datasets.md`、`benchmark.md`：数据集口径与 benchmark 设计。
  - `scripts/eval/`：评测脚手架（`scripts/eval/` 原样拷贝，含 `datasets/` 题集与 fixture、`baselines/`）。
- **不可在本仓直接运行**：脚本 import 指向 teacher 的 `app/`、`core/`、`web/`（如 `../../app/sag/search.ts`），
  原始运行产物（`reports/benchmark/`、`reports/sag2/`）与 `data/` 索引不在副本内。
  将来在 needle 复跑前需要先适配这些依赖或恢复对应数据。
- 本目录不参与本仓门禁：`eslint.config.js` ignore 了 `docs/archive/teacher-eval/**`，
  `bunfig.toml` 的 `[test].pathIgnorePatterns` 忽略了这里的 `*.test.ts`。

## 臂名对照

| 现名 | 旧名 | 含义 |
| --- | --- | --- |
| SAG-1 | deep1 | 多轮扩展检索（原 `12-25` 起的 SAG2/SAG Wiki 剪裁协议另名 `sag2`） |
| shallow-2 | shallow2 | 生产默认：连续 2 次单轮检索 + 排除已判片段（24 候选/次） |
| Bitter-3 | raw1 | 《The Bitter Lesson for Agent Memory》raw-log 臂 |
