# worklog：12-11T10-16-mutate-kick-self-detach--1

## 本轮做了什么

`mutate:kick` 的入口改成自我脱钩：无标记的实例只负责用 `detached: true` + `stdio: "ignore"` 起一个带标记的自己，然后立刻退 0；带 `NEEDLE_MUTATE_KICK_CHILD=1` 的副本才真跑 `cli(makeHost(), ["kick"])`。

改了三处：

- `scripts/mutate-kick.ts`：新增 `shouldSpawnChild(env)`、`spawnChild(input)`（spawner 可注入）与入口块；注释写清为什么要脱钩。
- `test/mutate-kick.test.ts`：三条用例（无标记 → 要 spawn；有标记 → 不 spawn；spawn 参数与 `unref`）。
- `package.json`：`mutate:kick` 从 `bunx needle-mutate kick --host scripts/mutate-host.ts` 改成 `bun scripts/mutate-kick.ts`。

## 关键判断与理由

- **必须改 `package.json`，否则这一单是空转。** `scripts/mutate-kick.ts` 自 12-07（commit `2aaa324`）起就没被执行过：`mutate:kick` 直接走 `bunx needle-mutate kick --host scripts/mutate-host.ts`，真正被 foreman detach 起的是 `packages/mutate/dist/bin.js`（`bun` 父进程 pid 61565 → 看护 pid 61578，日志里 `看护者启动（pid 61578…）`）。foreman 的 `kickPlanOf` 只因为「`package.json` 有 `mutate:kick` 脚本 + `scripts/mutate-kick.ts` 在」就选旧路 `bun run mutate:kick`，但旧路跑的是 `bunx`，不是这个壳。只在壳里加脱钩，运行时一行都不会执行。把脚本键改回壳之后，脱钩才落在真链路上，foreman 侧不动。
- 壳里装开单口子。包里的 `main`（`bin.ts` 用的那个，`{ ...deps, ...kickDepsOf(host) }`）不在 `@needle/mutate` 的对外面上，壳只能 `cli(host, ["kick"], { ticket: ticketPorts(host) })`。不装这一行就静默退回 `logOnlyTicketPorts`——12-10T19-55 那单修好的「跑不成要开单」会再次失效。
- 标记只认字面量 `"1"`（`shouldSpawnChild` 判 `!== "1"`）：env 里出现空串或 `"0"` 时按「没有标记」处理。反过来写（只认「有值」）会让手抄错的标记把看护永远停在「起副本」那一层。
- 副本的 `env` 显式加标记（不是靠继承）：不加就是 fork 炸弹，每层都觉得自己是父层。
- 抽成 `shouldSpawnChild` + `spawnChild` 而不是一个整体：前者是纯判定，后者用注入的 spawner 钉住 `detached` / `stdio` / `unref` / 环境标记四件事；真正 `spawn(…)` 那一行在 `import.meta.main` 里，注释写了单测不跑它的理由（跑一次就是一轮 20 分钟起步的变异）。
- `import.meta.main` 兜住副作用，与 `packages/mutate/src/guard.ts` 同一写法：用例 import 这个模块时不会顺手起一轮看护。

## 门禁与测试

- `bun test test/mutate-kick.test.ts` → 3 pass / 0 fail（6 个 expect）。
- `bunx tsc --noEmit` → 0 错。
- `bun run gates:fast` → 1161 pass / 0 fail（87 文件，25.17s）。
- 写完本文件后的最后一次 `bun run gates:fast` → 退出码 0（1161 pass / 0 fail，87 文件，24.63s）。
- `bun run gates`（全档：install + example:install + build + tsc + test + coverage + example:typecheck + smoke）→ 全绿；包行覆盖 got 93.07% / honox 99.40% / logo 95.72% / mutate 98.32% / shell 91.03%，末行 `node smoke ok`。
- 覆盖率里 `scripts/mutate-kick.ts`（第 3 轮实测，`bun run coverage` 的 lcov）：`FNF:10 FNH:8`、`LF:66 LH:47`；未命中的只有 `reportStartFailure`（119–130 行）与 `import.meta.main` 入口块（189–201 行）。前者的理由写在「第 3 轮」一节。

## 脱钩验证（真跑被门禁拒，用等价探针）

worker 纪律与 `orch/core/resource-guard.ts` 都不许跑 `mutate:kick` 本身，所以没有真跑「五份配置」那一轮——那一轮由 `merge` 落地的 kick 轮验证。这里验的是机制本身：用同一个 `spawnChild` 起一个休眠副本，然后看它能不能活过父进程与 shell。

```
$ bun /tmp/needle-kick-probe-driver.ts   # 只调 spawnChild(execPath, [自报 pid 的休眠脚本])
driver exit=0
child pid=97970
97970     1 97970      0 /Users/xmli/.bun/bin/bun /tmp/needle-kick-probe-child.ts
my shell: pid=97966 pgid=97966
```

- 父进程退出码 0，立刻返回。
- 副本 `ppid=1`（已被 init 收养，不再挂在起它的那棵树下面），`pgid=97970`（自己就是新进程组的 leader），`sess=0`（macOS 上 `setsid` 之后没有控制会话/终端）——与起它的 shell 的 `pgid=97966` 不同组。
- 另一次独立 bash 调用里再查：`97970 1 97970 0 00:08 …`，跨过 shell / 工具调用边界仍然活着。之后用精确 pid `kill 97970` 收掉。
- 顺带证明了 `import.meta.main` 的兜底：driver 用绝对路径 import 了 `scripts/mutate-kick.ts`，没有起任何看护。

真实的 `stryker.mutate.conf.json` 是否还会在 4 秒被打断，看 `merge` 落地后那轮 `kick.log`：判据是 `reports/<stamp>/stryker.mutate.log` 里不再出现 `Saved a partial incremental report … after an unexpected interrupt`，并且 `reports/mutation/mutation.json` 落盘。

## 没做成的事与原因

- 「前台下与后台下各跑一次 `bun run mutate:kick`」没做：变异命令被门禁硬拒（`MUTATE_SCRIPTS` / stryker），worker 面不许跑。上面用等价探针替代，真配置留给 `merge` 的 kick 轮。
- 没有真读回 `stryker.mutate.conf.json` 的报告：同上，本轮起不来变异。
- 主树上的手动 kick（锁 pid 98155）没有碰，也没有 kill。

## 交付 HEAD 短 sha

见 `.delivered`。

## 第 2 轮（返修）

### 本轮做了什么

处理评审 FAIL：blocking 1（副本起不来时父层无条件退 0）、defer 1（开单口子在第二个入口自装）、nit 3（argv 透传是死连接）、nit 4（`package.json` 改键的前台副作用没写）。

### 关键判断与理由

**blocking：副本起不来必须看得见。** `spawnChild` 现在把句柄交回去，新增 `spawnFailureOf(child)`：先看 `pid`（资源类失败的当场形态），再等一拍 `setImmediate` 收 `error` 事件（`spawn` 的失败事件下一拍才发，父进程早一步 `process.exit(0)` 就把它一起带走了）。入口拿到原因后 `reportStartFailure` 写 `stderr` + `<git commonDir>/mutate-cache/kick.log`，然后 `process.exit(1)`。用例三条：没有 pid、下一拍发 error、没 error 算起来了。

**defer：评审给的修法（把 `main` 从 `@needle/mutate` 导出、壳改调 `main`）在本环境绿不了，已踩实。** `scripts/mutate-kick.ts` 在包外静态 import 一个新导出的符号，解析到的是**主仓**的 `packages/mutate/dist`：

```
$ bun -e 'console.log(import.meta.resolve("@needle/mutate"))'
file:///Users/xmli/me/code/needle/packages/mutate/dist/index.js
$ ls -ld node_modules
node_modules -> /Users/xmli/me/code/needle/node_modules
```

worker / 评审的 worktree 里 `node_modules` 是指向主仓的软链、`@needle/*` 又指回主仓的 `packages/*`，所以「新导出的 `main`」只有等落地重建主仓 dist 才解析得到。实测把壳改调 `main` 后 `bun test test/mutate-kick.test.ts` 直接红：`SyntaxError: Export named 'main' not found in module '…/needle/packages/mutate/dist/index.js'`。这不是本单的代码问题，是 worktree provisioning 的解析面；硬提交就是一个在所有 worktree 都红的门禁。按评审给的退一步口径办：壳仍调 `cli`，第三个参数装 `{ ticket: ticketPorts(host) }`（与 `main` 里 `kickDepsOf` 同一份），并把装配抽成 `runKickChild(host, run = cli)` 用注入的 `run` 钉住——用例断言第三参数只有 `ticket` 一个键、`argv` 是 `["kick"]`。`packages/mutate/src/cli.ts` 的两处注释同步改成「生产装配只有两处、装的必须是同一份」，并写清壳为什么绕开 `main`。

**nit 3：argv 透传删了。** 副本入口写死 `["kick"]`，转过去的 argv 没人读；`spawnChild` 不再收 `argv`，用例也不再钉这条死连接。

**nit 4：`package.json` 改键的前台副作用。** 改了之后 `bun run mutate:kick` 在前台会「立刻退 0」：输出进 `/dev/null`、看不到「跳过（非主 worktree）」那类行、也拿不到真退出码，父层 code 0 只表示「副本起起来了」。前台排查仍用 `bunx needle-mutate kick --host scripts/mutate-host.ts`（同步、能看到真退出码）。真跑那一轮的退出码看 `<git commonDir>/mutate-cache/kick.log` 与 `reports/<stamp>/`。

### 没做成的事与原因

- 评审的 defer 首选修法（导出 `main` 并让壳调它）没落：上面那段解析证据，落了就是全员红门禁。已按评审的退一步口径改成「壳 + 钉住第三参数」。这个 provisioning 面要不要改（worktree 自己的 `node_modules`），需要编排者拍板。
- 没有真跑一次「副本起不来」的现场（EAGAIN / EMFILE 造不出来）：失败路径靠单测钉 `spawnFailureOf` 的三个分支与入口的 `exit 1` 分支；`reportStartFailure` 只写了 stderr + 追加 `kick.log` 两行，没有单测（需要注入日志路径，为它加参数会把生产签名弄脏）。
- 主树上的手动 kick（锁 pid 98155）仍未碰。

### 门禁与测试

- `bun test test/mutate-kick.test.ts` → 8 pass / 0 fail（17 expect）。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run gates:fast` → 退出码 0（1166 pass / 0 fail，87 文件，25.47s）。
- `bun run build:mutate` 重建 `packages/mutate/dist`（`cli.ts` 注释变了）：dist 与 src 同步提交。

## nit

- 第 1 轮 nit 3（argv 透传是死连接）：本轮已删（见上）。
- 第 1 轮 nit 4（`package.json` 改键的前台副作用）：本轮已写进 worklog（见上）。
- 第 1 轮 nit 5（spec.md 不在本单目录）：由编排者在主仓维护，本单不碰。

## 第 3 轮（返修）

### 本轮做了什么

处理评审 FAIL：blocking 1（入口接线无用例）与 nit 2/3/4/5。

### 关键判断与理由

**blocking：入口接线抽成 `startShell`。** `startShell({ env, spawner, execPath, selfPath, report, run }): Promise<number>` 返回退出码、内部不调 `process.exit`；`import.meta.main` 块只剩 `process.exit(await startShell({ … }))`。单测不跑的只剩入口里那一行真 `spawn` / 真 `run`。

先红后绿：先补 4 条用例再实现，红的是 `SyntaxError: Export named 'startShell' not found`；实现后 12 pass。四条用例：

1. `spawner` 交回 `pid: undefined` → 退出码 1、`report` 收到 `spawn 没有返回 pid`、`run` 未调；
2. `spawner` 下一拍发 `error` → 退出码 1、`report` 收到 `spawn 报错：EAGAIN`；
3. 副本正常起来 → 退出码 0、`run` 未调；
4. env 带 `NEEDLE_MUTATE_KICK_CHILD=1` → 不 spawn、退出码来自 `run`（用例给 7）。

这条用例集能杀掉评景里那三种接线错位：把 `exit 0` 提到失败判定之前（用例 1/2 红）、删掉 `report` 那两行（用例 1/2 红）、把「无标记 spawn / 有标记 run」调换（用例 3/4 红）。

**nit 2：`reportStartFailure` 的落盘包 try/catch。** `mutateCacheDir` 在 `git commonDir` 读不到时会退化成相对路径，写失败时只多写一行「写 kick.log 也失败了」，不把原始原因冲成堆栈。

**nit 3：注释改成「尽力」。** `spawnFailureOf` 的注释不再写「`setImmediate` 排在 `error` 事件走的 nextTick 之后」这种事件顺序定论，改成「尽力在下一拍收 `error`」，并写清残留窗口：`error` 更晚到就仍会静默一次，`spawn` 没有同步确认的口子。

**nit 5：`cli.ts` 注释与壳实际调法对齐。** 壳是内联 `{ ticket: ticketPorts(host) }`，没调 `kickDepsOf`；注释改成这个说法，并把「worktree 的 `node_modules` 指向主仓」改成实际情况：共享软链，指向哪个 worktree 取决最后谁跑了 `bun install`。这处连带重建 `packages/mutate/dist/cli.{js,d.ts}`——**超出 spec「唯一改动点 `scripts/mutate-kick.ts`」的一处，纯为注释与实现一致**。

### 没做成的事与原因

- `reportStartFailure` 仍无单测（119–130 行未覆盖）：它的落盘路径由 `mutateCacheDir(makeHost())` 算出，要可测就得再注一个路径参数，把生产签名弄脏；它的行为只有「写 stderr 一行 + 追加 kick.log 一行（写失败再写一行）」。这处留给 nit 处置，本轮不扩大范围。
- 仍然没有真跑 `mutate:kick`（门禁硬拒变异命令），真配置留给 `merge` 的 kick 轮。
- 主树上的手动 kick（锁 pid 98155）没碰。

### 门禁与测试（本轮实跑）

- `bun test test/mutate-kick.test.ts` → **12 pass / 0 fail**（26 expect）。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run coverage` → 退出码 0（1170 pass，五包行覆盖均 ≥ 90%，`scripts/mutate-kick.ts` 数字见上）。
- `bun run gates:fast` → 退出码 0（1170 pass / 0 fail，87 文件）。
- `bun run gates`（全档：build + tsc + test + coverage + example:typecheck + smoke）→ 退出码 0，末行 `node smoke ok`。
- 前两轮的门禁实况校正：第 1 轮与第 2 轮都真跑过全档 `bun run gates`（第 2 轮日志 `/tmp/gates-full-r2.log`，末行 `node smoke ok`），不是只跑了 `gates:fast` + `build:mutate`。

## nit

- 第 2 轮 nit 2（`appendFileSync` 无 try/catch）：本轮已修。
- 第 2 轮 nit 3（事件顺序写成了定论）：本轮已改成「尽力」+ 残留窗口。
- 第 2 轮 nit 4（worklog 覆盖率段旧数字 / 哪一档门禁）：本轮已换成本轮真实数字与行号，并写清各轮实跑的门禁档位。
- 第 2 轮 nit 5（`cli.ts` 注释与实现不一致）：本轮已对齐，并点明这处超出 spec 唯一改动点。
