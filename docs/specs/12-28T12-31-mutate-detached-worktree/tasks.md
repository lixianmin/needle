## 任务组 1：@needle/mutate 包内改造

- [ ] 1.1 `host.ts` 加 `WorktreePort` / `TreeReply`，`Host` 加必填 `worktree`；`GitPort` 加 `isAncestor`
- [ ] 1.2 新增待跑队列模块：`pendingKeyOf`、读写 KV JSON 数组、去重、`PENDING_MAX = 8`、过期条目丢弃
- [ ] 1.3 `kick.ts`：锁忙入队退 0；拿锁后按序补跑并出队；每轮在 `worktree.add(root, sha)` 建的 detached 树里跑，finally `worktree.remove`；删掉 main 前进续跑（`watch` 环 / `MAX_ROUNDS`）
- [ ] 1.4 报告与增量缓存跨树打通（主仓 `reports/`），`mutation.base.<project>` 写固定 sha
- [ ] 1.5 `index.ts` 导出新符号

## 任务组 2：本仓宿主与文档

- [ ] 2.1 `scripts/mutate-host.ts` 实现 `WorktreePort`（`git worktree add --detach` / `git worktree remove --force` + `prune`）与 `isAncestor`；`prepareTree` 改按传入的树路径
- [ ] 2.2 `docs/01.memory.md` 记一条：kick 改用独立 detached worktree + 待跑队列

## 交付前

- [ ] `bun run build:mutate` 通过
- [ ] `bun run gates` 全绿
