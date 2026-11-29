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

本轮单条提交（`git log --oneline -1`），`.delivered` 记为同一 sha。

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

本轮提交（第 1 轮提交之上的第二条），`.delivered` 记为同一 sha。
