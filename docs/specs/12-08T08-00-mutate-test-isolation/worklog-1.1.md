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
