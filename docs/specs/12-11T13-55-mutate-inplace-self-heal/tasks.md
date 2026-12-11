# 任务：mutate in-place 启动前自愈

- 关联 spec：docs/specs/12-11T13-55-mutate-inplace-self-heal/spec.md

## 任务组 1：检测与还原

- [ ] 1.1 先读实际 stryker 产物，确认污染标记与 backup 目录结构，把结论写进注释
- [ ] 1.2 先写失败用例：污染文件 + 同名备份 → 还原成备份内容
- [ ] 1.3 先写失败用例：污染 + 无备份 → 文件不动，产出「需人工核对」清单
- [ ] 1.4 先写失败用例：干净树 + 有备份 → 不写任何文件
- [ ] 1.5 实现纯判定函数 + 注入式文件 IO；接进 `kickMain`（主 worktree 判定与锁之后、`runRound` 之前）

## 任务组 2：日志与验收

- [ ] 2.1 三支各一行 `kick.log`（已还原 N 个 / 无备份需人工核对 / 无需还原）
- [ ] 2.2 手工复现一次：造污染 → 跑 kick → 确认 `git status` 干净
- [ ] 2.3 全程不调 `git checkout` / `git restore`（评审重点）

## 交付前

- [ ] `bun run gates` 全绿
- [ ] 不动版本号、stryker 配置、foreman、guard 信号路径
