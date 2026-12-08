# 12-08T10-24-logo-family-dispose · 1.1 家族级 dispose + 三条 nit

## 第 1 轮

### 本轮做了什么

`LoggerState` 加家族级 sink 覆盖（`sinkLists`），`dispose()` 关掉家族里所有实例的 sink 且同一 sink 只 close 一次；
`flush()` 按 sink 身份去重后分桶；`BufferedRecord` 注释首句改正；`logger.test.ts` 标题收窄。

### 关键判断与理由

- **家族集合存「各实例 sink 列表的引用」，而不是「addSink 时登记进 Set」。**
  spec 写的是 `addSink 时同时登记`，我改成在 `LoggerState.sinkLists: Sink[][]` 里登记每个实例的列表引用，
  `dispose()` 时再把它们并进一个 `Set`。理由是摘掉 sink 的语义：
  - 登记进 Set 且 `removeSink` 不注销 → 已摘掉、甚至已被他人复用的 sink 会被父 `dispose` 关掉；
  - 登记进 Set 且 `removeSink` 注销 → 「子 `removeSink(父的 sink)`」会让父自己的 sink 漏关（正是本单要修的那类漏关）；
  - 存列表引用 → `dispose` 看到的是「家族此刻还挂着的 sink」，两条都不踩，且 `addSink` / `removeSink` 一行不用改。
    `Set` 在 `dispose` 时构造，同一 sink 身份只 close 一次（父子共用同一 sink、单实例里 `sinks: [s, s]` 都只关一次）。
- **父 dispose 之后子实例再写日志 = 静默丢弃**（spec 允许「报错或丢弃」二选一）。
  选丢弃：`emit` 里已有的 `state.disposed` 守卫就是这个行为，选报错等于让退出路径上的日志调用开始抛异常。
  新用例 `父 dispose 之后子实例再写日志：静默丢弃` 钉住：不抛、子独占 sink 一条都收不到。
- **重复 sink 身份的去重点放在 `flush` 分桶处**（`for (const sink of new Set(entry.sinks))`），
  而不是只去重调用次数：spec 的风险条目说的就是这个。代价是每条记录一个短数组的 `Set`，
  sink 数是个位数，相比 `buildRecord` 的开销可忽略。
- **nit 5（`ChildOptions.sinks` 与 readonly 对齐）已经不存在**：`ChildOptions.sinks?: readonly Sink[]` 在
  `e021978 chore(logo): … ChildOptions 收 readonly` 里已改好，本轮没有可改的地方，故无 diff。
- 顺带把 `Logger.dispose()` 的文档补上「关的是整个家族、同一 sink 只关一次」，不新增 API。

### 测试（先红后绿）

新增 4 条，改标题 1 条：

1. `dispose 与 child > 父 dispose 关闭子实例独占的 sink，并带走它的最后一批记录` —— 旧实现下红（`closed` 为空）。
2. `dispose 与 child > 同一个 sink 挂在父子两边也只 close 一次` —— 需求「只关一次」。
3. `dispose 与 child > 父 dispose 之后子实例再写日志：静默丢弃` —— 钉住选定的行为。
4. `按实例选 sink > 同一条记录的 sinks 里有重复身份：落盘只有一行` —— 旧实现下红（收到两行）。
5. 标题 `addSink / removeSink 改的是本实例的 sink 列表（含已缓冲的记录）` → 去掉「（含已缓冲的记录）」，
   那条用例只断言 add 后收到、remove 后不再收到；覆盖「已缓冲记录」的是紧随其后的
   `写入缓冲后再 removeSink：该 sink 收不到这批记录`。

红：`bun run test packages/logo/test/logger.test.ts` → 54 pass / 2 fail（第 1、4 条）。
绿：同上 → 56 pass / 0 fail。

### 没做成的事与原因

- 没跑变异（`bun run mutate …`）：资源闸禁止 worker 跑，按派单由 `merge` 的 kick 轮验证。
- nit 5 无改动（见上）。

### 门禁与测试结果（逐步退出码）

| 步骤                                                                 | 结果                                                  | 退出码     |
| -------------------------------------------------------------------- | ----------------------------------------------------- | ---------- |
| `bun run test packages/logo/test/logger.test.ts`（先红）             | 54 pass / 2 fail                                      | 1          |
| `bun run test packages/logo/test/logger.test.ts`（后绿）             | 56 pass / 0 fail                                      | 0          |
| `bun run build:logo`（`build-fresh.test.ts` 要求 dist 与源码同步）   | 无输出                                                | 0          |
| `bun run gates:fast`（= bun install && example:install && bun test） | 1105 pass / 0 fail                                    | 0          |
| `bunx tsc --noEmit`（`gates:fast` 不含 tsc，提前自查）               | 无输出                                                | 0          |
| `bun run coverage`                                                   | `packages/logo 行覆盖 95.72% (849/887)`，五包均 ≥ 90% | 0          |
| `bun run gates:fast`（写完本 worklog 之后复跑，见下方「末次复跑」）  | 见末次复跑                                            | 见末次复跑 |

末次复跑（写完 worklog 后、rebase 到 main `f81f654` 之后）：

1. `bun run gates:fast` → **1110 pass / 2 fail**，退出码 1：rebase 重写了源码 mtime，
   `test/build-fresh.test.ts` 报 `packages/logo/dist` 与 `packages/shell/dist`「比源码旧」。
2. `bun run build`（全量重建；重建后 `git status` 无改动，只有 mtime 变了）→ 退出码 0。
3. `bun run gates:fast` → **1110 pass / 0 fail**，退出码 0。
4. `bun run test packages/logo/test/logger.test.ts` → 56 pass / 0 fail，退出码 0。

### 风险 / 交给评审看的点

- `LoggerState.sinkLists` 会一直持有每个 child 的 sink 列表引用，直到家族 dispose；child 不会被回收。
  当前仓里 `child()` 只出现在文档示例（`grep '\.child('` 命中 0 处业务代码），量级不是问题；
  若将来按请求建 child，需要重新考虑（比如弱引用或显式注销）。
- 变异关注点：`new Set(entry.sinks)`、`dispose` 里的双层并集、`typeof close !== "function"` 的 continue 都应有测试打到。
- rebase 后 `build-fresh` 会因为源码 mtime 变新而红，重建 dist 即可（dist 内容无差异）；评审在自己的
  worktree rebase 之后若不重建，可能撞同一个红。
- 交付的 diff 里除了 `packages/logo/{src,test,dist}` 与本 worklog，还有 `packages/shell/dist/ui/script.generated.*`
  与 `packages/shell/src/ui/script.generated.ts`：这不是顺手改，是 `.githooks/pre-commit` 的固定行为
  （`bun run build` 重建后 `git add` 三份产物）。内联 UI 脚本里就是打包进去的 logo 代码，不改它就与源码不同步。

### 交付

HEAD 短 sha 记在 worktree 根的 `.delivered`。
