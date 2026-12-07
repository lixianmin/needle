# worklog 1.2 — 多配置逐份印分数 / 去掉 `--ignoreStatic` / 两条 nit

## 第 1 轮（2026-12-07）

做了什么：多配置时 `mergedScope` 不再给合并门槛，`MutationOutcome` 带上每份配置自己的
分数 / 门槛 / 退出码，摘要与开单逐份印；去掉 diff 车道的 `--ignoreStatic`；改掉两条 nit。

关键判断与理由：

- **合并分与最小门槛不可比**（blocking）：`facts.score` 是各配置分桶相加，`facts.breaking`
  原来取最小 break。honox 93.7 / logo 85.5 时摘要会印「分数 93%（门槛 85.5）+ 未过」，
  开单正文又写死「分数 ≥ 门槛即通过」——读者只能把它当工具故障关掉。修法是让合并的两个数
  不再并列出现：`mergedScope` 在多配置时返回 `break: null`，单配置行为不变。
- **逐份印的来源是配置自己的退出码**：`MutationOutcome` 新增 `scopes`，每项
  `{ file, score, breaking, code }` 由 `runConfig` 就地产生（`mergeOutcomes` 只做拼接）。
  摘要印 `- 分数：<配置名> 分数 X / 门槛 break Y / 通过|未过`，spec / 台账正文同样逐份印；
  标题只写「几份未过 + 配置名」，不给一个会被误读的合并分。判定仍由各配置自己的 `code`
  决定（合并 `code` 取最差，逻辑没动）。
- **单配置保持原样**：`scopes` 只有一条时摘要与开单仍走原来那一行
  `分数 70.00%（门槛 break 85）`，标题、判定口径文案都不变。
- **`--ignoreStatic` 作废**：本仓配置是 command runner + `coverageAnalysis: "off"`，
  Stryker 的 `options-validator` 会因两者冲突直接抛 `ConfigError`，diff 车道根本起不来。
  从 `strykerArgs()` 删掉该参数，`LaneArgs.lane` 一并删掉（只给它用）；`MutationRun.lane`
  保留，作为「这是看护者收窄轮」的标记传给调用方与用例。
  worklog 记一笔：AGENTS.md §11.2.8 的 `ignoreStatic` 车道差异作废。
- **两条 nit**：`worklog-1.1.md` 里「`.delivered` 写的是最新 HEAD」改成直接写 sha（交付里
  没有该文件）；`test/mutate-host.test.ts` 三条 `toMatchObject({ ok: false })` 改成
  `toStrictEqual`，把 `reason` 也钉住。
- `test/stryker-configs.test.ts` 的 50 / 99 fixture 现在明确断言「一份过一份不过」：
  `outcome.scopes` 逐份 `{ score, breaking, code }`，同时断言 `--only` 那条不再带
  `--ignoreStatic`。

没做成的事与原因：

- `prepareTree` 并发装依赖（同一台机器两个 worktree 同时 `bun install examples/honox-app`）
  按派单要求留给 2.2，本轮不修。

门禁与测试结果：

| 命令                                                                                 | 退出码 | 结果                                |
| ------------------------------------------------------------------------------------ | ------ | ----------------------------------- |
| `bunx tsc --noEmit`                                                                  | 0      | 无输出（先 `bun install` 修好链接） |
| `bun run test …summary …ticket …mutate-args …stryker-configs …kick test/mutate-host` | 0      | 147 pass / 0 fail，6 files          |
| `bun run gates:fast`                                                                 | 0      | 1096 pass / 0 fail，85 files        |
| `bunx prettier --check …/worklog-1.1.md`                                             | 0      | Code style 一致                     |
| `bunx prettier --check …/worklog-1.2.md`                                             | 0      | Code style 一致                     |

环境记录：开工时 `bunx tsc --noEmit` 报一堆 `Cannot find module 'hono'`——本 worktree 的
`node_modules` 是指向主仓的符号链接，链接失效；`bun install` 之后转绿（`gates:fast` 第一步
就是它）。与本次改动无关。

交付 `HEAD` 短 sha：`c583d1f`（代码提交；本行所在的 worklog 提交在它之后）。
