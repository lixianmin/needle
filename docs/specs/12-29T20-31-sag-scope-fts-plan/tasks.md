## 任务组 1

- [ ] 1.1 复现（红）：计划断言 `=M3` + 规模基准（合成库）现状写法慢
- [ ] 1.2 修复：allowed 过滤改 `c.document_id IN (json_each)`，store 加 `documentIdsOf`
- [ ] 1.3 证明（绿）：结果集逐 id 相等、计划无 `=M3`、基准回落 ~2ms 档并写进 worklog

## 交付前

- [ ] `bun run build:ai`、`bun run gates` 全绿
