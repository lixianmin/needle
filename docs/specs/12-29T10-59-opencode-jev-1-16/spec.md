<!-- change-id: 12-29T10-59-opencode-jev-1-16 created: 2026-12-29T10:59:00+08:00 -->

# 12-29T10-59-opencode-jev-1-16

## 需求
opencode 的 jev 分类模型版本从 `jev-1.14` 换成 `jev-1.16`（人类 2026-12-29 指示）。

## 现状
- `packages/ai/src/providers/jev.ts:66`：`opencode: { providerId: "opencode-go", modelId: "jev-1.14" }`。
- pi-ai 1.12 的 opencode-go provider 目录里已有 `jev-1.14` 与 `jev-1.16` 两条。
- 7 处测试断言写着 `jev-1.14`（`packages/ai/test/{sag-entries,exports,jev-judge,jev}.test.ts`）。

## 范围
- `packages/ai/src/providers/jev.ts`：`jev-1.14` → `jev-1.16`。
- `packages/ai/test/` 里 7 处断言同步改 `jev-1.16`（含用例标题文案里的 `jev-1.14`）。
- 重建 `packages/ai/dist`。

## 不做
- 不改 siliconflow 的 `Kev-4b`。
- 不改历史 docs/specs 里的旧记录。

## 验收
1. `packages/ai/src` 与 `packages/ai/test` 里不再有 `jev-1.14`。
2. `bun run build:ai`、`bun run gates`、`bun run lint` 通过。
