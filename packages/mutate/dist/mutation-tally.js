/**
 * 变异分数的**形状**与分桶口径：摘要与开单文案都按它写，两处不会各说一套。
 *
 * 从 `scripts/mutate.ts` 切出来放进 `orch/core/`（spec `11-25T23-03-mutation-scope-closeout`）：
 * 这些是纯类型与常量，`orch/core/**` 在 `mutate` 范围里，改坏了会被判分；留在 `scripts/` 则永远
 * 没有分数。读报告、跑 stryker 仍在 `scripts/mutate.ts`（装配与 IO 不进 `orch/core`）。
 */
/** 东八区相对 UTC 的固定偏移（AGENTS.md §10.1：存储与统计用东 8 区，没有夏令时）。 */
export const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1_000;
