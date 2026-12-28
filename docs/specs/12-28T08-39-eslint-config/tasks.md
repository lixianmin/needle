## 任务组 1

- [ ] 1.1 加 eslint 依赖与 typescript 双别名（`typescript` → `@typescript/typescript6`，`@typescript/native` → `typescript@^7.0.2`），验证 `bunx tsc --version` 仍是 7.0.x
- [ ] 1.2 写根 `eslint.config.js`，规则按 spec「范围」一节
- [ ] 1.3 修复全仓存量违规，`bun run lint` 0 error 0 warning
- [ ] 1.4 `package.json` 加 `lint` 脚本并接入 `gates` / `gates:fast`

## 交付前

- [ ] `bun run gates` 通过
