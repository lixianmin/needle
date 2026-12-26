## 任务组 1

- [ ] 1.1 新包加 `html-to-text` 依赖并刷新根 `bun.lock`。
- [ ] 1.2 `src/lib/fetch-html.ts` 的 `htmlToText` 改用 `html-to-text`，删除手写实体表 / 注释 / 正则代码。
- [ ] 1.3 更新 `test/fetch.test.ts` 等 HTML 相关断言为语义断言；重建 `dist`。

## 交付前

- [ ] `bun run gates` 全绿。
- [ ] 不改其它包与版本号。
