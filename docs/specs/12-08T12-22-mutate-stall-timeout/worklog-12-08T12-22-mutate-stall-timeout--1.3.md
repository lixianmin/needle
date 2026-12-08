# worklog 12-08T12-22-mutate-stall-timeout--1.3

1.2 的返修轮（原台账已关闭，从 `task/12-08T12-22-mutate-stall-timeout/1.2` 的 `4ce9e8b` 续跑）。
本轮只修评审给的 1 条 blocking + 3 条 nit，范围仍是 spec 的第 1 条（无进展超时），没扩。

## 本轮做了什么

四条一并修完：`exit` 换 `close` 收尾 + 入口改 `process.exitCode`；`--stall-ms` 与放弃原因改成同源取值；
无进展定时器按剩余时长重排；「一直有输出」那条用例放宽余量并补尾部断言。

### blocking：stdio 管道尾部被截断

- `packages/mutate/src/guard-main.ts`：`proc.once("exit", …)` → `proc.once("close", …)`。stdio 从
  `inherit` 换成 `pipe` 之后，「子进程退出」不等于「管道读完了」：`exit` 时管道里常还有没读完的字节，
  `close` 才是 stdio 全关上那一刻。stryker 的失败摘要在输出尾部，`mutation-log-digest` 从这份日志取
  根因，截断等于让台账单丢根因。
- 顺带必须加的一条护栏：`close` 回调里先判 `child !== proc` 就直接返回。`spawn` 起不来（ENOENT）时
  bun 会先发 `error` 再发 `close`（已实测：`error ENOENT` 后跟 `close -2`），而那条路的 `error`
  分支已经 `start()` 换了新子进程——不判这一下就会拿上一具尸体的 `close` 当结论，把「外置 `timeout`
  不可用、已改用自带计时器」错判成失败退出。
- `packages/mutate/src/guard.ts`：`process.exit(await main(...))` → `process.exitCode = await main(...)`。
  看护自己的 stdout 往往也是管道（`runStryker` 用 `spawnSync` 收着），立刻 `process.exit()` 会丢掉
  未排空的写入。改 `exitCode` 后由运行时自然退出，stdout 排空后再收尾。
- `packages/mutate/test/guard-stall.test.ts`：第一条用例补尾部断言（`tick 30`）。

### nit 1：`--stall-ms` 与放弃原因同源

`run.ts` 原来把「交给看护的计划」就地拼一次、事后又把 `stallMsOf(GUARD_DEFAULT_PLAN)` 拿去拼日志，
两处没有数据联系。现在提成 `export const STRYKER_GUARD_PLAN`（`{ ...GUARD_DEFAULT_PLAN, label:
"stryker", timeoutMs: 0 }`），`guardArgv` 与 `stallReasonText` 都从它取；`lock-run.test.ts` 那条断言
也改成同一个常量，用例与源码不再各说各的。

### nit 2：无进展定时器按剩余时长重排

`armStall(delayMs = stallMs)`：定时器触发后若判定未到期，用 `stallMs - silentMs` 重排，不再拿完整
`stallMs` 重来。原写法下定时器晚到时判死时刻最多再晚一个 `stallMs`（20 分钟档就是再晚 20 分钟），
现在上界回到「阈值本身」。

### nit 3：第一条用例的余量与尾部

- 常量化成 `TICK_MS = 100`、`TICKS = 30`、`CHATTY_STALL_MS = 2000`。总时长 3 秒 > 阈值 2 秒，
  「有新输出就重置」这条判据被真正压到；余量从 8 倍提到 **20 倍**，负载抖动下两个 tick 之间不会
  隔着 2 秒。
- 断言 `tick 1` 与 `tick 30` 都在：尾部丢了就是红。

## 关键判断与理由

- **`close` 回调必须带 `child !== proc` 判定**：这是换 `close` 才出现的新风险，不是可选的洁癖。
  ENOENT 那条路的实测输出是 `error ENOENT` → `close -2`，收下就会把「已改用自带计时器」的活路算成死路。
- **`process.exit()` 只从 `guard.ts` 入口去掉，信号处理里那个留着**：`SIGTERM`/`SIGINT` 分支是
  「被中止」的抢退路径，那里先 `killTree()` 再立刻退出是对的；要排空的是**正常收尾**那条路。
- **尾部截断没能在本机复现，改动照做**：用 1.6 MB 尾部突发输出（`process.stdout` 是文件、是管道两种）
  对拍「旧写法（`exit` + `process.exit`）」与「新写法（`close` + `exitCode`）」，两种写法输出都是
  1638810 字节、末行标记都在，没观察到截断。结论按评审给的口径落地（`close` 才是 stdio 关上的那一刻，
  `exitCode` 才会排空），用例里的尾部断言作为回归网；本地复现不了不等于原判据错。
- **没用 `--stall-ms 800` 那条细余量**：8 倍在 CI 负载抖动下会假红，改成 20 倍同时保住「总时长 >
  阈值」这个必要条件（3 s > 2 s）。
- **没碰 `package.json` 的 version**，也没碰 `tasks.md` 与 `spec.md`。

## 没做成的事与原因

- **没跑任何变异命令**（`mutate*` / `stryker`）：按派单要求由 `merge` 的 kick 轮验证，我只读回执。
- **没做 nit 2 的行为级用例**：定时器晚到是时序竞争，稳定复现要注入可控时钟；这一条靠 `armStall`
  的入参推导（剩余时长）盯住，硬造一个 flaky 用例得不偿失。
- **没跑 `bun run coverage`**：完整门禁由评审跑；`guard-main.ts` 不出现在 lcov 里，不是因为它被排除了
  （`bunfig.toml` 只忽略 `dist` / `test` / `generated`），而是因为没有进程内的用例 import 它——用例都
  起子进程跑它，覆盖率不跨进程。它的 mutate 范围包含本文件（`stryker.mutate.conf.json` 的 glob 覆盖
  `packages/mutate/src` 下全部 `.ts`）。
- **`bunx prettier --write` 只作用于本文件**：本仓根没有 prettier 配置，对 `.ts` 跑会按 80 列重排
  整份文件（造出 300 多行无关 diff）。发现后已把 `src/` 与 `test/` 的四个文件回退、重做最小改动，
  现在 `git diff` 只剩本次四条修复。

## 门禁与测试结果

| 命令                                                                        | 结果                                            | 退出码     |
| --------------------------------------------------------------------------- | ----------------------------------------------- | ---------- |
| `bunx tsc --noEmit`                                                         | 零输出（先 `bun install && bun run build`）     | 0          |
| `bun run test packages/mutate/test/{guard-stall,lock-run,watchdog}.test.ts` | 83 pass / 0 fail                                | 0          |
| `bun run gates:fast`（= `bun install && example:install && bun test`）      | 1124 pass / 0 fail（16.76 s）                   | 0          |
| 手工：`guard.js --stall-ms 2000 -- sleep 3600`（`dist`，cwd 在 `/tmp`）     | 2.6 s 被杀，exit 76，`watchdog.log` 有原因行    | 76（预期） |
| 手工：1.6 MB 尾部突发输出，旧写法 vs 新写法对拍                             | 两者均 1638810 字节、末行标记都在（未复现截断） | 0          |
| 反证：`guard.ts` 临时改回 `process.exit(...)` 再跑 `guard-stall.test.ts`    | 3 pass（**没有**变红，见下）                    | 0          |

反证那一步的结果要写清楚：把 `guard.ts` 改回 `process.exit` 只让语法/行为半途回归（我那次改动还漏了
括号，先红了一次），按 `close` + `process.exit` 的正规旧写法跑，三条用例仍然全绿——本机 3 秒 / 30 行的
输出量太小，`process.exit` 之前早就写完，抓不住。所以这条 blocking 的回归网是「代码形状 + 评审口径」，
不是本机可复现的红灯；不夸大。

## 交付

HEAD 短 sha 见 worktree 根的 `.delivered`（写完本节后提交，再写标记）。
`dist/` 已用 `bun run build` 重建（`guard.js` / `guard-main.js` / `run.{js,d.ts}`），它是跟踪的。

## 返修轮 2（评审 FAIL 后）

### 本轮做了什么

一条 blocking（定时器泄漏）+ 一条 blocking（用例对「杀树」不敏感）+ 一条 nit（`SILENT` 注释依据）；
另一条 nit 是「下轮只写自己的 worklog」，本轮照办（只改这份 `...--1.3.md`，`...--1.2.md` 一个字没动）。

#### blocking 1：`error` 分支漏清 `ownTimer`

`guard-main.ts` 把「停掉看护自己的所有定时器」收成 `stopTimers()`（`stopSampling` + `stopStall` +
清 `ownTimer`），`error` 与 `close` 两条退出路径共用。原来的 `error` 分支只停采样与无进展判据，
ENOENT 换路里已经 `fallbackTimer()` 装好的 `ownTimer` 会跟着 `resolve(1)` 走；入口改成 `exitCode`
之后，泄漏的定时器能把进程挂到 `plan.timeoutMs`，到点再补写一行假的「外部超时 Ns 到点」。

**但这条泄漏在本机没复现，如实记录**：`--timeout-bin /nonexistent-timeout --timeout-ms 5000 --
/nonexistent-cmd` 这条路，改前改后都是 **22–25 ms、exit 1、`watchdog.log` 里只有 ENOENT 那一行**，
没有挂起也没有假超时行。原因：bun 1.4.4 在 spawn 失败时先发 `error` 再发 `close`（实测
`error ENOENT` → `close -2`），那条 `close` 落到本进程（`child === proc`），它本来就会 `stopTimers()`，
于是定时器在 `resolve(1)` 之后被顺手清掉、进程立刻退出。也就是说：本次改动是**补一道不该靠巧合的
保险**（Node 或别的运行时不一定补发 `close`；真补不上就是挂 `plan.timeoutMs` + 假日志），
不是修一个本机可观测的挂起。不把它写成「修好了一个挂起」。

#### blocking 2：用例对「树到底被杀没杀」不敏感

- 日志断言从 `toContain("…已杀掉整棵树")` 收紧成
  `/无进展超时 0\.6s 没有任何新输出：已杀掉整棵树（[1-9]\d* 个进程）/u`：原来的字符串恰好停在
  `（0 个进程）` 之前，计数 0 也照样绿。
- `GuardRun` 加 `elapsedMs`（`runGuard` 里 `Date.now()` 前后差），并加断言
  `elapsedMs < KILL_DEADLINE_MS`（4 秒）。静默基线 8 秒，4 秒内结束只能是看护下的手。
- 反证（已做并还原）：把 `event(plan.label, stallText(stallMs, killTree()))` 的计数改成 `0`
  （等于不杀），该用例立刻红：`Expected 76 / Received 143`，耗时 5.69 s 也撞上用例 5 s 超时。

#### nit 1：`SILENT` 的 8 秒写清依据

注释改成写明两边约束：8 秒是阈值 600 ms 的 13 倍（免得「阈值没到就自己退」冒充「没触发」），
又远长于用例 4 秒的耗时上界（好让「没杀树」把上界撞红，不被假子进程自己退掩过去）。

#### nit 2：只写本单 worklog

本轮只追加这份 `...--1.3.md`；`...--1.2.md` 未改。上一轮它被带进交付是因为那轮的 base 就是 1.2 的
交付分支，本轮没有新增对它的改动。

### 关键判断与理由

- **把定时器清理收成 `stopTimers()` 而不是在两处各抄一遍**：两条退出路径清除的集合本来就该一致，
  分开写正是这次漏掉 `ownTimer` 的成因。
- **耗时上界取 4 秒**：实测杀树全程约 1.3 秒（阈值 0.6 s + `TERM` 宽限 0.3 s + 3 轮 `SIGKILL`
  约 0.2 s + 两次进程启动），4 秒留约 3 倍余量；同时远小于 8 秒静默基线，判据才有分辨力。
- **没给 blocking 1 造用例**：`error` + 缺 `close` 的形态在 bun 下造不出来，硬造要假进程实现，
  超出本单范围；行为证据用上面的手工对拍记录。

### 没做成的事与原因

- **没跑任何变异命令**：按派单要求由 `merge` 的 kick 轮验证。
- **blocking 1 没拿到可复现的红灯**：原因见上（bun 会补发 `close`）。
- **环境注记**：评审的虚拟 rebase 把本 worktree 的 `node_modules/@needle/*` 软链指到了
  `.git/review-trees/12-08T12-22-mutate-stall-timeout--1.3-c2283855/`，评审树删掉后这些链接悬空，
  `bunx tsc --noEmit` 一度报了 24 行 `Cannot find module '@needle/*'`。重跑 `bun install` 后链接指回
  本 worktree，tsc 零输出。与代码无关。

### 门禁与测试结果

| 命令                                                                        | 结果                                   | 退出码      |
| --------------------------------------------------------------------------- | -------------------------------------- | ----------- |
| `bunx tsc --noEmit`（`bun install && bun run build` 之后）                  | 零输出                                 | 0           |
| `bun run test packages/mutate/test/{guard-stall,lock-run,watchdog}.test.ts` | 83 pass / 0 fail                       | 0           |
| `bun run gates:fast`（= `bun install && example:install && bun test`）      | 1124 pass / 0 fail（16.78 s）          | 0           |
| 手工：`--timeout-bin /nonexistent --timeout-ms 5000 -- /nonexistent-cmd`    | 22–25 ms、exit 1、无假超时行           | 1（预期）   |
| 反证：杀树计数改 0 跑 `guard-stall.test.ts`                                 | 1 fail（`Expected 76 / Received 143`） | 1（预期红） |

### 交付

HEAD 见 worktree 根的 `.delivered`（完整 sha）；`dist/guard-main.js` 已用 `bun run build` 重建。

## nit

- 上一轮评审 nit 1（`SILENT` 注释缺依据）：本轮已修。
- 上一轮评审 nit 2（只写本单 worklog）：本轮照办，未改 `...--1.2.md`。

## 返修轮 3（评审 FAIL 后）

### 本轮做了什么

一条 blocking（`close` 没有兜底）+ 两条 nit（worklog 里覆盖统计的说法、`guard-main.ts` 头注释的路径漂移）。

#### blocking：`close` 等不到时的上界

`proc.once("exit", …)` 现在做两件事：记下 `{ code, signal }`，并起一个 `CLOSE_GRACE_MS`（2 秒）宽限窗；
到点而 `close` 未到，就写一行 `watchdog.log`、`destroy()` 两条管道、按 `exit` 的结论 `finish()`。
`finish(code, signal)` 抽出来给 `close` 与宽限窗共用（算一次 `guardExit`，别两处各算一遍），
`stopTimers()` 里一并清 `closeGrace`。

数值依据（实测，macOS arm64 / bun 1.4.4）：

- 正常收尾 `exit` → `close` 的间隔：1 / 200 / 2000 行输出三次各 3 轮，都在 **0.01 ms 以内**。
- 孙进程持管道时 `close` 根本不来；`exit` 照常在子进程退出那一刻发（用 `/bin/sh -c 'sleep 6 &'` 验：
  `exit` 4 ms、`close` 3009 ms）。
- 所以 2 秒：比排空高三四个数量级，又比「等孙进程」短得多。它只是这条路径的上界，不是等待策略。

端到端对拍（`-- /bin/sh -c 'sleep 6 &'`，`--stall-ms 0`）：

| 版本                                    | 耗时   | `watchdog.log`                                                     |
| --------------------------------------- | ------ | ------------------------------------------------------------------ |
| 上一轮（只挂 `close`，`dist/guard.js`） | 6.03 s | 无（`logs/` 目录都没建）                                           |
| 本轮（`exit` + 宽限窗，`src/guard.ts`） | 2.03 s | `子进程已退出但 stdio 2s 未关上：拆掉管道，按退出结论收尾`，exit 0 |

新增用例 `排空宽限窗 > 孙进程持着管道`（`runGuardArgv` 只多一个「`--` 之后的命令」入参，
`runGuard` 变成它的一层薄包装），实测 2047 ms 绿。

**两个面都占了**：`exit` 在 bun 下确实早于 `close`（所以第 1 轮的 `exit`→`close` 修复有意义，尾部能读完）；
而 `close` 在孙进程持管道时确实不来（所以必须有本轮的界）。

#### nit 1：worklog 里覆盖统计的说法改成事实

原文写「`guard-main.ts` 本来就不进覆盖统计（子进程跑，覆盖率不跨进程）」，理由错：`bunfig.toml` 只忽略
`dist` / `test` / `generated`，`stryker.mutate.conf.json` 的 mutate glob 覆盖 `packages/mutate/src`
下全部 `.ts`，含本文件。改成「不在 lcov 里出现是因为没有进程内的用例 import 它（用例都起子进程跑，
覆盖率不跨进程）；mutate 范围包含本文件」。前一轮那一节的这句话已就地改正（评审点名，属于纠错不是追记）。

#### nit 2：头注释的路径漂移

`packages/mutate/src/guard-main.ts` 头注释原报「`mutate` 排除了它（`!orch/host/guard-main.ts`，行覆盖
统计不到这里）」——那是 foreman 仓的路径，本仓没有 `orch/`，mutate 配置也没排它。改成实际路径与真实
原因（见上一段），并去掉对 `orch/core/watchdog.ts` 的旧引用。

### 关键判断与理由

- **宽限窗挂在 `exit` 上而不是 `close` 上**：`close` 是可能永不来的那个事件，拿它当基准等于没有上界。
- **到点先 `destroy()` 管道再 `finish()`**：`close` 不会来了，留着写端只会让 Node 多等；尾部可能还有
  没转出去的字节，所以必须留一行日志说明。
- **`finish` 只算一次 `guardExit`**：`close` 与宽限窗结论相同（同一份 `{code, signal}`），分两处写迟早
  漂移。
- **数值取 2 秒而不是更长**：本单要消灭的就是「无限期」，宽限窗再长一点就回到原问题；2 秒比实测排空宽
  四个数量级，足够。

### 没做成的事与原因

- **没跑任何变异命令**：按派单要求由 `merge` 的 kick 轮验证。
- **没为 `destroy()` 之后的字节丢失造用例**：那要故意让孙进程持续往被拆的管道里写，测的是 Node 行为
  不是本仓逻辑；日志那一行已由 `watchdog.test.ts` 的精确文本用例钉住。
- **`bun` 自己当孙进程时 `exit` 也会等管道**（实测：bun 父进程等 6 秒才发 `exit`），所以宽限窗在那种
  形态下拿不到 `exit` 这个锚点；真实调用链里 `stryker` 是 node 进程，`exit` 正常早到。这条记在这里，
  不改设计（改的话得自建「子进程活着」的判据，超出本单范围）。

### 门禁与测试结果

| 命令                                                                        | 结果                                      | 退出码          |
| --------------------------------------------------------------------------- | ----------------------------------------- | --------------- |
| `bunx tsc --noEmit`（`bun install && bun run build` 之后）                  | 零输出                                    | 0               |
| `bun run test packages/mutate/test/{guard-stall,watchdog,lock-run}.test.ts` | 85 pass / 0 fail                          | 0               |
| `bun run gates:fast`（= `bun install && example:install && bun test`）      | 1126 pass / 0 fail（比上一轮多 2 条用例） | 0               |
| 手工：`dist/guard.js -- /bin/sh -c 'sleep 6 &'`（上一轮构建）               | 6.03 s 才退，没有日志                     | 0（挂到孙进程） |
| 手工：`src/guard.ts` 同一命令（本轮）                                       | 2.03 s 退，有排空日志                     | 0               |
| 反证：删掉 `proc.once("exit")` 整段跑 `guard-stall.test.ts`                 | 1 fail（5.65 s，`Received 143`，无日志）  | 1（预期红）     |

### 交付

HEAD 见 worktree 根的 `.delivered`（完整 sha）；`dist/` 已用 `bun run build` 重建（含 `guard-main.js`）。

## nit

- 上一轮评审 nit 1（worklog 覆盖统计说法错）：本轮就地改正，并在本轮正文里说明依据。
- 上一轮评审 nit 2（`guard-main.ts` 头注释路径漂移）：本轮改正。

## 返修轮 4（评审 FAIL 后）

对应 spec 补齐的第 5 条（宿主兼容性）与第 6 条（`exit` 到达即停表）。

### 本轮做了什么

两条 blocking 都改了，并各配一条能变红的用例。

#### blocking 1：`ExitFacts.stalled` 改回可选

`watchdog.ts` 里 `readonly stalled?: boolean`，`guardExit` 判 `facts.stalled === true`；注释写清为什么
必须可选（foreman 通过 `link:` 以 `dist/*.d.ts` 消费，`orch/host/guard-main.ts` 直接构造 `ExitFacts`
字面量，改严就是合并那一刻的 typecheck 红）。`dist/watchdog.d.ts` 已重建，导出的是 `stalled?: boolean`。

新用例 `guardExit > 不给 stalled（foreman 的旧字面量）`：用**不带 `stalled` 键**的字面量调 `guardExit`，
断言原码透传。反证（已做并还原）：把字段改回必填，`bunx tsc --noEmit` 立刻报
`watchdog.test.ts(264,11): error TS2741: Property 'stalled' is missing … but required in type 'ExitFacts'`
——正是 foreman 侧会中的那一枪。

#### blocking 2：`exit` 回调先停表再装宽限窗

`proc.once("exit", …)` 在 `child !== proc` 判定之后、装 `closeGrace` 之前，先 `stopStall()` 与
`stopSampling()`。理由写在代码里：子进程已死，再报「无进展」等于伪造失败——只要上次输出距 `exit`
落在 `stallMs - CLOSE_GRACE_MS` 以内，无进展定时器就会在 2 秒宽限窗里触发，`finish` 报 76，
`kick.ts` 把一轮正常结束（`code 0`）判成 `failed`。

新用例 `排空宽限窗 > 子进程退出后不再报无进展`：`stallMs = 600`（落在 2 秒宽限窗内）+ `sh -c 'sleep 6 &'`，
断言 `status = 0`、日志里没有「无进展超时」、宽限窗照旧有「拆掉管道」。反证（已做并还原）：删掉
`exit` 里那两行，该用例立刻红在 `Expected 0 / Received 76`。

### 关键判断与理由

- **可选而不是给 foreman 补 `stalled: false`**：spec 明写「不动 foreman 侧」，且这个字段是判据的输入而
  不是调用方必须知道的事实；可选 = 老调用点不写也拿到「未触发」这个正确语义。
- **停表位置放在 `exit` 里，不放宽限窗回调里**：宽限窗最长 2 秒，定时器在这段里已经在跑；放进回调就
  等于没修。
- **没有顺手把 `stopTimers()` 提到 `exit`**：`closeGrace` 就在 `stopTimers()` 里清，提前调会把刚装的
  宽限窗自己清掉。这里只要停「判据用的两个表」。

### 没做成的事与原因

- **没跑任何变异命令**：按派单要求由 `merge` 的 kick 轮验证。
- **没在 foreman 仓跑 typecheck**：它的 `node_modules/@needle/mutate` 指向 needle 主仓而不是本 worktree，
  跑出来的结论与本轮改动无关；等价证据是本仓的可选字段 + 反证那次 `TS2741`。

### 门禁与测试结果

| 命令                                                                             | 结果                                 | 退出码      |
| -------------------------------------------------------------------------------- | ------------------------------------ | ----------- |
| `bunx tsc --noEmit`（`bun install && bun run build:mutate` 之后）                | 零输出                               | 0           |
| `bun run build:mutate`                                                           | 重建 `dist/watchdog.{js,d.ts}` 等    | 0           |
| `bun run test packages/mutate/test/{guard-stall,watchdog,lock-run,kick}.test.ts` | 116 pass / 0 fail                    | 0           |
| `bun run gates:fast`（= `bun install && example:install && bun test`）           | 1128 pass / 0 fail（多 2 条用例）    | 0           |
| 反证：`stalled` 改必填 → `bunx tsc --noEmit`                                     | `TS2741` 在缺字段的字面量上          | 1（预期红） |
| 反证：删 `exit` 里的 `stopStall()`/`stopSampling()` → `guard-stall.test.ts`      | 1 fail（`Expected 0 / Received 76`） | 1（预期红） |

### 交付

HEAD 见 worktree 根的 `.delivered`（完整 sha）；`dist/` 已重建。

## nit

本轮评审没有 nit 条目（只有两条 blocking）。
