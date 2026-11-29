# worklog — 任务组 1（11-29T15-12-logo-per-instance-sinks--1.1，第 1 轮）

## 本轮做了什么

`packages/logo` 落地「按实例选 sink」的核心修法：`child(fields, { sinks })` 替换继承列表、
`logger.sinks` 只读副本、缓冲项带归属 sink 列表、`flush()` 按 sink 身份分组；先写 5 条失败用例再实现。

## 关键判断与理由

- **先红后绿**：5 条新用例在旧实现下全红（替换 / 叠加 / 交错 flush / 子 removeSink / sinks 副本），
  改完 `logger.ts` 后 51 条全绿。
- **丢弃全部交换缓冲（换出）**：保持原防重入做法，分组只作用于换出的快照。
- **缓冲项存 sink 数组引用**：按 spec 语义，`addSink` / `removeSink` 影响的是本实例那份列表，
  记录落点跟着记录走，不再由「谁先 flush」决定。
- **既有用例「多个 sink 收到同一个 batch」的断言从 `toBe` 改成 `toEqual`**：分组后每个 sink 拿到
  自己的桶数组，同一批记录不再共享同一个数组对象（内容一致）。这是 spec「风险」一节认可的方向性变化，
  唯一一条既有断言的实现细节因此调整。
- **未改 `packages/logo/src/index.ts`**：`stderrSink` 与 `ChildOptions` 的根导出按 spec 范围属另一组，
  避免两组同改同一处导出行。
- **未改 `docs/superpowers/specs/<id>/spec.md` 与 `tasks.md`**：按分派要求不自建骨架、不勾选。

## 没做成的事与原因

- 环境缺 `hono` 依赖，全仓 `bunx tsc --noEmit` 有 143 条 `Cannot find module 'hono*'` 之类的报错（与本次
  改动无关，`packages/logo` 零报错）。
- 未做 §14 的版本号 +1：多组同分支持续往同一分支提交，由合并方统一执行。

## 附带产物

提交里除了 `src/logo.ts` / `test/logger.test.ts`，还有 pre-commit hook 自动重建的产物：
`packages/logo/dist/*`（`logo.js` / `logo.d.ts` / map）以及
`packages/shell/{src/ui/script.generated.ts,dist/ui/script.generated.*}` —— 后者把 logo 实现内联进
UI 脚本，logo 的 bundle 变了它就必须跟着变（`.githooks/pre-commit` 的既有约定）。没有手工改这些文件。

## 环境问题（范围外）

全局 `core.autocrlf=true` 让 checkout 出来的 `.githooks/pre-commit` 带 CRLF 行尾，git 直接
`cannot exec '.githooks/pre-commit': No such file or directory`（shebang 变成 `#!/bin/sh\r`）。
本轮只在本 worktree 内把该文件转回 LF 才提交成功，文件内容未变（`git diff --numstat` 为空，
但 `git status` 仍显示 ` M`，是 autocrlf 的归一化导致的假改动，未提交）。
根治建议：仓库 `.gitattributes` 加 `*.sh text eol=lf`，或本仓 `git config core.autocrlf false`。

## 门禁与测试结果

- `bun run test packages/logo/test/logger.test.ts`：改前 5 fail / 46 pass；改后 51 pass / 0 fail。
- `bun run test packages/logo/test`：226 pass / 0 fail（15 文件）。
- `bun run build:logo`（`tsc -p packages/logo/tsconfig.build.json`）：rc=0。
- `bunx tsc --noEmit`：`packages/logo` 无报错；其余报错为缺 `hono` 依赖的环境问题（见上）。
- `bunx prettier --check` 本文档：通过。
- 提交后复跑：`bun run test packages/logo/test/logger.test.ts` → 51 pass / 0 fail；
  `bunx prettier --check` 本文档 → 通过。

## 交付 HEAD 短 sha

`582ebb1`（本轮单条提交）。`.delivered` 记为同一 sha。

## 第 2 轮（任务组 2：stderrSink + 根入口导出 + 版本号）

### 本轮做了什么

新增 `src/sinks/stderr.ts`（`stderrSink`），从根入口导出 `stderrSink` 与 `ChildOptions`，补
`test/stderr-sink.test.ts`（3 例）与 `test/entry.test.ts` 的根入口断言；根 `package.json` patch +1 到
`0.3.96` 并 `bun run version:sync`（4 个包同步）。

### 关键判断与理由

- **先红后绿**：先写测试 → `Cannot find module '../src/sinks/stderr.js'` 红；实现后 3 例全绿。
- **能力探测内联在 sink 里，不导出 `hasStderr`**：与 `hasStdout` 不同，logger 不依赖它做批量决策，
  没有第二个调用点就不加导出（§2）。
- **不 import `node:`**：stderr 只用 `process.stderr.write` 的能力探测与 `console.error` 兜底，
  根入口仍可进浏览器包（`browser-safety.test.ts` 覆盖）。
- **未动 `docs/` 下的 `spec.md` / `tasks.md`**；worklog 继承同一 taskRef 继续追加。

### 没做成的事与原因

- `test/entry.test.ts` 走包名（解析到 `dist`），所以跑它之前必须先 `bun run build:logo`；
  已在本地按此顺序验证，pre-commit hook 会保证提交时的 `dist` 与源码一致。

### 门禁与测试结果

- `bun run test packages/logo/test/stderr-sink.test.ts`：实现前红（模块缺失）；实现后 3 pass / 0 fail。
- `bun run test packages/logo/test/stderr-sink.test.ts packages/logo/test/entry.test.ts`：5 pass / 0 fail。
- `bun run test packages/logo/test`：229 pass / 0 fail（16 文件）。
- `bun run build:logo`：rc=0。
- `bun run version:sync`：rc=0，4 个包同步到 0.3.96。
- `bunx prettier --check` 本文档：通过。

### 交付 HEAD 短 sha

`a39255a`（叠加在 `582ebb1` 之上的第二条提交）。`.delivered` 记为同一 sha。

## 第 3 轮（评审 nit）

### 本轮做了什么

处理 6 条 nit：`flush` 循环变量 `batch` → `records`；logger.test.ts 两条用例标题对齐（同名 batch 标题、
addSink/removeSink 语义）、去掉多余 `as LogRecord[]`；新增「写入缓冲后再 removeSink」用例；
`ChildOptions.sinks` 改 `readonly Sink[]`（JSDoc 同步）；README 补第三种正解；worklog 补齐两轮实际短 sha 与门禁明细。

### 关键判断与理由

- nit 3 的用例与「存数组引用」互钉：若把 `sinks` 改成 `[...sinks]`（每项快照），新用例会红，
  而旧用例不会——这正是评审指出的空白，现已补上。
- 既有标题「addSink / removeSink 只影响之后的批次」与实现相反（改的是本实例列表，已缓冲记录也受影响），
  改为「addSink / removeSink 改的是本实例的 sink 列表（含已缓冲的记录）」。
- `ChildOptions.sinks` 放宽为 `readonly Sink[]` 后，`child()` 内部用 `[...childOptions.sinks]` 拷贝，
  `LoggerOptions.sinks`（可变）不动——不为了一个 nit 改已公开的第二个面。
- 未改 API 语义：`sinks` 仍是替换语义，缓冲项仍存数组引用。

### 门禁与测试结果

- `bash .pi/gates.sh --fast`（= `bun install` + `bun run example:install` + 根 `bun test`）：
  729 pass / 0 fail（曾绿过；随后别的 session 改写共享 node_modules 软链使
  `test/examples-app.test.ts` 变为 728/1，见下「环境问题」）。
- 根 `bun test`：729 tests / 67 files；最终复跑 **728 pass / 1 fail**（那 1 条是环境问题，见下）。
  其中 `test/build-fresh.test.ts` 8 例全绿（dist 覆盖源码、不比源码旧、内联 UI 脚本不过期）、
  `test/version-lock.test.ts` 全绿（0.3.96 与各包 / lockfile 一致）。
- `bun test packages/shell packages/honox test/version-lock.test.ts test/build-fresh.test.ts`：
  446 pass / 0 fail（42 files，shell 与 honox 用例全盖到）。
- `bun run test packages/logo/test`：**230 pass / 0 fail**（16 files，比上一轮 +1 = 新增的 removeSink 用例）。
- `bun run build:logo`：rc=0。
- 提交后复跑：`bun run test packages/logo/test` → 230 pass / 0 fail；根 `bun test` → 729 pass / 0 fail；
  `bunx prettier --check` 本文档 → 通过。

### 环境问题（范围外，与代码无关）

根 `bun test` 的最终结果：**728 pass / 1 fail**，唯一失败是
`test/examples-app.test.ts > 示例登录 > 参数类型不对回 400`（实际收到 500）。定位如下：

- 本 worktree 的 `node_modules` 是 provisioning 建的软链，指到主仓
  `/Users/xmli/me/code/needle/node_modules`；软链里的 `@needle/*` 被多 session 的 `bun install` 反复改写
  （本轮实测出现过 `cute-elk/packages/*`、`.git/review-trees/11-29T15-24-gates-script--1.1-…/packages/*`）。
- 于是 `test/examples-app.test.ts` 里的 `@needle/honox`（共享 node_modules）与 example app 自己
  `examples/honox-app/node_modules/@needle/honox`（指回本 worktree）成了两个模块实例，
  `isRequestError()` 的 `instanceof` 认不得抛出的 `RequestError`，`onError` 落到 500。
  实测 `viaRoot.RequestError === viaApp.RequestError` → `false`。
- 同一流程用 `bun run` 跑脚本（不经两套软链）得到 400，说明不是业务回归。
- 与本次 diff 无关：`git diff main -- packages/honox test/` 只有版本号一行。

与本单相关、不受共享软链影响的部分（bun 走 workspace 解析）全绿：
`bun run test packages/logo/test` → 230 pass / 0 fail；
`bun test packages/shell packages/honox test/version-lock.test.ts test/build-fresh.test.ts` → 446 pass / 0 fail。

## nit

第 3 轮处理结果（逐条）：

1. `flush` 循环变量 `batch` → `records`（不再遮住配置布尔）——已修。
2. 「多个 sink 收到同一个 batch」→ 「每个 sink 各收到一份内容相同的 batch」，去掉 `as LogRecord[]`——已修。
3. 新增「写入缓冲后再 removeSink：该 sink 收不到这批记录」；旧标题改为「addSink / removeSink 改的是本实例的
   sink 列表（含已缓冲的记录）」——已修。
4. `ChildOptions.sinks: readonly Sink[]`，JSDoc 写明可直接传 `logger.sinks`——已修。
5. README 补 `child({}, { sinks: [...logger.sinks, extra] })` 第三种正解——已修。
6. worklog 两处交付 sha 已填 `582ebb1` / `a39255a`；门禁明细补上（见本轮「门禁与测试结果」）——已修。

### 交付 HEAD 短 sha

代码与 nit 修复：`fdb5ef3`（`582ebb1` → `a39255a` 之后第三条提交）。本条 worklog 修正（环境结论、
门禁明细）随其后一条 worklog 提交落地，`.delivered` 记最终 HEAD。
