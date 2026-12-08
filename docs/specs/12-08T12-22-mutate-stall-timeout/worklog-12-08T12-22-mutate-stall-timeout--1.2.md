# 12-08T12-22-mutate-stall-timeout — 1.2 工作记录

## 第 1 轮

### 本轮做了什么

做完整个 change（1.1 的判据 + 1.2 的三条用例）：看护（`packages/mutate/src/guard-main.ts`）新增
「无进展超时」——子进程 stdout/stderr 每读到新字节就重置计时，超过 `--stall-ms`（缺省 20 分钟、`0` 关闭）
没有任何新输出就杀掉整棵进程树、写一行 `logs/watchdog.log`、以专用码 76 退出；`run.ts` 把 76 翻成
`看护放弃：无进展超时（1200s 没有任何新输出）` 写进 `spawnError`，于是 `kick.log` 的「本轮没跑成：<原因>」
带的是根因。

为什么 1.2 的活把 1.1 也做了：三条用例钉的就是这条判据本身，判据不存在时用例只能红。两个任务改的是同一批
文件、同一次交付，拆成两次提交反而要在半红状态下压一条提交。

### 关键判断与理由

1. **判据靠管道观察，`stdio` 从 `inherit` 改成 `["inherit", "pipe", "pipe"]`。**
   原实现把子进程直接接到看护的 stdio，看护根本读不到字节，「多久没有新输出」无从判定。改成管道后
   看护把字节原样转给 `process.stdout` / `process.stderr`（`forward()`），吐出量不变，调用方（`runStryker`
   的 `spawnSync`、`bun run gates`）看到的输出与以前一致。代价：子进程不再直接拿到 tty（没有颜色差异问题，
   stryker 本来也不会为管道上色）。
2. **无进展与 RSS 用两个独立定时器，不共用采样循环。** spec 只说「不互相阻塞」：RSS 超限时 `stopSampling()`
   只停采样，`stallTimer` 走自己的节拍；反过来无进展杀树时先 `stopSampling()` 再 `killTree()`。共用一个
   1 秒采样循环会让判据精度退到秒级、并让两条判据的失败互相掩盖。
3. **自己的退出码 76，不蹭 75 / 124。** 75 是 RSS 超限（处置是「重跑 / 缩范围」），124 是到点（「确实跑得久」），
   76 是「它根本没在干活」（处置是「先查它为什么不动」）。三者混用，回执会把三种处置念成同一句。
   76 在 sysexits 里是 `EX_PROTOCOL`，语义不贴，这里只借它当第四个稳定码（注释写清）。
4. **`stallMs` 在 `GuardPlan` 里是可选字段，用 `stallMsOf(plan)` 取缺省。** `GUARD_DEFAULT_PLAN` 里给了
   `WATCHDOG_STALL_MS`（20 分钟），但跨仓的调用点（foreman 的 `orch/host/{gates,guard-main}.ts`）是用自己的
   计划字面量调 `guardArgv` 的：改成必填会直接把人家编译打红（本单明确「不动 foreman」）；必填且默认值只写在
   `GUARD_DEFAULT_PLAN` 里，老调用点就永远拿不到保护。可选 + `??` 让「不给就该有保护」成立。
5. **`kick.log` 那一行不新写分支，复用既有的「本轮没跑成」。** `runRound` 在 `tally === null` 且
   `spawnError !== null` 时本来就会 `note("本轮没跑成：…")`，走既有的 error 处置（不开「分数低」那种单）。
   所以只把 76 翻成人话，不碰 `kick.ts` 的判定。
6. **锁释放不新增代码。** `kickMain` 的 `finally` 一直在释放租约，看护超时后 `runMutationOutcome` 正常返回
   （不抛），走的就是这条 `finally`。补了一条用例把它钉住（见下），没有改锁的语义。

### 用例与反证

新增 `packages/mutate/test/guard-stall.test.ts`（真起看护进程，喂假子进程，不真起 stryker）：

| 用例                    | 假子进程                                                 | 期望                                                                                         |
| ----------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 持续有输出不触发        | 每 100 ms 一行，连打 12 次（约 1.2 s），`--stall-ms 800` | 退出 0；stdout 里能看到子进程的话；`watchdog.log` 没有「无进展超时」                         |
| 超 `stallMs` 无输出杀树 | 静默 8 s，`--stall-ms 600`                               | 退出码 76；`watchdog.log` 与 stderr 各有一行「无进展超时 0.6s 没有任何新输出：已杀掉整棵树」 |
| `stallMs = 0` 不触发    | 静默 0.8 s，`--stall-ms 0`                               | 退出 0；没有「无进展超时」                                                                   |

**反证**：把 `armStall()` 的关闭判据临时改成恒真（等于删掉 stall 判据）后跑这三条，
「超 `stallMs` 无输出杀树」**红**（`Expected 76, Received 143`），另两条仍绿；改回来三条全绿。
反证后已还原，`git diff` 里没有残留。

配套钉住的纯判定与文案（`watchdog.test.ts`）：`WATCHDOG_STALL_MS = 20 min`、`GUARD_STALL_EXIT = 76` 与
75/124/137 互不相同、`stallExpired` 的边界（刚好到点判死、`stallMs = 0` 关闭）、`stallText` /
`stallReasonText` 的原话、`guardExit` 里 `stalled` 的优先级（RSS 压过 stall）、`--stall-ms` 的解析与
拒绝负数、`guardArgv` 带上 `--stall-ms`、`stallMsOf` 的缺省回退。

另有两条：

- `lock-run.test.ts`：假 guard 直接 `exit(76)` → `runStryker` 的 `spawnError` 必须是 `stallReasonText(...)`
  （钉住「76 翻成人话」这一步，否则 `kick.log` 只剩「退出码 76」）。
- `kick.test.ts`：`mutate` 返回 `tally: null` + 看护放弃文案 → `kick.log` 有「本轮没跑成：stryker 没跑成：
  看护放弃」，并且租约 `release()` 真的被调了一次（第一读抢锁、释放前那一读看到的是自己）。

### 手工验证（spec 验收第 3 条）

```
$ bun packages/mutate/src/guard.ts --label manual --timeout-ms 0 --stall-ms 2000 -- sleep 3600
（约 2.7 s 后退出）
exit=76
logs/watchdog.log:
2026-12-08T04:43:47.015Z [guard] manual 无进展超时 2s 没有任何新输出：已杀掉整棵树（1 个进程）
```

2.0 s 时判死，加 300 ms 的 `TERM` 宽限 + 3 轮 `SIGKILL`（约 0.5 s）与进程启动，总耗时 2.7 s。

### 没做成的事与原因

- **没跑 stryker、没跑任何变异命令**：按派单要求，变异由 `merge` 的 kick 轮验证。
- **没改 `tasks.md`**：勾选由 `merge` 写。也没提交 `spec.md`（已在 `79112d8` 落地）。
- **没动版本号**：`package.json` 的 patch 由 `merge` 写。
- **没有为 `guard-main.ts` 加行覆盖**：它不在覆盖统计里（`bun test` 用子进程跑它，覆盖率不跨进程），
  所以它的用例是行为级的（上表三条），判定逻辑全部沉在 `watchdog.ts`（该文件 100% 行覆盖）。
- **dist 已重建**：`packages/mutate/dist/` 是跟踪的（foreman 通过 `link:` 消费它），`bun run build:mutate`
  重建了 7 个文件（`guard.js` / `guard-main.{js,d.ts}` / `run.{js,d.ts}` / `watchdog.{js,d.ts}`）。

### 门禁与测试结果

| 命令                                                                             | 结果                                                                                                                      | 退出码     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `bun run test packages/mutate/test/{watchdog,guard-stall,lock-run,kick}.test.ts` | 112 pass / 0 fail                                                                                                         | 0          |
| `bun run gates:fast`（= `bun install && example:install && bun test`）           | 1124 pass / 0 fail                                                                                                        | 0          |
| `bun run coverage`                                                               | mutate 行覆盖 **98.27%**（2045/2081）；`watchdog.ts` 100%（159/159）；`run.ts` 336/340（与改动前同比例，新增 3 行全命中） | 0          |
| `bunx tsc --noEmit`                                                              | `packages/mutate` **零错误**；其余只有 `packages/honox` 的 `Cannot find module 'hono'` 一类报错                           | —          |
| 手工：`--stall-ms 2000 -- sleep 3600`                                            | 2.7 s 被杀，exit 76，`watchdog.log` 有原因行                                                                              | 76（预期） |

两条环境注记：

- `bunx tsc --noEmit` 在这个 worktree 里有 `packages/honox` 的 `Cannot find module 'hono'` 报错，
  根因是 `node_modules/hono` 不存在（`bun install` 之后仍缺），与本次改动无关；mutate 包零错误。
- `bun run gates:fast` 第一次跑到 `packages/shell` 的「密码错误时 /auth 返回 401」超时 5002 ms 红了一次，
  单独重跑 `bun run test packages/shell/test` 与整档 `gates:fast` 都绿（1124/0），判为负载抖动。

### 交付

写完本节后 `bunx prettier --write` 重排过本文件（交付标记那道闸会查 `docs/**` 的格式），
之后最后一次 `bun run gates:fast`：1124 pass / 0 fail，退出码 **0**（`/tmp/gates-final2.log`），
`bunx prettier --check docs/specs/12-08T12-22-mutate-stall-timeout/` 也绿。

HEAD 短 sha 见 `.delivered`（写完本节后提交，再写标记）。
