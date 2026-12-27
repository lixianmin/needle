## 任务组 1

- [ ] 1.1 确认 `SILICONFLOW_API_KEY` 存在（只查是否为空，不打印）；从 teacher fixtures 构造 2–3 query / 5–10 候选（含 1 组第二轮 evidence+previousScore）的回归集；临时脚本放 `/tmp`，用完删除。
- [ ] 1.2 用当前 main 的 `@needle/ai/node`（`EvidenceJudge`/`JevClassifier`，clientKind siliconflow、model Kev-4b）跑新 payload；用直接 POST 旧 payload 做对照；记录每次状态/错误/分数；预算 ≤12 次请求、< $0.05。
- [ ] 1.3 写 `docs/specs/12-27T10-44-sag-live-score-regression/report.md` 与 worklog：分数对照、max/mean/p95 abs diff、diff>0.05 条数、排序变化、结论、opencode 是否未测；确认输出不含 key。

## 交付前

- [ ] 报告/worklog 齐全且脱敏；未改产品代码与版本号；`bun run gates:fast` 绿。
