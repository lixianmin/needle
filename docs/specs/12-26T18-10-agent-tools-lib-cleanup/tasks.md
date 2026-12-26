## 任务组 1

- [ ] 1.1 拆 `src/lib/`：`result.ts` / `limits.ts` / `http.ts` / `text.ts` / `html.ts` / `page.ts` / `url.ts` / `deepseek-search.ts`；删 `fetch-*.ts` 与 `fetch.ts` barrel；更新 `src/` 内部 import。
- [ ] 1.2 新建 `packages/ai/providers`（`@needle/ai-providers`）：迁出 `src/sag/providers/*` 六文件，删原目录；加 package.json / tsconfig.build.json / dist；根 workspaces、build 链、依赖、build-fresh 表接线，刷 `bun.lock`。
- [ ] 1.3 agent-tools 引用改 `@needle/ai-providers`；provider 测试移到新包；更新 `test/` import；精简无调用者的内部导出；重建两包 `dist`。

## 交付前

- [ ] `bun run gates` 全绿；两包 `dist` 与源码一致。
- [ ] 工具文件仍在 `agent-tools/src/` 顶层；`deepseek-search.ts` 不依赖 html/page/url；`agent-tools/src/sag/providers/` 已删除。
- [ ] 对外导出与行为不变；不改版本号；不改 `src/sag/` 内核。
