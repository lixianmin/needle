<!-- change-id: 12-07T11-32-agents-md-alignment created: 2026-12-07T11:32:00.000+08:00 -->

# AGENTS.md 与本仓实际对齐

## 背景

`AGENTS.md` 于 2026-12-07 由人类重写为新版结构（§9 核心文档 / §10 架构原则 / §11 Typescript）。
重写稿大量沿用了「服务端项目模板」与旧编号口径，与本仓（5 个 workspace 包 + 示例 app）实际不符。
本单是**审计单**：先列出全部不一致，再按人类拍板逐条修。

审计范围：`AGENTS.md` 全文 vs 仓库实况（`package.json`、`scripts/`、`stryker*.conf.json`、`.pi/orch.json`、`docs/` 目录）。

## 现状：不一致清单

### A. 文档路径（§9）

| AGENTS.md 写 | 仓库实际 |
|---|---|
| `docs/specs/<change-id>/spec.md` | `docs/superpowers/specs/<change-id>/spec.md`（`.pi/orch.json` 的 `contract.specsDir`） |
| `docs/specs/<change-id>/worklog.md` | `worklog-<taskRef>.md`（如 `worklog-1.1.md`） |
| —（未索引） | `docs/best-practices/` 4 篇（只在 `docs/01.memory.md` 文件索引里） |

附带：foreman 的 `specRef` 写入口**硬校验** `docs/specs/<changeId>/spec.md` 形态，与工具实际落点冲突
（2026-12-07 填 specRef 时被拒一次）。

### B. 门禁与测试口径（§11.1）

| AGENTS.md 写 | 仓库实际 |
|---|---|
| `bun run gates` = tsc → lint → format:check → arch → scan → coverage | `bun install` → `example:install` → `build` → `tsc --noEmit` → `bun test` → `coverage` → `example:typecheck` → `test/smoke/node.mjs` |
| 无 lint / format:check / arch / scan | 根 `package.json` 没有这四个脚本；`eslint.config.js` 不存在（§11.3 却说风格配置在那里） |
| 覆盖率 ≥95%，按**每个源文件**行覆盖，`scripts/` 算且每文件必须出现 | `scripts/check-coverage.ts`：**90%**，按**每个包** `src` 行覆盖，`scripts/` 不算 |

### C. 变异测试（§11.2）

| AGENTS.md 写 | 仓库实际 |
|---|---|
| §11.2.7 `--inPlace` 现在是 `false`，不要开回来 | `package.json` 的 `mutate` / `mutate:full` 显式 `--inPlace`（memory 2026-10-25：TS 7 沙盒预处理崩，`--inPlace` 是硬约束）；两份 `stryker*.conf.json` 未设 `inPlace`（默认 false） |
| §11.2.8 合并后 detach 起 `bun run mutate:janitor` | 无此脚本；实际是 `mutate` / `mutate:full` / `mutate:diff`，且**不在** `gates` 里（2026-10-25 人类指示：全量太慢，进锁前在功能分支跑） |
| §11.2.6 新增源文件默认进范围（glob） | 范围只有 `packages/honox` + `packages/logo` 两份配置；`got` / `shell` / `mutate` 三包未进 |
| —（文档里没有） | `@needle/mutate` 包（412ed69 合入）在 docs 里零引用，无 spec；`bin.ts` 强制 `--host`，但 `cli.ts:5` 注释声称「不传就用内置适配读 `.pi/orch.json`」——该实现不存在；`strykerArgs()` 不带 `--inPlace`；`readStrykerConfig()` 只认 `stryker.conf.json`，logo 车道无归宿；全量车道要 KV 租约 |

### D. 版本与包结构（§11.4 / §11.5）

| AGENTS.md 写 | 仓库实际 |
|---|---|
| 「当前单包，版本只有根 `package.json` 一个来源」 | 5 个 workspace 包（got / logo / shell / honox / mutate），`version:sync` 同步到各包，`test/version-lock.test.ts` 钉住逐字相等 |
| 入口文件 `app/main.ts` / `app/app.ts` / `app/viper.ts` / `app/dao/db.ts` / `core/` / `res/config/` | `packages/*/src` + 示例 `examples/honox-app/app`；无 `core/`、无 `res/config/` |

### E. 服务端约定（§10.2）

§10.2 写的是「新服务端项目模板」：`/next_id` 接口、sqlite + `app/dao/schema.ts`、迁移备份到 `data/backups/`、
`/health` 带 `schemaVersion`、禁 put/patch/delete。本仓是日志 / Shell / Hono 工具包，没有数据库、没有 dao、
没有 `/next_id`。示例 app 只有 `GET` + `POST` 与 `/health`（无 `schemaVersion`）。

### F. 结构约束可测性（§10.1）

§10.1 写「单文件 ≤300 行 / 方法 ≤50 行 / 文件方法数 ≤7 / 成员变量 ≤7」。当前无工具校验，
且已有超标：`packages/mutate/src/kick.ts` 594 行、`run.ts` 426 行。

## 待拍板（人类决定后才能动手）

1. **specsDir**：把 `.pi/orch.json` 的 `contract.specsDir` 切到 `docs/specs`（同时对齐 foreman 校验），
   并把 `worklog` 命名统一为 `worklog-<taskRef>.md`；还是保持现状、改 AGENTS.md？
2. **门禁口径**：AGENTS.md 改成实际链路（无 lint/format/arch/scan）？
   还是补 `lint` / `format:check` / `arch` / `scan` 四个脚本（工作量大，需另立单）？覆盖率按 90%/包 还是 95%/源文件？
3. **模板段落去留**：§10.2 服务端约定与 §11.5 `app/` + `core/` + `res/config/` 入口清单
   是给**新服务端项目**的模板，不属于本仓——删掉、还是挪到单独模板文档？

## 不在范围

- 不修代码，只改文档与配置（`.pi/orch.json` 属本机配置，需人类确认后手改）。
- 不处理 `@needle/mutate` 接入（另立单，需先补 spec）。
- 不动 CRLF / `.gitattributes` 议题（另议）。

## 验收

- 上述 A~F 每条都有明确落点（改 AGENTS.md / 改配置 / 立新单 / 判定「保持现状」）。
- 改完后按新文档跑一遍 `bun run gates`，口径与文档一字不差。
