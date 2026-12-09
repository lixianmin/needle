<!-- change-id: 12-07T12-07-mutation-kick-wiring created: 2026-12-07T12:07:00.000+08:00 -->

# 把变异测试接进本仓（合并后 kick + 默认增量）

## 背景

2026-12-07 核实：本仓**没有任何变异测试在跑**。

- `@needle/mutate`（412ed69 合入）是判定与流程的包，但本仓没有 `scripts/mutate-host.ts`，
  包的 `bin.ts` 强制 `--host`，所以本仓跑不动它。
- foreman 的合并作业（`orch/jobs/merge/land.ts`）只在 `contract.features.mutation === true` 时
  踢 `bun run mutate:kick`，且起子进程前会同步检查两件事：`package.json` 有 `mutate:kick` 脚本、
  `scripts/mutate-kick.ts` 存在。本仓 `.pi/orch.json` 是 `features.mutation: false`，两个东西都没有。
- 结果：每次合并后的「旁路看护」根本没发生，`packages/got` / `packages/shell` / `packages/mutate`
  三个包连 stryker 配置都没有。

人类 2026-12-07 目标（原话要点）：变异测试要能找出问题；本仓要有，别的项目接入也走同一套代码；
每次合并 kick 一把；全量太慢跑不动，必须增量。

## 参考实现

`/Users/xmli/me/code/foreman` 的 `scripts/mutate-host.ts` + `scripts/mutate-kick.ts` +
`package.json` 的 `mutate` / `mutate:diff` / `mutate:kick` 三个脚本。**照它做，不另起炉灶**。

## 范围

### A. `packages/mutate` 补齐（包要能服务本仓与其它仓）

1. **`--inPlace` 由配置决定**。`stryker*.conf.json` 里加 `"inPlace": true`；`strykerArgs()`
   读配置后把 `--inPlace` 拼进 argv。CLI 不再要求调用方手写。
   理由（2026-12-07 实测）：TS 7 native 没有 `ts.parseConfigFileTextToJson`，不加 `--inPlace`
   时 Stryker 沙盒改写 tsconfig 直接抛 `TypeError`；源码 `ts-config-preprocessor.js` 首行就是
   `if (this.options.inPlace) return;`。
2. **多配置**：按根目录 glob `stryker*.conf.json` 逐个跑（现在是硬编码两份），每个配置独立的
   `incrementalFile`，避免 honox / logo / got / shell / mutate 互相踩缓存。
3. **`readStrykerConfig(root, file?)`** 支持指定配置文件；`--diff` 车道的范围取所有配置的并集。
4. **删掉重复实现**：`scripts/mutate-diff.ts` 与包内 `mutation-diff.ts` 并存，`mutate:diff`
   改走包（若两份语义确有差异，先在 worklog 写清楚差在哪，再决定收敛哪份）。

### B. 本仓接入

1. 新增 `scripts/mutate-host.ts`：导出 `Host`（`makeHost()`），四个口子：
   - `kv`：`http://127.0.0.1:5011/api/v1/kv_{get,set,delete}`（地址：`.pi/orch.json` 的
     `foreman.url` → `FOREMAN_URL` → 该缺省值）；`fetch` 实现，失败返回 `KvReply` 的 `false` 支，不抛。
   - `git`：`child_process` 调 `git rev-parse --git-common-dir` / `--verify` / `diff --name-only`，
     主 worktree 判定用 `git rev-parse --git-common-dir` 与 `--show-toplevel` 比对。
   - `ledger`：`POST /api/v1/ledger_*`（照现有 foreman 接口），去重键落在正文 `<!-- mutate-dedupe: … -->`。
     读 `.pi/orch.json` 的 `foreman.project`（本仓 `p-3ea47dxr`）。
   - `log`：写 `.worktree/.orch/mutate.log`（本仓没有 foreman 的事件 sink），失败不抛。
2. 新增 `scripts/mutate-kick.ts`（薄壳）：`cli(makeHost(), ["kick"])`。
   **文件名与路径不能改**——foreman 的 `assertMutationKickRunnable` 查的就是它。
3. `package.json` 脚本改成走包：
   ```json
   "mutate": "bunx needle-mutate mutate --host scripts/mutate-host.ts",
   "mutate:full": "bunx needle-mutate mutate --force --host scripts/mutate-host.ts",
   "mutate:diff": "bunx needle-mutate mutate --diff --wait --host scripts/mutate-host.ts",
   "mutate:kick": "bunx needle-mutate kick --host scripts/mutate-host.ts"
   ```
   `mutate:kick` 必须存在（foreman 同步检查）。
4. `.pi/orch.json`：`features.mutation: true`。**本机配置、不进仓库**——由编排者在主目录手改，
   worker 不要动它（worktree 里也没有这份文件）。

### C. stryker 配置全覆盖

现在只有 `stryker.conf.json`（honox）与 `stryker.logo.conf.json`（logo）。补齐：

| 配置 | 范围 | 测试命令 |
|---|---|---|
| `stryker.got.conf.json` | `packages/got/src/**/*.ts`，`!types.ts`、`!collections/sorted-table.ts`（2026-12-09 排除，见 `12-09T09-26-mutate-exclude-sorted-table`） | `bun test packages/got/test` |
| `stryker.shell.conf.json` | `packages/shell/src/**/*.ts`，`!types.ts`、`!ui/script.generated.ts` | `bun test packages/shell/test` |
| `stryker.mutate.conf.json` | `packages/mutate/src/**/*.ts` | `bun test packages/mutate/test` |

每份都要：
- `"inPlace": true`（见 A.1）；
- `"incremental": true` + `"incrementalFile": "reports/stryker-incremental.<包>.json"`；
- `thresholds.break` 取**实测首轮分数略下方**（人类 2026-12-07 拍板），不许拍脑袋：
  先 `"break": 0` 跑首轮拿真实分数，再把 break 改成「首轮分数向下取一位小数减 0.3」左右，
  并把首轮数字与最终 break 一起写进 worklog。

三份新的 `break` 一旦定下来只涨不跌（AGENTS.md §11.2 第 2 条）。

### C2. `examples/honox-app` 也纳入（人类 2026-12-07 拍板）

示例 app 自带 `package.json` + `bun.lock`，不在 workspace 里，所以需要：

- 新增 `stryker.example.conf.json`：`mutate` 取 `examples/honox-app/app/**/*.ts` 与
  `examples/honox-app/res/**/*.ts`（排除 `*.generated.ts`），测试命令
  `cd examples/honox-app && bun test`（示例目前有没有测试要先查；**没有就先补一条最小的**，
  否则变异分数恒为 100% 而没有意义——这种情况在 worklog 里写明并把人拉进来决定）。
- 跑之前确保 `examples/honox-app/node_modules` 存在（`bun run example:install`），
  多配置循环里由 host 的 `prepareTree` 负责。
- `break` 同样按实测首轮分数定。

### D. 文档

`docs/01.memory.md` 追加两条：多配置 + 增量缓存的坑（每配置独立 `incrementalFile`；只改测试文件
不新增用例时必须 `--force`）；`inPlace` 由配置决定、TS 7 必须为 true。

## 不在范围

- 不改 `AGENTS.md`（人类维护；`docs/specs/12-07T11-32-agents-md-alignment/spec.md` 已给建议文本）。
- 不改覆盖率阈值（人类 2026-12-07：每次合并 +1%，本站不动 90%/包，另立单逐步爬）。
- 不接别的项目（另一仓各自写 `mutate-host.ts`，那是它们的单）。
- 不动 `examples/honox-app`（它自带 lockfile，不在 workspace）。

## 验收

1. `bunx needle-mutate mutate --host scripts/mutate-host.ts` 首轮跑完全部配置，产出 5 份报告。
2. **第二次跑**命中增量：日志出现 `using incremental report`，耗时显著低于首轮（实测同一配置
   0.96s vs 5.0s）。每个配置的缓存文件互不覆盖。
3. `bunx needle-mutate kick --host scripts/mutate-host.ts` 在干净主 worktree 里返回 0 并跑一轮；
   在 worker worktree 里返回 0 且不跑（`isMainWorktree` 自守）。
4. `node -e "require('./package.json').scripts['mutate:kick']"` 有值，`scripts/mutate-kick.ts` 存在。
5. `bun run gates` 绿。
6. 单元测试覆盖新增的 `strykerArgs` 多配置 / `inPlace` / `incrementalFile` 分支（≥90% 行覆盖）。
