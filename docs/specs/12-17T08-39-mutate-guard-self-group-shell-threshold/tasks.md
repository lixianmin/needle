## 任务组 1

- [ ] 1.1 `packages/mutate/src/guard-main.ts` 的 `killTree` 排除自身 pgid 与自身 pid。
- [ ] 1.2 补回归测试：子进程与看护同组时触发杀树，看护存活、子树被杀。
- [ ] 1.3 `stryker.shell.conf.json` 按实测 33.64% 重定 thresholds 并更新 `thresholds_comment`。

## 交付前

- [ ] `bun run gates` 全绿。
- [ ] 不改 `stryker.mutate.conf.json`、不改版本号。
