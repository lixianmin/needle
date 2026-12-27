# worklog：12-27T08-26-pi-schema-1-12 / 1

## 第 1 轮

### 本轮做了什么

1. 根 `package.json`、`packages/got/package.json`、`packages/honox/package.json`、
   `packages/ai/package.json` 的 `@earendil-works/pi-schema` 从 `^1.10.0` 改为 `^1.12.0`。
2. `bun install` 刷新 `bun.lock`：顶层 `@earendil-works/pi-schema` 解析到 `1.12.0`；
   `@earendil-works/pi-durable@1.10.0` 仍按其锁定依赖带 `1.10.0` 嵌套版本，未改 `pi-durable` 声明。
3. 1.11 / 1.12 的 CHANGELOG 无条目，`tsc --noEmit` 与测试未发现 API / 类型变化，源码无需适配。
4. 唯一的断言更新：`packages/shell/test/no-hono-coupling.test.ts` 里写死的 got 依赖表期望值
   从 `^1.10.0` 改为 `^1.12.0`（依赖升级本身导致，不改语义）。
5. 重建 `dist`（`bun run build`），`dist` 不在 git 跟踪范围内。

### 关键判断与理由

1. **只改依赖声明与对应断言，不改业务代码。** 1.11 / 1.12 的 CHANGELOG 均为空，typecheck 通过；
   唯一红灯是测试里硬编码旧版本号，最小改动是同步期望值。
2. **不触碰 `@earendil-works/pi-durable` 与版本号。** 符合 spec 的「不做」范围。

### 没做成的事与原因

- 未跑任何变异命令（交 `merge` 的 kick 轮验证）。
- 未改 `tasks.md`、`spec.md`、版本号、`@earendil-works/pi-durable` 及业务行为。

### 门禁与测试结果

- 相关单测：`bun run test packages/shell/test/no-hono-coupling.test.ts` → 8 pass / 0 fail，退出码 0。
- `bun run gates`（install / example:install / build / tsc / test / coverage / example:typecheck / smoke）
  → 1515 pass / 0 fail，退出码 0；覆盖率各包 ≥ 90%；`node smoke ok`。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1515 pass / 0 fail（106 files），退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。

## 第 2 轮

### 本轮做了什么

- 处理评审 defer：`examples/honox-app/package.json` 的 `@earendil-works/pi-schema` 从 `^1.10.0` 改为 `^1.12.0`。
- `cd examples/honox-app && bun install` 刷新 `examples/honox-app/bun.lock`，解析并锁定到 `1.12.0`。
- 未改版本号、源码与 `tasks.md` / `spec.md`。

### 关键判断与理由

1. **示例 app 有自己的 lockfile 与 node_modules**，需要在其目录单独安装才能刷新锁文件；根 `bun.lock` 上一轮已更新，无需再改。
2. **worktree 的根 `node_modules` 是指向主仓的符号链接**，导致测试进程从根解析到主仓 `@needle/honox`、示例 app 从自身 `node_modules` 解析到本 worktree `@needle/honox`，两份 `RequestError` 类身份不同，示例登录的 400 变成 500。为在本 worktree 还原正常仓库布局，在忽略目录建立本地解析覆盖 `test/node_modules/@needle/honox -> ../../../packages/honox`（未进提交）；正常签出时根与示例解析到同一份包，不存在此问题。

### 没做成的事与原因

- 未跑任何变异命令（交 `merge` 的 kick 轮验证）。
- 未改 `spec.md` / `tasks.md`（评审意见里「补进 spec」由编排者处理）。

### 门禁与测试结果

- 相关单测：`bun run test test/examples-app.test.ts` → 5 pass / 0 fail，退出码 0。
- `bun run example:typecheck` → 退出码 0。
- `bun run gates`（含 `example:install --frozen-lockfile` / build / tsc / test / coverage / example:typecheck / smoke）→ 1515 pass / 0 fail，退出码 0；覆盖率各包 ≥ 90%；`node smoke ok`。

### nit

- 上一轮评审无 `### nit` 条目。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1515 pass / 0 fail（106 files），退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。
