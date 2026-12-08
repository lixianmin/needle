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

## 第 2 轮（2026-12-08）

做了什么：把入口那行装配收成 `cli.ts` 的 `main(host, argv, deps)`（内部过滤 `--host` 再调
`cli(host, rest, { ...deps, ...kickDepsOf(host) })`），`bin.ts` 只调 `main`；补一条用例断言走 kick 时
`ticket` 已装上（假 `paseo` 计数 1 + 假 `ledger.addTask` 记录 + spec 真落盘），并反证；两条 nit 的
`rmSync` 进 `finally`。

评审 blocking 逐条：

- **blocking 1（入口调用无用例）**：confirmed。`kickDepsOf` 只钉函数体，删掉入口的实参就回到 log-only。
  已修：装配收进 `main`，`bin.ts` 只剩 `process.exit(await main(host, argv))`；新用例
  `main：kick 走的是生产口子（真写 spec、真开单、真发一次通知）` 从入口跑完整四步。
- **blocking 2（`cli.test.ts` 的 `rmSync` 整段丢了）**：confirmed。上一轮把 `rmSync` 从断言后拿掉，
  却只把它补进了 `kick.test.ts` 的一处。已在恢复 `PATH` 的同一个 `finally` 里加回
  `rmSync(root, { recursive: true, force: true })`。

关键判断与理由：

- **`main` 留第三个 `deps` 参数（默认 `{}`）**：评审给的签名是 `main(host, argv)`，但要走完整开单流程的
  用例必须换掉 `leasePort` 与 `heartbeat`（缺省 `heartbeat` 起真心跳 Worker，`leasePort` 会对 `kv.test`
  真发请求）。所以 `deps` 只给用例换锁与心跳，**开单口子由 `main` 自己压上**：
  `{ ...deps, ...kickDepsOf(host) }` 里 `kickDepsOf` 在后，调用方传 `ticket` 也顶不掉。
- **`--host` 过滤从 `bin.ts` 挪进 `withoutHostFlag`**：入口可测的前提是这一段也进来；`bin.ts` 现在只剩
  「读 argv → 装宿主 → 调 `main`」。
- **`kick.test.ts` 的两条用例断言改成在 `try` 里跑**（nit 3）：它们要读 `root` 下的 `kick.log` / 计数文件，
  `rmSync` 进 `finally` 就必须先读完——所以断言整体进 `try`，`finally` 只恢复 `PATH` 与删目录。
  `cli.test.ts:157` 那条本轮没动，断言仍留在 `finally` 之后（第 3 轮修，见下）。

反证（临时把入口第三个实参去掉）：把 `main` 的函数体改成 `return cli(host, withoutHostFlag(argv));`，跑
`bun run test packages/mutate/test/cli.test.ts -t "main："` → **1 fail**：红在
`readFileSync(calls)`，`ENOENT …/paseo-calls.log`（log-only 不 spawn），同一条用例前面的 `specs` / `added`
两条断言也没东西可查。改回 `{ ...deps, ...kickDepsOf(host) }` 后 51 pass / 0 fail。

没做成的事与原因：无。

门禁与测试结果：

| 命令                                                           | 退出码 | 结果                                                           |
| -------------------------------------------------------------- | ------ | -------------------------------------------------------------- |
| `bun run test packages/mutate/test/cli.test.ts …/kick.test.ts` | 0      | 51 pass / 0 fail，124 expect，2 files                          |
| `bunx tsc --noEmit`                                            | 0      | 无输出（中途 `node_modules/@needle/*` 断链，非代码问题，见下） |
| `bun run build:mutate`                                         | 0      | 只改 `dist/bin.js`、`dist/cli.js`、`dist/cli.d.ts`             |
| `bun run gates:fast`                                           | 0      | 1105 pass / 0 fail，2527 expect，85 files                      |

口径说明（评审 nit 4）：spec 验收写的是 `bun run gates`，本轮跑 `gates:fast` + `tsc` + `coverage` +
`build:mutate`，没跑的两步与本次改动无关：`bun run example:typecheck` 查的是 `examples/honox-app`，
`node test/smoke/node.mjs` 只 import `packages/logo/dist` 与 `packages/shell/dist`，两处都
`grep -rn "@needle/mutate" examples/ test/smoke` 0 命中；改动只在 `packages/mutate` 的 cli 与两条测试，
故等价。完整门禁交给评审跑。

环境注记：评审树的 `bun install` 把本 worktree 的 `node_modules/@needle/*` 改指到已删的
`.git/review-trees/…`，`bunx tsc --noEmit` 一度报 `Cannot find module '@needle/mutate'`；重跑
`bun install` 后链恢复、`tsc` 无输出。与代码无关，`bun.lock` 无改动。

交付 `HEAD` 短 sha：以 `.delivered` 里记录的值（= 本轮唯一提交的 `HEAD`）为准。

## nit

- `kick.test.ts:775`、`kick.test.ts:812`（评审 nit 3）：两处 `rmSync` 在断言之后，一红就留 temp 目录。
  本轮已修：两条用例的断言整体进 `try`，`rmSync` 进 `finally`。
- `worklog-1.1.md:52-54`（评审 nit 4）：门禁口径与 spec 不一致。本轮已在「第 2 轮」补口径说明
  （见上方「口径说明」一段）。

## 第 3 轮（2026-12-08）

做了什么：`cli.test.ts` 那条缺省口子的三条断言（`code` / `calls` / `docs`）整体移进 `try`；补一条钉
spread 顺序的用例（`deps` 里塞 log-only `ticket`，断言生产口子仍赢）；`kick.test.ts` 的 `specDirsOf` 快照
前先放哨兵目录；更正第 2 轮那句措辞。源码一行未改（`src/cli.ts`、`src/bin.ts` 与上一轮提交一致）。

评审 blocking 逐条：

- **blocking（`cli.test.ts:172-181` 断言变成恒真）**：confirmed，是本轮（第 2 轮）自己造的：`rmSync` 进
  `finally` 之后，`existsSync(calls)` / `existsSync(join(root, "docs"))` 跑在已删的 `root` 上，恒 `false`。
  已修：三条断言整体进 `try`，`finally` 只恢复 `PATH` 与删目录，与同文件 `main`、
  `kickDepsOf：notify` 两条的写法一致。

nit 逐条：

- nit 1（`cli.ts:70` 注释无钉）：已补用例 `main：deps 里塞的 ticket 顶不掉生产的开单口子`——`deps` 传
  `logOnlyTicketPorts`，断言 `added` 1 条、假 `paseo` 起一次、log-only 一行也没落。
  **反证**：把 spread 倒成 `{ ...kickDepsOf(host), ...deps }`，跑
  `bun run test packages/mutate/test/cli.test.ts -t "deps 里塞的 ticket"` → **1 fail**，红在
  `readFileSync(calls)` 的 `ENOENT`（log-only 不 spawn）；改回后 52 pass / 0 fail。
- nit 2（`specDirsOf(root)` 快照恒空）：改成开跑前先在 `root/docs/specs` 放一个 `sentinel` 目录再快照，
  「多写一份 spec」现在会被比出来；同一条里原来的 `existsSync(join(root, "docs"))` 随之删掉——哨兵就是
  为了让 `docs` 存在而放，再断言「`docs` 不存在」会自相矛盾。
- nit 3（worklog 措辞）：第 2 轮那句改成「`kick.test.ts` 的两条用例……；`cli.test.ts:157` 那条本轮没动，
  断言仍留在 `finally` 之后」，本轮把那条也修了。

没做成的事与原因：无。

门禁与测试结果：

| 命令                                                           | 退出码 | 结果                                                      |
| -------------------------------------------------------------- | ------ | --------------------------------------------------------- |
| `bun run test packages/mutate/test/cli.test.ts …/kick.test.ts` | 0      | 52 pass / 0 fail，126 expect，2 files                     |
| `bunx tsc --noEmit`                                            | 0      | 无输出（先重跑 `bun install`，断链原因见第 2 轮环境注记） |
| `bun run gates:fast`                                           | 0      | 1106 pass / 0 fail，2529 expect，85 files                 |

`dist` 无需重建：本轮没改源码，`bun run build:mutate` 的产物与上一轮提交一致。

交付 `HEAD` 短 sha：以 `.delivered` 里记录的值（= 本轮唯一提交的 `HEAD`）为准。

## nit（第 3 轮）

- `cli.ts:70`（评审 nit 1）：注释「`deps` 传什么都不顶掉它」无用例钉 spread 顺序。本轮已补用例，
  反证 red（上面「nit 逐条」里有原文）。
- `kick.test.ts:735-737`（评审 nit 2）：`specDirsOf(root)` 的 before/after 恒为 `[]`。本轮改成先放
  `sentinel` 再快照。
- `worklog-1.1.md` 第 2 轮措辞（评审 nit 3）：已更正为「只改了 `kick.test.ts` 两条」。
