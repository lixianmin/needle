# worklog 1.1 — `packages/mutate` 补齐（inPlace / 多配置）+ 本仓接入

## 第 1 轮（2026-12-07）

做了什么：包里加 `--inPlace` / 多配置循环 / 每配置独立 `incrementalFile` 的读取与校验、`--force`；
新增 `scripts/mutate-host.ts` + `scripts/mutate-kick.ts`，四个 `mutate*` 脚本改走 `bunx needle-mutate`；
删掉 `scripts/mutate-diff.ts` 那份重复的 diff 实现。

关键判断与理由：

- **`--inPlace` 从配置读**（A.1）：`strykerArgs()` 只看 `LaneArgs.inPlace`，值来自 `readStrykerConfig`
  读出的 `inPlace`。CLI 不再要求调用方手写。现有两份配置补了 `"inPlace": true`——不加时 TS 7 原生
  没有 `ts.parseConfigFileTextToJson`，Stryker 沙盒改写 tsconfig 直接抛 `TypeError`（spec 已实测）。
- **多配置**（A.2）：`strykerConfigFiles()` glob 根目录 `stryker*.conf.json`（字典序，主配置在前），
  `readStrykerConfigs()` 逐个读。每份配置单独一次 `stryker run <配置名>`，报告与日志按配置名分开：
  主配置仍是 `reports/<时刻>/mutation.json` / `stryker.log`（kick 的 `reportPath` 因此不用改），
  其余是 `mutation.<后缀>.json` / `stryker.<后缀>.log`。不这么分，第二份配置会覆盖第一份现场。
- **独立 `incrementalFile`**（A.2）：`incremental: true` 却没写 `incrementalFile` 直接抛（否则多份配置
  共用 stryker 的缺省增量文件，静默命中别人的缓存）；两份配置写同一个文件也抛，报错点名两份文件。
- **`--mutate` 按配置分流**：`--only` / diff 车道的文件列表是**所有配置范围的并集**（A.3），进
  `configTargetsOf()` 后按每份配置自己的 `mutate` glob 再过滤一次。不这样做，logo 的文件会被喂给
  honox 配置的 `commandRunner`，白跑一趟还可能把「没有产出报告」念成失败。
- **合并结论**：退出码取最差、分桶相加、存活清单取并集；任何一份没产出报告时合并后 `tally = null`
  （缺一份报告不能念成一个分数）。
- **`--force`**：`parseArgs` 新增该开关（`mutate:full` 用它，spec B.3 的脚本里就有），只许全量车道；
  与 `--diff` 一起用直接拒——diff 车道的分数不与全量可比。
- **kick 的候选范围**：从「只读主配置」改成「所有配置 `mutate` 的并集 + 最严的 `break`」。
  不改的话，2.1 加上三份配置后，只动 logo/got 的合并会被判「无候选、直接通过」。
- **`@needle/mutate` 进根 devDependencies**：`bunx needle-mutate` 在本仓原本 404（`node_modules/.bin`
  里没有这个 bin，因为根 package.json 没依赖这个 workspace 包）。不加依赖，B.3 的四个脚本一个都跑不起来。
- **`isMainWorktree` 判据**：`dirname(--git-common-dir) === --show-toplevel`。实测本机主仓是
  `.git` / `<根>`（相对路径按根 resolve），worker 树是 `<主仓>/.git` / `<worker 根>`，只有主树相等。
- **台账去重标记整行严格相等**：键会互为前缀（`dryrun:<用例名>` 加过后缀就是另一个键的超串），
  `includes` 会把两个键认成一张单。
- **日志落 `.worktree/.orch/mutate.log`**，并把 `.worktree/` 写进 `.gitignore`：否则跑一轮工作树就脏。
- **`prepareTree` 装示例 app 依赖**（spec C2）：`examples/honox-app` 自带 lockfile、不在 workspace，
  它自己的 `node_modules` 不在就 `bun install --frozen-lockfile`（已装过什么都不做，装不上就抛）。
  `mutateMain` 开跑前调一次 `host.prepareTree`（`--only` / `--diff` / 全量三条路径都覆盖），
  否则 `cd examples/honox-app && bun test` 那条命令会整轮丢报告。配置本身属于 2.1。
- **现有两份 stryker 配置**：`reporters` 补 `"json"`（不补则永远没有 `mutation.json`，包会按「没跑成」
  收口，验收 1/2 不可能过）、`incremental: true` + 各自独立 `incrementalFile`（验收 2）。

**A.4 两份 diff 实现的差异**（先写清，再决定收敛哪份）：

| 面       | `scripts/mutate-diff.ts`（已删）                        | 包内 `mutation-diff.ts` + `diff.ts`（保留）    |
| -------- | ------------------------------------------------------- | ---------------------------------------------- |
| 基线缺省 | `origin/main`                                           | `main`                                         |
| 改动口径 | `git diff --name-only <base>`：**含未提交的工作区改动** | 只认已提交的 `<base>...HEAD`                   |
| 范围     | 按包目录前缀现写死，排除 `types.ts`                     | 各配置 `mutate` 的 glob，含 `!` 排除项         |
| 锁       | 不拿锁                                                  | 同一把 KV 单槽锁，`--wait` 每秒轮询            |
| 退出码   | 永远 0（只报存活，不做判定）                            | 各配置自己的 `thresholds.break`，低于门槛退 1  |
| 报告     | 固定 `reports/mutation/mutation.json`                   | `reports/<时刻>/mutation[.<后缀>].json` + 回执 |

收敛到包内那份：`mutate:diff` 已经改走包，scripts 版留着只剩「退出码永远是 0」这个容易被误当门禁的
行为，与 spec 的「未提交改动不覆盖」回执冲突。同时删掉只测它的 `test/mutate-diff.test.ts`。

没做成的事与原因：

- **验收 1 / 2 / 3 的实跑没做**：本仓门禁禁止 worker 触发变异（连 `bun -e` 里带 stryker 关键词都被拒），
  所以「首轮产出报告」「第二轮命中增量」「kick 在主 worktree 跑一轮」需要 merge / 编排者触发。
  本轮改用注入假 stryker 的单测钉住对应分支（多配置循环、每配置独立报告与日志、`--force` 透传、
  缺一份报告时 `tally = null`），宿主用假 fetch / 假 git 钉住四个口子。
- **验收 1 的「5 份报告」**还缺 2.1 的三份配置（got / shell / mutate）。现有两份已改成能产 json 报告。
- **版本 patch 没 bump**（AGENTS §11.5）：留给编排者统一做，避免和 2.1 / 3.1 抢同一批文件。

门禁与测试结果：

| 命令                                      | 退出码 | 结果                                        |
| ----------------------------------------- | ------ | ------------------------------------------- |
| `bun test packages/mutate`                | 0      | 346 pass / 0 fail，691 expect，18 files     |
| `bun test test/mutate-host.test.ts`       | 0      | 16 pass / 0 fail，53 expect，1 file         |
| `bunx tsc --noEmit`                       | 0      | 无输出                                      |
| `bun run coverage`                        | 0      | 每个包 ≥ 90%（mutate 98.22%，1932/1967 行） |
| `bun run gates:fast`                      | 0      | 1088 pass / 0 fail，2470 expect，85 files   |
| `bun run gates:fast`（rebase 到 main 后） | 0      | 1089 pass / 0 fail，2474 expect，85 files   |

rebase 说明：开发期间 `main` 前进了两个提交（honox overlay + 本单 spec 补 C2），已 `git rebase main`，
无冲突。rebase 后 `test/build-fresh.test.ts` 的 mtime 判据报了一次 `packages/honox/dist` 比源码旧
（重写文件带来的 mtime 变化，与本单改动无关），`bun run build:honox` 重跑后该项转绿，内容无变化。

交付 `HEAD` 短 sha：`3014889`（当时压成一条提交后的 HEAD；第 4 轮评审指出这里写成「见
`.delivered`」而交付里没有该文件，已改成实际 sha）。

## 第 2 轮（2026-12-07）

做了什么：按 §14 把根 `package.json` 的 patch 从 `0.3.99` 抬到 `0.3.100`（只 +1 patch），
`bun run version:sync` 同步了五个包的版本，`bun install` 刷新 `bun.lock`；其余代码一字未改。

关键判断与理由：只动版本号：这一轮是编排者补的命令，与 1.1 的功能范围无关；`minor` 不动。

没做成的事与原因：无。

门禁与测试结果：

| 命令                   | 退出码 | 结果                                      |
| ---------------------- | ------ | ----------------------------------------- |
| `bun run version:sync` | 0      | 更新 5 个包，全部 `0.3.100`               |
| `bun run gates:fast`   | 0      | 1089 pass / 0 fail，2474 expect，85 files |

交付 `HEAD` 短 sha：`3014889`（同上：第 4 轮把「见 `.delivered`」改成实际 sha）。

## 第 3 轮（2026-12-07）

做了什么：核对现状后确认上一轮的版本 bump 已在 `3014889` 里落地（`package.json` 与五个 workspace 包
都是 `0.3.100`，`version:sync` 复跑输出「无需改动」），本轮只补跑门禁、复核上一轮遗留风险、写 worklog
与 `.delivered`，代码与版本号一字未改。

关键判断与理由：

- **不重复 bump**：`0.3.99 → 0.3.100` 已经在 `HEAD` 的提交里，再 +1 会变成 `0.3.101`，与本 change
  一次 +1 的约定冲突；用 `bun run version:sync` 复跑验证「已同步」（退出码 0、无改动）代替重做。
- **`main` 未前进**：`git rev-list --count HEAD..main` 为 0，`git merge-base --is-ancestor main HEAD` 退出码 0，
  无需 rebase；worklog 用 `git commit --amend --no-edit` 并进原提交，交付仍是一条提交。
- **遗留风险复核（stryker 多配置路径），只做静态复核，实跑解锁后仍要验**：
  - 配置 glob `/^stryker.*\.conf\.json$/u` 会命中 2.1 要加的 `stryker.<包>.conf.json`，
    `sort()` 后 `stryker.conf.json` 排最前（`stryker.c…` < `stryker.g…`），主配置稳定在首位。
  - 每份配置单独一次 `stryker run <配置文件名>`（`strykerArgs` 把配置名放在 `run` 之后），
    报告 / 日志按 `configSuffix` 分开：主配置 `mutation.json`，其余 `mutation.<后缀>.json`，
    与 `kick.ts:260` 读的 `reports/<时刻>/mutation.json` 对得上（kick 只看主配置那一份）。
  - 逐份跑是串行的：`rmSync(reportFile)` → 跑 → 复制进轮次目录 → 删掉临时落点，
    所以多配置共用同一个 stryker `jsonReporter.fileName`（都是 `reports/mutation/mutation.json`）不会互相踩。
  - 未验证到的点（记下来给实跑那一轮）：`--only` 只命中非主配置时，合并结果的 `reportPath` 是
    `mutation.<后缀>.json`，而 `pruneStrykerLogs` 的成功判据仍写死找 `mutation.json`，那一轮不会清理旧日志；
    这份判据只影响日志保留，不影响分数与退出码。

没做成的事与原因：**没有实跑 stryker**——资源闸禁止 worker 触发变异，多配置的端到端验收（首轮产出五份报告、
第二轮命中增量）仍需 merge / 编排者触发。

门禁与测试结果：

| 命令                                                                              | 退出码 | 结果                                      |
| --------------------------------------------------------------------------------- | ------ | ----------------------------------------- |
| `bun run version:sync`                                                            | 0      | 「version:sync 无需改动」                 |
| `bunx tsc --noEmit`                                                               | 0      | 无输出                                    |
| `bun run gates:fast`                                                              | 0      | 1089 pass / 0 fail，2474 expect，85 files |
| `bun run test packages/mutate test/mutate-host.test.ts test/version-lock.test.ts` | 0      | 365 pass / 0 fail，756 expect，20 files   |

交付 `HEAD` 短 sha：`60bc366`（第 3 轮把 worklog 并进同一提交，sha 从 `3014889` 变为 `60bc366`；
这里先前误写 `3014889`，第 4 轮改正）。

## 第 4 轮（2026-12-07，评审 FAIL 后修 blocking + nit）

做了什么：修掉 blocking（`--only` 分支丢 `force`）与三条低成本 nit（`mutation-diff.ts` 头注释、
`incrementalFile` 撞车按解析后的路径比、worklog 两处「见 `.delivered`」改成实际 sha），各配一条用例。

关键判断与理由：

- **blocking 选「带上 force」而不是「拒掉 `--only` + `--force`」**：`--only` 是单文件短跑，最常见的用法
  正是「只改了测试文件、要重跑这一个文件」，这时最需要的就是不命中增量缓存；拒掉会把开关从最有用
  的场景里拿走，还要改掉 `test/mutate-args.test.ts` 里已有的期望。改动是 `mutateMain` 的 `--only`
  分支多传一个 `force`，`parseArgs` 不动。
- **`incrementalFile` 撞车按 `resolve(root, file)` 比**：`./reports/inc.json` 与 `reports/inc.json`
  是同一个文件，按原文比会放过它，等于留了第二条静默串缓存的路。报错文案仍打配置里写的原文，
  点名的还是人写的那串字符，不改。
- **defer 那条（多配置下非主配置的 `reportPath` / `logPath` / `pruneStrykerLogs` 判据）本轮没动**：
  评审已把它交给后续单（2.1 加三份配置后才会真的触发），worklog 第 3 轮那条记录保留。
- **版本号没动**：已是 `0.3.100`，本 change 只 +1 一次。

门禁与测试结果：

| 命令                                                                  | 退出码 | 结果                                         |
| --------------------------------------------------------------------- | ------ | -------------------------------------------- |
| `bun run test packages/mutate/test/lock-run.test.ts …stryker-configs` | 0      | 58 pass / 0 fail，131 expect，2 files        |
| `bun run test packages/mutate test/mutate-host.test.ts`               | 0      | 364 pass / 0 fail，747 expect，19 files      |
| `bun run build:mutate`                                                | 0      | `dist` 重编译（`mutation-diff.*`、`run.js`） |
| `bunx tsc --noEmit`                                                   | 0      | 无输出                                       |
| `bun run gates:fast`                                                  | 0      | 1091 pass / 0 fail，85 files                 |
| `bunx prettier --check …/worklog-1.1.md`                              | 0      | Code style 一致                              |

环境记录：`bun run build:mutate` 之后 `bunx tsc --noEmit` 一度报 `Cannot find module '@needle/mutate'`——
本 worktree 的 `node_modules` 是指向主仓 `node_modules` 的符号链接，里面 `@needle/*` 的链接还指着
已被清掉的评审树（`review-trees/…--1.1-60bc3669`）。`bun install` 重建链接后转绿，与本单改动无关。

交付 `HEAD` 短 sha：`bf5cb97`（代码提交；worklog 这行本身在它后面的一条提交里，`.delivered`
写的是最新 `HEAD` 的完整 sha）。

## nit

评审 `### nit` 里本轮不修的两条，登记在此（不修、不登账）：

- **nit（评审第 5 条）**：`run.ts` 的 diff 车道并集带 `!` 排除项时，一份配置的排除会误伤另一份
  配置的范围。今天两份配置的范围不重叠，不触发；真要修得把「并集求交」换成「按配置各自求交再合并」，
  属于车道语义改动，不在本轮低成本范围内。
- **nit（评审第 7 条）**：`prepareExampleDeps` 的「装不上就抛」与真正调 `bun install` 那条路径没有用例
  （现有两条只测「没 lockfile」「已装过」）。补它要跑真的包管理器或把 spawn 抽成可注入的口子，
  前者进测试套件太慢，后者是接口改动，留给后续单。
- 已修的三条（评审第 3、4、6 条）见上一节：`mutation-diff.ts` 头注释、`incrementalFile` 归一化比较、
  worklog 里两处「见 `.delivered`」改成实际 sha。
