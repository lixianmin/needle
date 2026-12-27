## 任务组 1

- [ ] 1.1 源码拆入口：`agent-tools/index.ts` 收窄为浏览器安全 web barrel；`src/index.ts` 导出 web + `registerWebTools` + providers；新增 `src/node.ts` 导出 `./index.js` + SAG/sag-search 全部导出；`packages/ai/package.json` `exports` 加 `./node`。
- [ ] 1.2 核对根入口静态依赖图无 `bun:*` / `node:*` / `jieba-wasm` / `sag/` / `sag-search.ts`；更新测试 import 与 `exports.test.ts`；新增 `bun build --target=browser` 成功与导出清单断言测试。
- [ ] 1.3 重建 `packages/ai/dist`；`bun run gates` 全绿（覆盖率 ≥90%）。

## 交付前

- [ ] 根入口浏览器打包成功且只有 web 工具 + providers；`@needle/ai/node` 含根全部 + sag_search/SAG 内核。
- [ ] `exports` 有 `.` / `./node`；`bun run gates` 全绿；不改版本号、行为、SAG 内核与 teacher。
