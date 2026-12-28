# worklog：12-28T12-31-mutate-detached-worktree--1

## 本轮做了什么

- `packages/mutate/src/host.ts`：新增 `TreeReply<T>` / `WorktreePort`（`add(root, sha)` / `remove(root, path)`），
  `Host` 增加必填 `worktree: WorktreePort`，`GitPort` 增加 `isAncestor(root, ancestor, descendant)`；
  `prepareTree` 语义改成收新建变异树路径。
- 新增 `packages/mutate/src/pending.ts`：KV 待跑队列 `mutation.pending.<project>`（`pendingKeyOf`）；
  读写 JSON 字符串数组、FIFO、去重、`PENDING_MAX = 8`（超出丢最旧并上报 dropped）、过期判断由调度侧做。
- `packages/mutate/src/kick.ts`：
  - 锁忙时 `kickMain` 读主树 HEAD，非空且不是基线就入队并退 0（重复入队跳过，队列满记日志）。
  - 拿到锁后 `runKick` 先按 FIFO 合并待跑队列与当前 HEAD 补跑；`revParse` 为空或
    `isAncestor(root, sha, base)` 的队列条目直接丢弃；每跑完 / 丢弃一个就出队，跑动期间新入队的也继续跑，
    队列清空后才返回让 `kickMain` 的 finally 释放锁。
  - `runRound` 按固定 sha 调 `worktree.add(root, sha)` 建 detached 树；配置 `readStrykerConfigs`、
    `changedFiles`、`prepareTree`、stryker cwd 全用这棵树；`finally` 必调 `worktree.remove(root, tree)`。
  - 删除 `watch()` 续跑环与 `MAX_ROUNDS` 用途；主树前进不再自动重跑，`mutation.base.<project>`
    只在通过时写本轮固定 sha。
- `packages/mutate/src/index.ts`：导出 `WorktreePort` / `TreeReply`（随 `host.js` 全量导出）、
  `pendingKeyOf` / `PENDING_MAX` / `PENDING_KEY`；移除 `WatchDeps` 导出。
- `scripts/mutate-host.ts`：`gitPort` 实现 `isAncestor`（`git merge-base --is-ancestor`）；
  新增 `worktreePort`（`<git-common-dir>/needle-mutation/<短 sha>-<随机>` 建树，`worktree add --detach`；
  删除用 `worktree remove --force` + `worktree prune`，树已不在也 prune 并算成功）；`makeHost` 挂上
  `worktree`；`prepareTree` 仍用 `prepareExampleDeps(root)`，现在收到的是变异树路径。
- `packages/mutate/dist`：由 `bun run build:mutate` 重建（含新增 `pending.js` / `.d.ts` 与更新的
  `host` / `kick` / `index` 声明与实现）。
- 测试：新增 `packages/mutate/test/pending.test.ts` 与 `worktree-kick.test.ts`，覆盖锁忙入队退 0、
  FIFO 补跑与出队、过期 sha 丢弃、每轮必删树（含失败）、主树前进不重跑、通过才写固定 sha、
  配置 / `changedFiles` / 战场全在变异树、报告与增量缓存落主仓；`test/mutate-host.test.ts` 补
  `isAncestor` 与 `worktreePort` 的 add/remove/幂等/失败回执；其余测试的 `Host` 夹具补必填口子并
  删除旧 `watch` 续跑用例。

## 关键判断与理由

- **报告与增量缓存跨树选「树内 `reports` 软链到主仓 `root/reports`」**：在 `runRound` 建树后、
  mutate 前把 `<tree>/reports` 指向 `<root>/reports`，删树前先摘软链。这样 stryker 的
  `jsonReporter` / `htmlReporter` / `incrementalFile`（配置里都是相对 `reports/...`）无需改配置，
  读写都直接命中主仓 `reports/`，`reports/stryker-incremental.*.json` 自然跨轮复用，删树不会带走产物。
  没选「跑前拷入、跑后拷回」：多份配置与失败轮都要额外同步，漏一份就静默丢缓存。
- **配置从变异树读**：固定 sha 的轮次必须用那个 sha 的 `stryker*.conf.json`，主树可能已经前进；
  `kickMain` 不再提前从主树读配置，`runRound` 在树里读并算 `mergedScope`（只在测试注入
  `patterns` / `breaking` 时走覆盖）。
- **队列出队用读-改-写**：看护持锁期间别的 kick 仍会因锁忙入队，不能用本地快照整份覆盖 KV；
  每次出队或丢弃都重新读当前数组再写。跑完当前项后再查一次队列，直到清空才释放锁。
- **过期条目只在队列侧丢弃**：当前 HEAD 即使等于基线也照旧跑一轮（老行为是空转通过），
  避免改变手动 kick 的语义；队列里被基线覆盖或对象不存在的 sha 才直接丢。
- **`worktree.remove` 幂等**：`existsSync(path)` 为假时只跑 `worktree prune` 并算成功，清扫
  手工删目录留下的元数据；add/remove 全程返回回执不抛，符合 `WorktreePort` 契约。
- **不在本仓 `worktree` 路径上加特殊分支**：仓内 `prepareTree` 沿用 `prepareExampleDeps`，
  它本来就接参数；现在由 `runRound` 传变异树路径，示例 app 依赖会装在树里随树销毁，主树不留产物。

## 给 foreman（d8c3f717）与 teacher（da9cba90）的补口要点

- `Host.worktree` 必填；`GitPort.isAncestor` 必填，不补编译不过，不允许静默回落主树。
- `WorktreePort.add(root, sha)`：建议路径放在 `<git-common-dir>/needle-mutation/<短 sha>-<随机>` 或
  仓库外 / 忽略目录，绝不能等于主 worktree；执行 `git worktree add --detach <path> <sha>`，
  失败返回 `{ ok: false, reason }`，不要抛。
- `WorktreePort.remove(root, path)`：执行 `git worktree remove --force <path>` 再
  `git worktree prune`；树已不存在也算成功（只做 prune）；失败返回 reason，不要抛。
- `GitPort.isAncestor(root, ancestor, descendant)`：可用
  `git merge-base --is-ancestor <ancestor> <descendant>`，退出码 0 为 true，非 0 或读不出来为 false。
- `prepareTree(treePath)` 现在收到的是新建的 detached 变异树路径：foreman 的插件依赖安装要按这个
  参数装进树里（不要再假设是主 worktree 根），失败照旧抛。
- 报告与增量缓存由包里的 `reports` 软链统一接到主仓 `root/reports/`，宿主无须再拷贝；stryker 配置
  里的 `inPlace` / `incrementalFile` / `reporter` 都不用改。
- 测试夹具里的假 `Host` 都要补 `worktree: new WorktreePort(...)` 与 `git.isAncestor`。

## 没做成的事与原因

- `docs/01.memory.md` 的决策条目**未写入**：`edit` 命中受保护路径闸拒绝（worker 不许写 memory 类文件）。
  待编排者 / 人类补记，建议文案：

  > **2026-12-28 `@needle/mutate` 看护（kick）改在固定 sha 的独立 detached worktree 里跑，锁忙时把主树
  > HEAD 记进 KV 待跑队列 `mutation.pending.<project>`（FIFO、去重、上限 8、过期丢弃），拿到锁后按序
  > 补跑并出队；`Host` 新增必填 `worktree: WorktreePort`（add/remove）与 `GitPort.isAncestor`，
  > `prepareTree` 收到新建变异树路径；报告与增量缓存用树内 `reports` 软链到主仓 `reports/` 跨轮共享；
  > 删掉 main 前进自动续跑（watch 环 / `MAX_ROUNDS`），下一个 sha 由它自己的 kick 入队。**

- 没有真跑变异轮（worker 不许跑 `mutate*` / `stryker`），由 `merge` 的 kick 轮验证。

## 门禁与测试结果

| 命令                                                                                           | 退出码 | 结果                                                                                                                     |
| ---------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------ |
| `bun run test packages/mutate/test test/mutate-host.test.ts`（新用例 + 全包）                  | 0      | 472 pass / 0 fail（1121 expect，23 files）                                                                               |
| `bun run test packages/mutate/test/worktree-kick.test.ts packages/mutate/test/pending.test.ts` | 0      | 29 pass / 0 fail（117 expect，2 files）                                                                                  |
| `bun run build:mutate`                                                                         | 0      | 重建 `packages/mutate/dist`（新增 `pending.*`，更新 `host` / `kick` / `index`）                                          |
| `bun run lint`                                                                                 | 0      | 0 error 0 warning                                                                                                        |
| `bun run gates:fast`                                                                           | 0      | 1540 pass / 0 fail（4132 expect，109 files）                                                                             |
| `bun run gates`（全档）                                                                        | 0      | 1543 pass / 0 fail；行覆盖 ai 98.92 / got 94.81 / honox 98.89 / logo 95.93 / mutate 90.73 / shell 91.43；`node smoke ok` |

交付 `HEAD` 短 sha：见 worktree 根的 `.delivered`。

## nit

- 无上一轮评审 nit。
