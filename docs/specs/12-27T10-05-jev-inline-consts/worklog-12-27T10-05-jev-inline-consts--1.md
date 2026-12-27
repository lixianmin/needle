# worklog：12-27T10-05-jev-inline-consts / 1

## 第 1 轮

### 本轮做了什么

1. `packages/ai/src/providers/jev.ts` 删除 6 个顶层常量（4 个导出常量与 2 个私有常量）：
   `createSiliconflowJevProvider()` 内改用局部常量 `providerId` / `modelId` / `baseUrl` / `contextWindow`；
   `jevModelOf()` 内按 `kind` 用局部映射取对应的 provider / 模型 id。
2. `packages/ai/src/providers/index.ts` 与根入口重新导出清单 `packages/ai/src/agent-tools/index.ts`
   去掉这四个常量的导出，只保留 `createSiliconflowJevProvider` / `createJevModels` / `jevModelOf` /
   `jevKindOf` / `JevProviderKind`。当前入口布局只有根入口 `.`（`package.json` 的 `exports`），没有独立 node 入口。
3. 更新测试引用：`packages/ai/test/jev.test.ts` 与 `packages/ai/test/sag-entries.test.ts` 改用字面量或模型字段；
   `packages/ai/test/exports.test.ts` 改为对两个模型对象字段的字面量断言，保留原有覆盖语义。
4. 重建 `packages/ai/dist`（`bun run build:ai` 与全量门禁内的构建）。

### 关键判断与理由

1. **同时更新 `agent-tools/index.ts` 与 `sag-entries.test.ts`。** 全仓 grep 发现除 spec 列出的两处外，
   根入口的导出清单和 `sag-entries.test.ts` 也引用了旧常量；不更新会导致类型检查与测试失败。
2. **`jevModelOf()` 用局部映射表。** 保持原有行为：`opencode` 对应 `opencode-go` / `jev-1.14`，
   其余 `siliconflow` 对应 `siliconflow` / `Kev-4b`。
3. **不改版本号、行为与 teacher。** 符合 spec 的不做范围。

### 没做成的事与原因

- 未跑任何变异命令（交 `merge` 的 kick 轮验证）。
- 未改 `spec.md`、`tasks.md`、版本号与 teacher。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test/jev.test.ts packages/ai/test/exports.test.ts packages/ai/test/sag-entries.test.ts`
  → 14 pass / 0 fail，退出码 0。
- `bun run build:ai` → 退出码 0。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run gates`（install / example:install / build / tsc / test / coverage / example:typecheck / smoke）
  → 1516 pass / 0 fail（106 files），退出码 0；覆盖率各包 ≥ 90%；`node smoke ok`。

### nit

- 首轮评审，无上一轮 `### nit` 条目。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1516 pass / 0 fail（106 files），退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。

## 第 2 轮

### 本轮做了什么

1. 将第 1 轮提交 rebase 到最新 `main`（`f66357c`，`ai-browser-node-exports` 已合并）。
2. 冲突按新入口布局解：`packages/ai/src/agent-tools/index.ts` 取 main 的浏览器安全 web barrel；
   根入口 `src/index.ts` 与 node 入口 `src/node.ts` 都经 `providers/index.ts` 导出 providers，
   这四个旧常量在 `providers/index.ts` 已不再导出，因此根/node 入口均无旧常量。
3. `packages/ai/test/exports.test.ts` 合并双方语义：root 保留不含 SAG 与工具名断言，
   旧四个常量断言改为对 `jevModelOf` 模型对象字段的字面量断言；node 测试保留 SAG 导出断言。
4. 重新执行 `bun run build:ai` 重建 `packages/ai/dist`（含新的 `dist/node.*` 与根入口）。
5. 确认 `providers/jev.ts` 的 6 个顶层常量已删除并内联到两个函数；
   `jev.test.ts` / `sag-entries.test.ts` 均已改为字面量。

### 关键判断与理由

1. **以新入口布局为准。** `agent-tools/index.ts` 不再承载 providers 或 SAG 导出，
   直接采用 main 版本；旧常量不再出现在 `providers/index.ts`，根/node 入口通过统一转出自动生效。
2. **不把 `LlmLogStore` 断言带回根入口测试。** 新布局下 `LlmLogStore` 属 node 入口，
   合并时只保留 main 的 node 测试断言，避免根入口断言失败。

### 没做成的事与原因

- 未跑任何变异命令（交 `merge` 的 kick 轮验证）。
- 未改 `spec.md`、`tasks.md`、版本号与 teacher。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test/jev.test.ts packages/ai/test/exports.test.ts packages/ai/test/sag-entries.test.ts packages/ai/test/browser-entry.test.ts`
  → 17 pass / 0 fail，退出码 0。
- `bun run build:ai` → 退出码 0。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run gates`（install / example:install / build / tsc / test / coverage / example:typecheck / smoke）
  → 1519 pass / 0 fail（107 files），退出码 0；覆盖率各包 ≥ 90%；`node smoke ok`。

### nit

- 第 2 轮无上一轮评审 `### nit` 条目。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1519 pass / 0 fail（107 files），退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。
