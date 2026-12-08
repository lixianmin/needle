# worklog 1.1 — 把 `paseo send` 生产口子从 kick 的默认路径摘掉

## 第 1 轮（2026-12-08）

做了什么：`kickMain` 缺注入时改用 `logOnlyTicketPorts()`（只往 `kick.log` 落一行、不 spawn、不写文件），
生产的 `cli` kick 子命令显式传 `ticketPorts(host)`；补一条「不起子进程 / 不写 spec / 台账照问一次」的用例，
并反证它会红。

关键判断与理由：

- **口子改成构造参数（对象引用）**：`KickDeps.ticket` 由 `(cacheDir: string) => TicketPorts` 改成 `TicketPorts`。
  原来那个 `cacheDir` 参数从来没用过（`ticketPorts(host)` 不读它）；去掉之后「漏注入」就是 `undefined`，
  代码里不再存在「默认工厂里临时拼一个生产口子」的位置。
- **缺省实现里没有任何运行期判断**：`logOnlyTicketPorts(note)` 的五个方法都只 `note()` 一行并回「没做」。
  没有 `if (isTest)` / `NODE_ENV` / 调用栈回溯之类的分支——变异体翻不动一个不存在的判断，这正是 spec 第 3 条要的。
- **`writeDocs` 故意回 `null`（说「写成功」）**：让流程继续走到建台账那一步，于是「去重 → 写文件 → 建条目」
  三步都在 `kick.log` 里留痕，摘要落「开单未完成（ledger）：开单口未注入：没有外发」。
  回失败会停在 docs 步，那条路就测不到「台账端口被问过没有」（对应验收 3(c)）。
- **删掉 `stage = "装配（worktree / 开单口）"`**：口子不再在 try 里装配，这个阶段不存在了。
  `stage` 的初值仍是 `"读 stryker.conf.json"`，配置读不到时写进开单的 stage 与改前一致。
- `runRound` 本来就不碰开单口子，这一轮没有改动它；「默认路径上摘掉生产口子」这件事只发生在 `kickMain`。

反证（临时把口子换回生产实现）：把 `const ticket = deps.ticket ?? logOnlyTicketPorts(noteLine);` 临时改成
`deps.ticket ?? ticketPorts(host)`（并补 `ticketPorts` 的 import），跑
`bun run test packages/mutate/test/kick.test.ts` → **1 fail**，红在 `expect(existsSync(calls)).toBe(false)`：
注入的假 `paseo` 被真的 spawn 了，计数文件出现（`kick.test.ts` 那行当时是 `:764`）。
改回缺省实现后 26 pass / 0 fail。本轮除这一次反证外没有别的红。

没做成的事与原因：无。

门禁与测试结果：

| 命令                                  | 退出码 | 结果                                                   |
| ------------------------------------- | ------ | ------------------------------------------------------ |
| `bun run test packages/mutate/test`   | 0      | 356 pass / 0 fail，725 expect，18 files                |
| `bunx tsc --noEmit`                   | 0      | 无输出                                                 |
| `bun run coverage`                    | 0      | packages/mutate 行覆盖 98.24%（2007/2043），各包 ≥ 90% |
| `bun run gates:fast`（写 worklog 前） | 0      | 1099 pass / 0 fail，2508 expect，85 files              |
| `bun run gates:fast`（写 worklog 后） | 0      | 1099 pass / 0 fail，2508 expect，85 files              |

配套改动：版本 0.3.100 → 0.3.101（根 `package.json` + `bun run version:sync` 同步 5 个包 + `bun install`
更新 `bun.lock`）；`bun run build:mutate` 重建 `packages/mutate/dist`（dist 在本仓是入库的）。

交付 `HEAD` 短 sha：以 `.delivered` 里记录的值（= 本轮唯一提交的 `HEAD`）为准。

## 第 2 轮（2026-12-08）

做了什么：撤掉上一轮带的版本改动——`git checkout main -- package.json bun.lock packages/*/package.json`，
把这 7 份文件的版本退回 main 的 0.3.100；`dist` 没有动。

关键判断与理由：

- 版本号由 merge 写，交付里不许改 version：本轮只撤版本，代码与用例一行未改。
- `dist` 不需要重建：`grep -rn "0\.3\.10[01]" packages/*/dist` 0 命中，构建产物里没有版本字符串；
  没有版本相关的产物要回退，所以 `bun run build` 不跑、`dist` 不提交。
- 不动历史：撤销单独一条提交，不 amend、不压提交。
- 核对口径：`git diff main -- '*/package.json' package.json | grep -i version` 无输出（退出码 1），
  即版本与 main 一致。

没做成的事与原因：无。

门禁与测试结果：

| 命令                                | 退出码 | 结果                                      |
| ----------------------------------- | ------ | ----------------------------------------- |
| `bun run test packages/mutate/test` | 0      | 356 pass / 0 fail，725 expect，18 files   |
| `bun run gates:fast`                | 0      | 1099 pass / 0 fail，2508 expect，85 files |

交付 `HEAD` 完整 sha：以 `.delivered` 里记录的值（= 本轮撤销提交的 `HEAD`）为准。

## nit

上一轮评审的 4 条 nit，本轮不修（按约定 nit 不修、不登账），原文收在这里：

1. `packages/mutate/src/cli.ts:42` — 这条注入没有任何用例钉住：`test/cli.test.ts` 的 `cli(host, ["kick"])`
   只到「非主 worktree 早退」，没有用例走到 `host.ledger.addTask`。有人顺手删掉 `{ ticket: ticketPorts(host) }`，
   生产会静默退化成「只落日志」而测试全绿。修法：在 `test/cli.test.ts` 的 kickMain 组加一条
   `cli` 走主 worktree + 配置读不到 + `addTask` 计数为 1 的用例。
2. `worklog-1.1.md:31-38` — 验收表写的是 `gates:fast`，spec 验收 3 要的是 `bun run gates`，证据口径不一致。
   修法：补一行 `bun run gates` 的退出码与结果，或写明「未跑全量、由合并侧跑」。
3. `packages/mutate/test/kick.test.ts:44-53,766` — `specDirsOf()` 读固定 `/tmp/does-not-matter/docs/specs` 快照，
   而用例 root 是 `mkdtemp`，那条 `toStrictEqual(before)` 恒真（真正起作用的是 `existsSync(join(root, "docs"))`）。
   修法：删掉 `/tmp` 快照两行，或改成本用例 root 下 `docs/specs` 的快照。
4. `packages/mutate/test/kick.test.ts:723,773` — `process.env["PATH"]` 有 `finally` 还原，但 `rmSync(root, …)`
   写在末尾，断言一红就留 temp 目录与半成品 `bin/`。修法：把 `rmSync` 挪进 `finally`。

## 第 3 轮（2026-12-08）

做了什么：把生产开单口子的装配从 `cli` 挪到进程入口 `bin.ts`；`cli` 加第三个可选参数透传 `KickDeps`
（缺省 `{}`，即 `kickMain` 的 log-only 行为）；补一条经 `cli(host, ["kick"])`、主 worktree 的用例；
修掉「没通知」那条恒真断言。版本号未动。

关键判断与理由：

- **注入点必须在 `bin.ts`**：`packages/mutate/test/cli.test.ts` 本来就用 `cli(host, ["kick"])` 跑 kick，
  口子挂在 `cli` 等于把生产口子放进了测试必经的那一层；变异体把 `kick.ts` 的 `isMainWorktree` 护栏翻掉，
  就会走到 `ticketAfterFailure` → `ticketPorts` → 真写 spec + 真 `spawnSync paseo send`。
  挂在 `bin.ts` 后，测试进程里没有任何一行代码能构造出 `ticketPorts`。
- `cli` 只在 kick 分支透传 `deps`；`mutate` 分支不接受 `KickDeps`（`mutateMain` 有自己的 `argv`），
  所以多了这个参数也不给别的子命令开口子。
- 新用例注入的只有 `leasePort` / `heartbeat` / `env` / 时钟（都是与本条无关的基础设施），
  **不传 `ticket`**：`host.root` 用 `mkdtemp` 目录、故意不写 `stryker.conf.json`，走「配置读不到 → 开单」
  那一支；断言 `code === 1`、假 `paseo` 计数文件不存在、`<root>/docs` 不存在。
- nit 修法：原来那条 `expect(times("开单口未注入：没通知")).toBe(0)` 恒真（`createLedger` 已回失败，
  `notify` 走不到）。改成另起一条用例：`logOnlyTicketPorts` 只把 `createLedger` 换成回 `{ id: "t-1" }`，
  让流程真的走到 `notify`，断言「没通知」恰好一行且假 `paseo` 计数文件仍不存在。
- 反证（本轮 blocking）：把 `return kickMain(host, deps);` 临时改回
  `return kickMain(host, { ticket: ticketPorts(host), ...deps });` 并补 import，跑
  `bun run test packages/mutate/test/cli.test.ts` → 1 fail，红在 `expect(existsSync(calls)).toBe(false)`。
  改回后 57 pass / 0 fail。本轮除这一次反证外没有别的红。

没做成的事与原因：无。

门禁与测试结果：

| 命令                                | 退出码 | 结果                                                   |
| ----------------------------------- | ------ | ------------------------------------------------------ |
| `bun run test packages/mutate/test` | 0      | 358 pass / 0 fail，729 expect，18 files                |
| `bunx tsc --noEmit`                 | 0      | 无输出                                                 |
| `bun run coverage`                  | 0      | packages/mutate 行覆盖 98.24%（2009/2045），各包 ≥ 90% |
| `bun run gates:fast`                | 0      | 1101 pass / 0 fail，2512 expect，85 files              |

`dist` 已重建（`bun run build:mutate`：`dist/bin.js`、`dist/cli.d.ts`、`dist/cli.js`、`dist/kick.d.ts`）。
`test/examples-app.test.ts` 单独跑会红（示例 app 的依赖要先 `bun run example:install`）；跑了 `gates:fast`
之后绿，与本单改动无关。

交付 `HEAD` 完整 sha：以 `.delivered` 里记录的值（= 本轮提交的 `HEAD`）为准。

## nit

第 3 轮评审的 1 条 nit，本轮已修（属 blocking 单里点名的同一条），不另登账：

- `packages/mutate/test/kick.test.ts:772` — `expect(times("开单口未注入：没通知")).toBe(0)` 恒真，
  要钉「有 agentId 也不外发」得让 `createLedger` 回成功。已按此改成单独一条用例（见第 3 轮「nit 修法」）。
