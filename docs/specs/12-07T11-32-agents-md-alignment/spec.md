<!-- change-id: 12-07T11-32-agents-md-alignment created: 2026-12-07T11:32:00.000+08:00 -->

# AGENTS.md 与本仓实际对齐

## 状态

- 2026-12-07 已完成（人类当场指示）：`docs/superpowers/` 删除，变更单移到 `docs/specs/`，
  历史设计与计划归档到 `docs/archive/superpowers/`；`docs/best-practices/` 删除；
  `.pi/orch.json` 的 `contract.specsDir` 改成 `docs/specs`；`docs/01.memory.md` 的路径与索引同步更新。
- 待办：AGENTS.md 正文修改（人类维护，本单只给文本）；变异测试口径与 `@needle/mutate` 接入方案见下。

## 一、变异测试：为什么必须 `--inPlace`（实测）

环境：`typescript@7.0.2`（native/Go 版）+ `@stryker-mutator/core@10.1.1`。

不加 `--inPlace` 直接跑：

```
$ bunx stryker run --mutate packages/honox/src/route.ts --dryRunOnly
TypeError: ts.parseConfigFileTextToJson is not a function
    at TSConfigPreprocessor.rewriteTSConfigFile (sandbox/ts-config-preprocessor.js:46:39)
```

原因（读源码确认）：`ts-config-preprocessor.js` 的 `preprocess()` 第一行是
`if (this.options.inPlace) return;`——只有 inPlace 才跳过「改写沙盒里的 tsconfig」这一步；
否则它会 `await import('typescript')` 并调用 `ts.parseConfigFileTextToJson`。
TS 7 native 版没有这个 API（`require('typescript')` 只导出 2 个 key），直接崩。

所以 `--inPlace` 不是习惯，是本仓 TS 版本的硬约束。加 `--inPlace` 后同样命令 4.7 秒跑完，93.75%。

替代方案（都不推荐，列出权衡）：

1. **把根 `typescript` 降到 6.x，TS 7 用别名**：能用沙盒，但 `tsc` 主链路要换调用方式，
   构建脚本与 IDE 都要跟着改，收益只是「文件不落在工作树」。
2. **给 Stryker 打个补丁**（把 `parseConfigFileTextToJson` 换成 `readConfigFile`）：升级即失效，
   而且要对 `node_modules` 打补丁。
3. **保留 `--inPlace`**：代价是工作时序——运行期间直接改工作树，结束后从 `.stryker-tmp/backup-*` 还原。
   → 必须在干净工作树里跑，或者锁住单槽（现有 KV 租约就是干这个的）。

结论：**TS 7 项目用 `--inPlace` + 干净树 + 单槽锁；TS 6 项目用默认沙盒。** AGENTS.md 里不必写死
`false`，写「跟着 TS 版本走，理由见本条」。

## 二、增量：必须开，但有一个已知盲区

Stryker 10.1.1 增量复用规则（源码 `mutants/incremental-differ.js` 的类注释，逐条）：

- 变异体的**代码位置没变**才复用结果；
- 被杀掉的变异体：**嫌犯测试没改**才复用；
- 存活的变异体：**没有新增测试**才复用。

实测（`packages/honox/src/route.ts`，32 个变异体）：

```
首轮  --incremental    5.0s   "No incremental result file found ... full mutation testing run"
次轮  --incremental    0.96s  "Found 1 of 578 file(s) ... with 32 mutant(s)"
```

两个坑：

1. **两份配置默认写同一个缓存文件** `reports/stryker-incremental.json`，honox 与 logo 会互相踩。
   每份配置必须设 `incrementalFile`（如 `reports/stryker-incremental.honox.json`）。
2. **只加强现有测试的断言、不新增测试**时，存活变异体不会重跑——这正是 2026-10-25 那次
   「加了 4 条断言分数没变」的来源。规则：**改动只碰测试文件时，跑 `--force` 或不复用缓存**。

因此 AGENTS.md §11.2 应该写：增量是默认，全量（`--force`）留给「只改了测试」与「重建基线」；
全量不进合并门禁，合并后后台跑。

## 三、`@needle/mutate` 现状（412ed69 合入）与缺口

现状：包导出判定、文案、CLI 流程与三个宿主 port（KV / git / 台账），进程入口是
`needle-mutate <mutate|kick> --host <文件>`。

接不进本仓的四条硬缺口（都有代码位置）：

1. `bin.ts` 强制 `--host`，但 `cli.ts:5` 的注释声称「不传就用内置 HTTP KV / git / 台账适配」——
   **这套内置实现不存在**，注释是假的。
2. `mutate-args.ts` 的 `strykerArgs()` 不带 `--inPlace` → 本仓 TS 7 直接崩（见第一节）。
3. `run.ts:82` 的 `readStrykerConfig()` 只读 `stryker.conf.json` → logo 的第二份配置没有归宿；
   增量缓存也没有 per-config 区分。
4. 全量车道要 KV 租约（foreman-server），没服务时 fail-closed；`--only` / `--diff` 不需要锁。

另外 `bun run mutate:diff` 走 `scripts/mutate-diff.ts`，包里有第二份 diff 实现（`mutation-diff.ts`），
两份逻辑并存。

## 四、方案（建议按这个做，人类拍板后拆单）

**目标**：变异测试对本仓与其它项目是同一套入口、同一套口径、默认增量。

1. **包里补齐能力**（一个 change）：
   - `--inPlace` 由配置决定（读 `stryker.conf.json` 的同名字段或按 TS 版本判断），CLI 可覆盖；
   - 支持**多配置**：按 glob 收集 `stryker*.conf.json`，逐个跑，各自 `incrementalFile`；
   - `mutate:janitor` 作为包的入口之一：合并后后台跑全量+增量，结论落日志与台账，不阻塞合并；
   - 删掉 `scripts/mutate-diff.ts`，`mutate:diff` 走包里的实现。
2. **本仓接入**（一个 change）：`scripts/mutate-host.ts` 导出 `Host`（git 用仓库自身、KV 用
   foreman-server、台账用 foreman API）；`package.json` 的 `mutate` / `mutate:diff` / `mutate:janitor`
   改成 `bunx needle-mutate …`。
3. **其它项目接入**：每仓只写自己的 `mutate-host.ts` + `stryker*.conf.json`，其余全在包里。
   AGENTS.md 里写死「每个包必须有 stryker 配置；没有就是欠账」。

## 五、AGENTS.md 待改（人类维护，以下是建议文本）

§9 核心文档（路径已改完，正文对齐）：

```markdown
- docs/specs/<change-id>/spec.md — 派单唯一入口：需求 / 范围 / 验收 / 不做。
- docs/specs/<change-id>/tasks.md — 任务明细。
- docs/specs/<change-id>/worklog-<taskRef>.md — 任务进度与结论。
- docs/archive/ — 历史资料，只读。
```

§11.2 第 7、8 条替换为：

```markdown
7. **`--inPlace` 跟着 TypeScript 版本走**：TS 7（native）必须 `--inPlace`，否则 Stryker 沙盒改写
   tsconfig 时调用 `ts.parseConfigFileTextToJson` 直接崩；TS 6 及以下用默认沙盒。
   `--inPlace` 会改工作树，因此只能在干净树里跑，并由单槽锁串行。
8. **增量是默认**：`incremental: true`，每份配置独立的 `incrementalFile`。
   只改测试文件（不新增用例）时必须 `--force`，否则存活变异体不会重跑。
   全量不进合并门禁；合并后由 `needle-mutate kick` 后台跑，不阻塞合并。
```

§11.4 版本号（本仓是多包）：

```markdown
- 版本号只有根 `package.json` 一个来源；各包由 `bun run version:sync` 同步，`test/version-lock.test.ts` 钉住逐字相等。
- 粒度按 change：一个 change 只 +1 一次；minor / major 由人类决定。
```

§10.2 与 §11.5 的 `app/` + `core/` + `res/config/` + sqlite 段落：属于新服务端项目模板，
本仓不适用。建议移到单独的 `docs/templates/server-app.md`，AGENTS.md 只留一句指针。

## 不在范围

- 不修代码/配置（等本单拍板后另立 change）。
- 不动 `AGENTS.md`（人类维护）。
- CRLF / `.gitattributes` 另议。

## 验收

- 本单拍板后，AGENTS.md 与仓库实际逐条一致（§9 / §11.2 / §11.4 三处不再矛盾）。
- 变异测试：`bun run mutate` 首轮全量、次轮增量，两份配置各用各的缓存文件。
