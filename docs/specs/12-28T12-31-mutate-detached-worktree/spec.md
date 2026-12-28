<!-- change-id: 12-28T12-31-mutate-detached-worktree created: 2026-12-28T12:31:00+08:00 -->

# 12-28T12-31-mutate-detached-worktree

## 需求
`@needle/mutate` 的变异看护（kick）不再在主 worktree 里跑，也不在主分支前进时续跑重做。
每轮按固定 sha 在独立 detached git worktree 里跑；锁忙时记录待跑 sha，锁释放后按序补跑。
foreman（d8c3f717）与 teacher（da9cba90）共用本包，接口契约由本单定；改完 build，消费方走 dist。

## 现状
- `packages/mutate/src/kick.ts`：`kickMain` 自守 `git.isMainWorktree`，`runRound` 直接在 `host.root`（主 worktree）上跑 stryker；`watch()` 在 `host.git.head(root)` 前进时自动续跑最多 `MAX_ROUNDS`（3）轮。
- 锁忙时 `kickMain` 直接记一行并退 0，长跑期间 merge 落地的 sha 没有任何一轮变异。
- needle 的 stryker 配置 `inPlace: true`（TS 7 无 `ts.parseConfigFileTextToJson`，沙盒预处理崩），主 worktree 会被源文件改写；foreman 侧配置 `inPlace: false`，不动它。
- `Host` 目前只有只读 git 口子（`GitPort`）与 `prepareTree(worktreePath)`；没有建 / 删 worktree 的口子。

## 范围
- `packages/mutate/src/kick.ts`、`packages/mutate/src/host.ts`、`packages/mutate/src/run.ts`、`packages/mutate/src/index.ts` 及新增的待跑队列模块（如 `pending.ts`）。
- `scripts/mutate-host.ts`（本仓宿主实现新口子）。
- 相关测试与 `docs/01.memory.md` 一条决策记录。
- 不改各消费仓的 `stryker*.conf.json`（foreman / teacher 的 `inPlace: false` 保持；needle 的 `inPlace: true` 保持，改由独立 worktree 隔离）。
- 不改 `mutateMain`（手动 / worker 面 CLI 仍在当前树跑，只拿单槽锁）。

## 接口契约（@needle/mutate 对外）

### 1. Host 新增 `worktree: WorktreePort`（必填）

```ts
export type TreeReply<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

export class WorktreePort {
  public constructor(options: {
    /** 在 root 仓建一棵 detached worktree 检出 sha；返回这棵树的绝对路径。失败落 reason，不抛。 */
    readonly add: (root: string, sha: string) => TreeReply<string>;
    /** 删掉 add 建出的那棵树；幂等（树已不在也算成功）。失败落 reason，不抛。 */
    readonly remove: (root: string, path: string) => TreeReply<void>;
  });
  public add(root: string, sha: string): TreeReply<string>;
  public remove(root: string, path: string): TreeReply<void>;
}
```

- 路径：由宿主决定（建议在仓库外或忽略目录，如 `<common-dir>/needle-mutation/<短 sha>-<stamp>`），不得等于主 worktree。
- `Host.worktree` 必填；消费方 host 不提供就编译失败，不允许静默回落到主树。

### 2. `GitPort` 新增 `isAncestor(root, ancestor, descendant): boolean`
- 用于跳过已被基线与已通过轮覆盖的待跑 sha；读不出来返回 `false`。

### 3. `Host.prepareTree?(worktreePath)` 语义变更
- 在新建的 worktree 路径上调用（不再传主 worktree 根）。foreman 在这里装插件依赖；needle 不需要就缺省不传。

### 4. KV 待跑队列
- 键：`mutation.pending.<project>`，值为 JSON 字符串数组（sha，FIFO，去重，上限 `PENDING_MAX = 8`，超出丢最旧并记一行日志）；由包内 `pendingKeyOf(project)` 导出。
- 基线键不变：`mutation.base.<project>`，仍只在通过轮写，写入值是这一轮跑的**固定 sha**。
- 锁忙时：`kickMain` 读 `host.git.head(root)`，非空且不是基线 / 已在队列里就追加进待跑队列，记一行，退 0。
- 拿到锁后：先跑主树当前 sha（若待跑队列非空则合并：FIFO 跑完队列再跑当前 sha，或当前 sha 已在队列则只跑队列），每跑完一个就出队；`revParse` 为空或 `base` 是它的后代（`isAncestor(root, sha, base)`）的条目直接丢弃。队列清空后再释放锁。

### 5. 每轮执行
- 轮次的 sha 在建树前固定：`sha = 入队/调度时读到的主树 HEAD`；`worktree.add(root, sha)` 得到 `tree`。
- 配置读取（`readStrykerConfigs`）从 `tree` 读；stryker 在 `tree` 里以它为 cwd 跑；`changedFiles` 也用 `tree` 根算。
- `finally` 必调 `worktree.remove(root, tree)`（即使建树后跑失败）。
- 报告仍落到主仓 `root/reports/<stamp>/`、`reports/mutation/`（消费方按它找产物），增量缓存 `reports/stryker-incremental.*.json` 继续跨轮复用（实现可选：把树里的 `reports` 指到主仓，或在跑前拷入、跑后拷回；在 worklog 写清选哪种）。
- main 前进不再重跑：删除 `watch()` 的续跑环与 `MAX_ROUNDS` 用途（落后单 `lag:` 逻辑可随之删除或保留但不触发）；merge 落地的下一个 sha 由它自己的 kick 入队。

## 验收
1. 新增单测（用假 `WorktreePort` / 假 git）覆盖：锁忙入队并退 0；拿锁后按序补跑并出队；过期 sha 丢弃；跑完必调 `remove`；主树前进不重跑；通过才写 `mutation.base.<project> = 本轮 sha`。
2. `bun run build:mutate` 通过，`packages/mutate/dist` 含新导出。
3. `bun run gates` 全绿；`bun run lint` 0 error 0 warning。
4. worklog 写清报告 / 增量缓存如何跨树打通，以及 foreman / teacher 需要补的 `WorktreePort` 实现要点（发给 d8c3f717、da9cba90）。

## 不做
- 不改 stryker 配置与 inPlace 取值。
- 不改 worker / 人工 `bun run mutate` 的路径。
- 不改 foreman、teacher 仓代码（契约通知到它们的编排者）。
