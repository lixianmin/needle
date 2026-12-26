# worklog：12-26T18-58-ai-single-package / 1

## 第 1 轮

### 本轮做了什么

按 spec / tasks 把 `packages/ai` 合并为单包 `@needle/ai`：建根 `package.json` / `tsconfig.build.json` / `index.ts`，
原 `agent-tools/src/*` 与 `providers/src/*` 去掉 `src` 层直接放进 `packages/ai/agent-tools/` 与
`packages/ai/providers/`，两包测试合并到 `packages/ai/test/` 并改 import；删除旧两包的
`package.json` / `tsconfig.build.json` / `src` / `dist`；更新根 `package.json`、`tsconfig.json`、
`test/build-fresh.test.ts`、`scripts/check-coverage.ts`、`.githooks/pre-commit`；刷新 `bun.lock`；
清理旧 workspace 链接并重建 `packages/ai/dist`。

### 关键判断与理由

1. **先 rebase `main`（`bba9955`）。** 分叉点早于 `providers` 拆包与 lib 分层提交，先 rebase 才能按 spec 现状改。
2. **包入口 `packages/ai/index.ts` 只 `export * from "./agent-tools/index.js"`。** 原 agent-tools 入口已通过
   `sag/index.ts` 完整再导出了 providers 的类 / 常量，`export *` 保持全部对外导出名且避免重名冲突；
   `agent-tools/index.ts` 内容除注释与 provider 改相对路径外未变。
3. **同包引用路径用 `../../providers/index.js`。** `agent-tools/sag/*.ts` 位于 `packages/ai/agent-tools/sag/`，
   到 `packages/ai/providers/index.ts` 需要上两级；测试在 `packages/ai/test/` 下用 `../providers/index.js`
   与 `../agent-tools/...` 直接打源码。
4. **`scripts/check-coverage.ts` 按包归集。** `packageNames` 把有 `src/` 或根 `index.ts` 的 workspace 包都纳入；
   `packageOf` 将 `packages/ai/index.ts` 及 `packages/ai/{agent-tools,providers}/` 归到 `ai`，其余包规则不变。
5. **`test/build-fresh.test.ts` 兼容无 `src` 层的包。** `sourceFiles` / `sourceMtime` 对 `packages/ai` 走包根并跳过
   `dist` / `test` / `node_modules`，避免把 `.d.ts` 与测试算进源码映射比对。
6. **`.githooks/pre-commit` 去掉不再匹配的 `packages/*/*/package.json` 与 `packages/*/*/dist`。** 旧两层 glob 在
   嵌套包删除后会展开为字面量，`git add` 直接 fatal；新 `packages/*/package.json` 与 `packages/*/dist` 覆盖
   `packages/ai/package.json` 与 `packages/ai/dist`。
7. **旧 workspace 链接清理。** `bun install` 在共享 `node_modules` 软链上新增 `@needle/ai`，但无法 prune 旧链接；
   用 `find ... -delete` 只删软链条目 `node_modules/@needle/agent-tools` / `ai-providers`。

### 没做成的事与原因

- 没跑任何变异命令（由 `merge` 的 kick 轮验证）。
- 没改版本号、`tasks.md`、`sag/` 内核逻辑与工具行为 / schema / 文案。
- 没改历史 `docs/specs/**` 里的旧包名引用（历史资料，非运行时引用）。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test test/build-fresh.test.ts test/version-lock.test.ts` → 290 pass / 0 fail，退出码 0。
- 包名导出测试：`packages/ai/test/exports.test.ts` → 4 pass / 0 fail，退出码 0。
- `bunx tsc --noEmit` → 退出码 0（无输出）。
- `bun run gates`（全档）→ 退出码 0：1480 pass / 0 fail；`packages/ai` 行覆盖 98.83%（2799/2832），
  六包均 ≥ 90%；`example:typecheck` 通过；`node smoke ok`。
- 写完 worklog 后 `bun run gates:fast`（`bun install` → `example:install` → `bun test`）→ 退出码 0（1480 pass / 0 fail）。

### 交付 HEAD 短 sha

见 `.delivered`（本轮提交后的 HEAD 短 sha）。
