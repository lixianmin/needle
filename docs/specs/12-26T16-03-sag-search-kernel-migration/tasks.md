## 任务组 1

- [ ] 1.1 迁入 `src/sag/` 核心（types/tokenizer/stopwords/chunker/store/expander/judge/search/search-merge/search-trace/rewrite）并去 teacher 依赖。
- [ ] 1.2 迁入 providers（system-one/siliconflow/opencode/llm-log），自带 HTTP POST 传输且对齐原测试口径。
- [ ] 1.3 实现通用 retrieve（searchForChat 等价）与 shallow-2 retrieve（改写→次轮合并），trace/计时/异常语义对齐。
- [ ] 1.4 `sag.ts` 改名 `sag-search.ts`、测试同步改名，保留旧导出；新增直接可用的 `createSagSearch`/`searchSag`/`createSagSearchTool`。
- [ ] 1.5 更新 `index.ts` 导出与 `package.json` 依赖（jieba-wasm、p-timeout），刷 `bun.lock`。
- [ ] 1.6 移植 teacher 对应测试并补工具直连测试，新包覆盖率 ≥90%，重建 `dist`。

## 交付前

- [ ] `bun run gates` 全绿。
- [ ] 无 teacher 路径/`webx` 依赖；`src/sag.ts` 已不存在。
- [ ] 不改 teacher、不改版本号。
