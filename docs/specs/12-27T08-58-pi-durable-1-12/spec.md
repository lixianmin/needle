<!-- change-id: 12-27T08-58-pi-durable-1-12 created: 2026-12-27T08:58:00.000+08:00 -->

# 升级 `@earendil-works/pi-durable`（与 pi-ai）到 1.12.0

## 出处

人类 2026-12-27 指示：`"@earendil-works/pi-durable": "1.10.0"` 也升级到最新版本 `1.12.0`。

## 现状（已核）

- `packages/ai/package.json` 依赖 `"@earendil-works/pi-durable": "1.10.0"`，`"@earendil-works/pi-schema": "^1.12.0"`。
- npm 最新：`@earendil-works/pi-durable` 1.12.0、`@earendil-works/pi-ai` 1.12.0、`@earendil-works/pi-schema` 1.12.0。
- 在飞的 `12-27T08-56-providers-on-pi-ai` 会给 `packages/ai` 加直接依赖 `"@earendil-works/pi-ai": "1.10.0"`；本单在它之后合入，把 `pi-durable` 与直接依赖 `pi-ai` 一起升到 `1.12.0`（避免保留 1.10.0 的 pi-ai 跨大版本混用）。
- `pi-durable` 的传递依赖（pi-ai / pi-schema / pi-codemode 等）由 lockfile 随 1.12.0 解析。

## 范围

1. `packages/ai/package.json`：
   - `"@earendil-works/pi-durable": "1.12.0"`；
   - 直接依赖 `"@earendil-works/pi-ai": "1.12.0"`（若在飞单落地后是 1.10.0，同样升到 1.12.0）；
   - 确认 `"@earendil-works/pi-schema"` 仍为 `^1.12.0`。
2. `bun install` 刷 `bun.lock`。
3. 如 1.12.0 有 API/类型/行为变化，做最小适配到编译、测试通过（不改业务行为）；重建 `dist`。
4. `bun run gates` 全绿。

## 验收

- `packages/ai/package.json` 中 `pi-durable` = `1.12.0`、`pi-ai` = `1.12.0`；`bun.lock` 顶层解析为 1.12.0。
- `bun run gates` 全绿。
- 不改版本号（merge patch +1）；不改其它包代码逻辑、不改工具行为。

## 不做

- 不回退 `providers-on-pi-ai` 的改造；不改版本号；不改 teacher。
