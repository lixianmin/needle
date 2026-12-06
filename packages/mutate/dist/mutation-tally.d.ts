/**
 * 变异分数的**形状**与分桶口径：摘要与开单文案都按它写，两处不会各说一套。
 *
 * 从 `scripts/mutate.ts` 切出来放进 `orch/core/`（spec `11-25T23-03-mutation-scope-closeout`）：
 * 这些是纯类型与常量，`orch/core/**` 在 `mutate` 范围里，改坏了会被判分；留在 `scripts/` 则永远
 * 没有分数。读报告、跑 stryker 仍在 `scripts/mutate.ts`（装配与 IO 不进 `orch/core`）。
 */
/** 东八区相对 UTC 的固定偏移（AGENTS.md §10.1：存储与统计用东 8 区，没有夏令时）。 */
export declare const SHANGHAI_OFFSET_MS: number;
/** 按状态分桶（口径与 Stryker 一致：error 不计分，也不进分母）。 */
export interface MutantTally {
    readonly killed: number;
    readonly timeout: number;
    readonly survived: number;
    readonly noCoverage: number;
    readonly runtimeError: number;
    readonly compileError: number;
}
/**
 * 存活文件 → 报告里第一处 `Survived` 的行号。
 *
 * 报告没给行号的文件**不出现**在这个表里：调用方据此写「报告未给位置」，不许编一个位置。
 */
export type SurvivedLocations = Readonly<Record<string, number>>;
/**
 * 存活文件 → 该文件里存活突变体的条数（台账 `t-96czss2a`）。
 *
 * 与 {@link SurvivedLocations} 并存而不是合成一个对象：位置可以缺（报告没给行号），条数不会缺。
 */
export type SurvivedCounts = Readonly<Record<string, number>>;
