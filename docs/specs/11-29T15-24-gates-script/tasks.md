## 任务组 1

1.1 根 `package.json` 加 `"gates"` 与 `"gates:fast"` 两个脚本，内容按 spec；`docs/01.memory.md` 的验收命令条目补一句门禁入口变化。跑 `bun run gates` 与 `bun run gates:fast` 各一次，贴出退出码与耗时。

## 交付前

- 确认 `bun run gates` 从干净 shell 起（不依赖本会话已有 env）能跑通。
- 根 `package.json` patch +1 并 `bun run version:sync`。
- 不改 `.pi/orch.json`、不碰 `docs/superpowers/specs/<其它 changeId>/`。
