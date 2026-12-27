## 任务组 1

- [ ] 1.1 根 / `packages/got` / `packages/honox` / `packages/ai` / `examples/honox-app` 的 `package.json` 把 `@earendil-works/pi-schema` 改到 `^1.12.0`，根与示例各自 `bun install` 刷各自 `bun.lock`。
- [ ] 1.2 处理 1.11/1.12 带来的类型/API 适配（如有）；重建 `dist`；`bun run gates` 全绿。

## 交付前

- [ ] 四个 `package.json` 与 `bun.lock` 指到 `1.12.0` / `^1.12.0`。
- [ ] `bun run gates` 全绿；不改版本号、不改 `pi-durable`、不改业务行为。
