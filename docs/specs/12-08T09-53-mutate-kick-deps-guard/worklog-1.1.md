# worklog 1.1 — 钉住生产开单口子的装配

## 第 1 轮（2026-12-08）

做了什么：把 `bin.ts` 那行 `{ ticket: ticketPorts(host) }` 提成 `cli.ts` 导出的 `kickDepsOf(host)`，
`bin.ts` 改调它；补三条用例直接钉 `kickDepsOf(host)` 装出来的口子（写 spec / 建台账带标题与正文 /
真起一次 `paseo send`）；顺手修两条 nit（`specDirsOf()` 改读本用例 `root`、两处 `rmSync` 挪进 `finally`）。

关键判断与理由：

- **装配套在 `cli.ts`，不在 `bin.ts`**：`bin.ts` 是 `process.argv` 直跑的入口，用例进不去；
  `kickDepsOf(host)` 留在 `cli.ts` 就能被直接调用。`bin.ts` 只留一行 `cli(host, filtered, kickDepsOf(host))`，
  「生产的开单口子」这个事实现在有可执行的断言钉着，不再是注释里的承诺。
- **`cli` 的缺省 `deps` 仍是 `{}`**：没把 `kickDepsOf` 做成 `cli` 的缺省参数——那等于把生产口子放回缺省路径，
  用例从 `cli` 进 `kick` 就会真发通知（12-07 那次事故的形状）。缺省仍是 `kickMain` 里的 `logOnlyTicketPorts`。
- **三条用例分开写，不合并成一条**：反证时三条各自红在自己那一条断言上，红点能定位到哪个口子丢了，
  一条合写只能看到第一处失败。
- **注释同步改**：`cli.test.ts:122` 那条用例原名「kick 不进生产开单口……口子只在 bin.ts 装」超出了它实际
  断言的（缺省口子不 spawn、不写 docs）范围，改成「kick 的缺省口子不开单（不起子进程、不写 docs）」；
  「口子只在 bin.ts 装」这件事现在由新的 `kickDepsOf` 用例承接。
- **notify 用 PATH 上的假 `paseo` 计数**，不给 `ticketPorts` 加 runner 注入参数：spec 的约束是「不动
  `ticketPorts` 形状」，`tickets.test.ts` 里 notify 的两条用例本来也是这么做的，照抄同一模式。
- **`specDirsOf(root)` 改成必填参数**：原来读死 `FAKE_ROOT = /tmp/does-not-matter`，那个目录不存在时
  before / after 都是空数组、`toStrictEqual` 恒真；现在读本用例 `mkdtemp` 出来的 `root`，
  快照与断言说的是同一个目录。
- **`rmSync` 挪进 `finally`**：`cli.test.ts` 那条本来有 `try/finally` 恢复 `PATH`，`rmSync` 补进同一个
  `finally`；`kick.test.ts` 的 `runKick / maxRounds` 那条包一层 `try/finally`。断言红了不再留 temp 目录。
- **`packages/mutate/dist` 重建并提交**：dist 在本仓入库（上一单同样处理），`bun run build:mutate`
  只动了 `dist/bin.js`、`dist/cli.js`、`dist/cli.d.ts` 三份，与 src 改动对得上。

反证（临时把口子换成 log-only）：把 `kickDepsOf` 的函数体临时改成
`return { ticket: logOnlyTicketPorts(() => undefined) };`（并补 `logOnlyTicketPorts` 的 import），
跑 `bun run test packages/mutate/test/cli.test.ts -t "kickDepsOf"` → **3 fail / 0 pass**：

- `kickDepsOf：writeDocs 把 spec 与 tasks 落到仓库里` —— 红在第二个 `readFileSync`：`ENOENT …/docs/specs/c/spec.md`，
  log-only 的 `writeDocs` 回 `null`（说成功）但没落盘。
- `kickDepsOf：createLedger 带标题与正文去建台账条目` —— 红在 `toStrictEqual({ id: "t-1" })`：
  收到 `{ id: null, failure: "开单口未注入：没有外发" }`。
- `kickDepsOf：notify 真起一次 paseo send（计数 1）` —— 红在 `toBeNull()`：收到 `"开单口未注入：没有外发"`。

改回 `ticketPorts(host)` 后三条全绿。除这一次反证外本轮没有别的红。

没做成的事与原因：无。

门禁与测试结果：

| 命令                                                           | 退出码 | 结果                                                              |
| -------------------------------------------------------------- | ------ | ----------------------------------------------------------------- |
| `bun run test packages/mutate/test/cli.test.ts …/kick.test.ts` | 0      | 50 pass / 0 fail，117 expect，2 files                             |
| `bunx tsc --noEmit`                                            | 0      | 无输出（首轮报过 `bin.ts` 的 `ticketPorts` 未用，删 import 后过） |
| `bun run coverage`                                             | 0      | packages/mutate 行覆盖 98.24%（2012/2048），各包 ≥ 90%            |
| `bun run gates:fast`（写 worklog 前）                          | 0      | 1104 pass / 0 fail，2520 expect，85 files                         |
| `bun run build:mutate`                                         | 0      | 只改 `dist/bin.js`、`dist/cli.js`、`dist/cli.d.ts`                |
| `bun run gates:fast`（写 worklog 后再跑）                      | 0      | 1104 pass / 0 fail，2520 expect，85 files                         |

交付 `HEAD` 短 sha：以 `.delivered` 里记录的值（= 本轮唯一提交的 `HEAD`）为准。
