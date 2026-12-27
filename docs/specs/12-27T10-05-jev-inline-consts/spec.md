<!-- change-id: 12-27T10-05-jev-inline-consts created: 2026-12-27T10:05:00.000+08:00 -->

# `providers/jev.ts` 的单处使用常量收进函数内部

## 出处

人类 2026-12-27 指示：`jev.ts` 里像 `SILICONFLOW_JEV_MODEL`、`SILICONFLOW_BASE_URL` 这类只在对应方法里
用到的变量，其它地方没有用，直接放进方法内部。

## 现状（已核）

- `packages/ai/src/providers/jev.ts` 顶层声明了：
  - `OPENCODE_PROVIDER_ID`、`SILICONFLOW_PROVIDER_ID`、`OPENCODE_JEV_MODEL`、`SILICONFLOW_JEV_MODEL`（export）
  - `SILICONFLOW_BASE_URL`、`SILICONFLOW_CONTEXT_WINDOW`（私有）
- 实际只在 `createSiliconflowJevProvider()` 与 `jevModelOf()` 两处用到（其余引用只是 `providers/index.ts` /
  `agent-tools/index.ts` 的转出与测试断言）。

## 范围

1. `packages/ai/src/providers/jev.ts`：
   - 删掉顶层这 6 个常量；在 `createSiliconflowJevProvider()` 内使用局部常量/字面量（provider id `"siliconflow"`、
     模型 id `"Kev-4b"`、baseUrl `"https://api.siliconflow.cn/v1"`、contextWindow `32_000` 等）；
   - `jevModelOf()` 内按 `kind` 用局部映射（`"opencode-go"/"jev-1.14"` 与 `"siliconflow"/"Kev-4b"`）。
   - 导出仅保留 `createSiliconflowJevProvider`、`createJevModels`、`jevModelOf`、`jevKindOf`、`JevProviderKind`。
2. `packages/ai/src/providers/index.ts` 以及根入口/node 入口的导出清单去掉这四个常量名（按当前入口布局调整）。
3. 更新 `packages/ai/test/jev.test.ts`、`exports.test.ts` 等对这些常量的引用：改用模型对象字段或字面量断言，不删无关断言；
   重建 `packages/ai/dist`；`bun run gates` 全绿。
4. 不改行为、不改版本号、不改 teacher。

## 验收

- `providers/jev.ts` 顶层没有这 6 个常量；`grep` 这些名字（历史 docs/dist 除外）无导出/引用。
- `bun run gates` 全绿；`@needle/ai` 根/node 入口其余导出不变。
