## 任务组 1

- [ ] 1.1 `packages/got/src/webx/http.ts`：`DEFAULT_TIMEOUT_MS = 10_000`，注释「5 秒」改「10 秒」；更新 `packages/got/test/webx.test.ts` 里的 5 秒 / `5_000` 断言与用例名。
- [ ] 1.2 重建 `packages/got/dist`；`bun run gates` 全绿。

## 交付前

- [ ] `http.ts` 无 `5_000` / 「5 秒」残留；测试全绿；不改版本号与其它包。
