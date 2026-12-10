# 任务：幂等键与正文绑定

- 关联 spec：docs/specs/12-10T20-35-mutate-idempotency-terminal-reuse/spec.md

## 任务组 1：幂等键带正文成分

- [ ] 1.1 先写失败用例：同去重键、正文不同（changeId 不同）→ 键不同；正文相同 → 键相同
- [ ] 1.2 键的输入加入正文摘要，仍只含 ASCII、≤200，形态 `p-<前缀>:<hex>`
- [ ] 1.3 确认 `findByDedupe` 去重不受影响（body 标记仍是唯一查询口径）

## 任务组 2：422 兜底与孤儿目录

- [ ] 2.1 先写失败用例：`createLedger` 返回 422 → 不残留孤儿 spec 目录，`step=ledger` 且原因含 422
- [ ] 2.2 调整顺序（先建台账再写文件）或失败回滚，二选一并写明边界
- [ ] 2.3 先写失败用例：首单已关闭（`seenKey` 查不到）→ 新请求换键，不再 422
- [ ] 2.4 `kick.log` 与摘要把 422 与「连不上」分开写

## 交付前

- [ ] `bun run gates` 全绿
- [ ] 不动版本号、stryker 配置、foreman
