<!-- change-id: 12-27T08-26-pi-schema-1-12 created: 2026-12-27T08:26:00.000+08:00 -->

# 升级 `@earendil-works/pi-schema` 到最新版 1.12.0

## 出处

人类 2026-12-27 指示：升级 `@earendil-works/pi-schema` 到最新版本；发版本保持 `0.3.xxx` 前缀即可。

## 现状（已核）

- npm 上 `@earendil-works/pi-schema` 最新版本是 `1.12.0`；仓库当前声明均为 `^1.10.0`：
  - 根 `package.json` devDependencies；
  - `packages/got/package.json` dependencies（webx 的 schema 校验用）；
  - `packages/honox/package.json` dependencies；
  - `packages/ai/package.json` dependencies；
  - `examples/honox-app/package.json`（示例 app 独立 lockfile，另锁了自己的 `bun.lock`）。
- `bun.lock` 里解析到 `1.10.0`（`@earendil-works/pi-durable@1.10.0` 也自带 `pi-schema 1.10.0` 依赖）。

## 范围

1. 五个 `package.json`（根、`packages/got`、`packages/honox`、`packages/ai`、`examples/honox-app`）把 `@earendil-works/pi-schema` 从 `^1.10.0` 改为 `^1.12.0`。
2. `bun install` 刷新根 `bun.lock`，并在 `examples/honox-app` 里 `bun install` 刷新示例自己的 `bun.lock`（确认都解析到 `1.12.0`）。
3. 若 1.11/1.12 有 API/类型变化，修到编译、测试通过（只在必要时改调用点，不改业务行为）；
   重建 `dist`（`bun run build` 或 `bun run gates` 里的构建步会做）。
4. 全量验证：`bun run gates` 全绿（含 `tsc --noEmit`、测试、覆盖率、example typecheck、smoke）。

## 验收

- 上述四个 `package.json` 与 `bun.lock` 均为 `pi-schema` `1.12.0` / `^1.12.0`。
- `bun run gates` 全绿；`dist` 与源码一致。
- 不改版本号（merge 负责 patch +1，保持 `0.3.x`）；不改其它依赖版本、不改业务行为。

## 不做

- 不动 `@earendil-works/pi-durable` 的版本（仍是 `1.10.0`）。
- 不改工具 schema / 行为；不改版本号与 `tasks.md`。
- 不改 teacher 仓。
