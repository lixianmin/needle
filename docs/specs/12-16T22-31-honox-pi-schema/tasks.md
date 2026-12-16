## 任务组 1

- [ ] 1.1 依赖替换：三处 package.json 去 `@sinclair/typebox`、加 `@earendil-works/pi-schema`，刷新根与 example 的 lockfile。
- [ ] 1.2 `packages/honox/src/model.ts` 与 `parse.ts` 改用 pi-schema；自实现 default 回填；保持 parse 对外行为。
- [ ] 1.3 `scripts/gen-models.ts` 改用 pi-schema builders，重新生成 `examples/honox-app/app/beans/*.generated.ts`，更新相关注释。
- [ ] 1.4 测试改用 pi-schema builders，补齐 default 回填与错误摘要的覆盖。

## 交付前

- [ ] `bun run gates` 全绿。
- [ ] 全仓（源码 / package.json / lockfile / 生成物）搜不到 `@sinclair/typebox`。
- [ ] 不出现 `TypeBox` 的过时措辞（历史归档 docs 除外）。
