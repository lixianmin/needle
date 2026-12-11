# worklog：mutate in-place 启动前自愈（第 1 轮）

## 2026-12-11 第 1 轮

### 本轮做了什么

- 新增 `packages/mutate/src/inplace-heal.ts`：kick 跑轮前扫工作树里带 stryker 变异标记的源码，
  用 `<repo>/.stryker-tmp/backup-*`（取 mtime 最新的一份）里的同相对路径副本覆盖回去；
  备份缺失的路径不动文件，只留「无备份，需人工核对」。
- `kickMain` 在主 worktree 判定与锁之后、`runRound` 之前调用自愈；异常只留痕、不拦本轮。
- 三支各一行 `kick.log`：「已还原 N 个文件（前几个路径）」「无备份，需人工核对：…」「无需还原」。
- 新增 `packages/mutate/test/inplace-heal.test.ts`：三支用例 + 纯判定 + 最新备份选择 +
  `kickMain` 接线（mutate 口子看到的已是备份内容）。

### 关键判断与理由

- **污染标记**：本 worktree 没有 `.stryker-tmp`，历史报告里也没有变异源码；证据取自
  `@stryker-mutator/instrumenter@10.1.1` 的 `dist/src/util/syntax-helpers.js`——它生成
  `stryNS_9fa48` / `stryCov_9fa48` / 激活函数 `stryMutAct` + `_9fa48`，并把函数声明插进每个被变异
  文件开头；`dist/src/mutant-placers/switch-case-mutant-placer.js` 的示例注释也是
  `if (stryMutAct_9fa48("0")) {} else { … }`。台账里写的 `strMutAct` 是近似拼写。
  结论写进模块注释。
- **标记常量用片段拼**：手工验收时发现模块注释与用例里的连续字面量会被自己的扫描命中，
  报成「无备份，需人工核对」（自引用假阳性）。常量改成 `["stryMutAct", "9fa48"].join("_")`，
  注释里也不写连续字面量。
- **只扫源码后缀**（`.ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts`），跳过 `.git`、`.stryker-tmp`、
  `node_modules`、`dist`、`reports`、`coverage`、`logs`：既避开二进制与打包产物，也不让
  `.stryker-tmp` 自己进污染清单。
- **不调任何 VCS 命令**：还原只写文件；`git checkout` / `git restore` 会冲掉未提交的真实改动。
- **无备份时直接返回 orphaned**，不再走空备份集合：少一层 `?? ""` 的窄化。

### 没做成的事与原因

- 没有真跑一轮 `mutate:kick`（会起 stryker，worker 不许跑变异命令）。手工验收直接调
  `healInplace({ root: worktree })`：把 `packages/mutate/src/time.ts` 改成带标记的内容并放同名备份，
  跑完 `healed_equals_original=true`、`still_polluted=false`，`git status` 只剩本单的三个文件。
  完整 kick 接线由单测 `kickMain 接线` 一条覆盖（注入 mutate 口子，断言它读到的已是备份内容）。
- 全档 `bun run gates` 按派单要求交给评审跑；本机只跑了 `gates:fast`、相关单测、`tsc --noEmit`
  与 `coverage`。

### 门禁与测试结果

- `bunx tsc --noEmit`：本单涉及文件无报错；仓库里 `packages/honox/test/{trace,route}.test.ts` 的
  implicit-any 报错在本次改动前就存在（未构建 workspace，疑似需要先 `bun run build`），未触碰。
- `bun run test packages/mutate/test/inplace-heal.test.ts`：15 pass / 0 fail（先红后绿：
  实现前是 `Cannot find module '../src/inplace-heal.js'`）。
- `bun run test packages/mutate/test/inplace-heal.test.ts packages/mutate/test/kick.test.ts`：
  47 pass / 0 fail。
- `bun run gates:fast`：exit 0，1185 pass / 0 fail（88 files，23.12s）。
- `bun run coverage`：exit 0，1185 pass；`packages/mutate` 行覆盖 97.94%（2277/2325），
  五个包均 ≥ 90%。
- 手工验收（见上）：还原后工作树 `git status` 干净，`kick.log` 语义由 `healNotices` 用例钉住。

### 交付 HEAD 短 sha

本提交（`.delivered` 写它自己的短 sha）。
