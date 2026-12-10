# 任务：kick 开单健壮性

- 关联 spec：docs/specs/12-10T19-55-mutate-kick-ticket-robustness/spec.md

## 任务组 1：幂等键规范化

- [ ] 1.1 先写失败用例：中文 / 空格 / 冒号 / 超长 / 正常键生成的 `Idempotency-Key` 只含 ASCII 且 ≤ 200 字符
- [ ] 1.2 在拼键的唯一一处改成 `p-<projectId>:<sha256 前 16>`，统一 `mutation-ticket:` 前缀与 `idempotencyKeyOf`
- [ ] 1.3 确认 `findByDedupe` 仍按正文标记命中既有条目（加一条用例）

## 任务组 2：落后与每轮落结论

- [ ] 2.1 先写失败用例：连续 3 轮落后 → 开单（或追加）且正文含根因行
- [ ] 2.2 先写失败用例：第一轮 failed、第二轮 passed → 第一轮仍落结论
- [ ] 2.3 先写失败用例：两轮 failed 且存活集相同 → 一条条目 + 追加一行
- [ ] 2.4 `watch` 里每轮 `verdict !== "passed"` 即 `openTicket`；`behind` 分支先开单再返回
- [ ] 2.5 落后键独立前缀，不与 `survivors:` / `nocov:` / `dryrun:` 混用

## 交付前

- [ ] `bun run gates` 全绿
- [ ] 不动版本号，不动 stryker 配置
