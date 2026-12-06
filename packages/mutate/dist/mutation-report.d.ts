/**
 * Stryker JSON 报告的**纯读法**：分桶、分数、判定、存活清单。
 *
 * 从 `scripts/mutate.ts` 切进 `orch/core/`（台账 `t-m5hym13w`）：`scripts/**` 不在
 * `stryker.conf.json` 的 `mutate` 范围里，留在那里就永远没有分数。读文件、跑 stryker 仍在
 * `scripts/mutate.ts`（装配与 IO 不进 `orch/core`）。
 */
import { type MutantTally, type SurvivedCounts, type SurvivedLocations } from "./mutation-tally.js";
/** 存活突变体摘要最多打这么多条：完整清单在报告里，终端刷屏没有信息量。 */
export declare const SURVIVED_HEAD = 10;
/** 报告里一个突变体（只取这里读的字段）。 */
interface Mutant {
    readonly mutatorName: string;
    readonly status: string;
    readonly location: {
        readonly start: {
            readonly line: number;
        };
    };
}
/** Stryker JSON 报告里这里读的那一层。 */
export interface MutationReport {
    readonly files: Record<string, {
        readonly mutants: readonly Mutant[];
    }>;
}
export declare function tallyMutants(report: MutationReport): MutantTally;
/**
 * 变异分数：`(killed + timeout) / (killed + timeout + survived + noCoverage)`。
 *
 * 与 `mutation-testing-metrics` 的 `mutationScore` 逐字一致：error 不进分母，
 * 一个有效突变体都没有时是 NaN（Stryker 的表格把它印成 `n/a`）。
 */
export declare function mutationScore(tally: MutantTally): number;
/** 退出码口径：低于 break 即 1；没设门槛或没有有效突变体（NaN）不算失败。 */
export declare function verdictOf(tally: MutantTally, breaking: number | null): number;
/** 门槛那一行的结论词：NaN 是「没有有效突变体」，不能念成「未设门槛」（break 明明设了）。 */
export declare function verdictText(score: number, breaking: number | null): string;
/** 还留着存活突变体的文件名（去重、按报告里的顺序），摘要的「存活清单」用它。 */
export declare function survivedFileNames(report: MutationReport): string[];
/**
 * 还留着 `NoCoverage` 突变体的文件名（去重、按报告里的顺序）。
 *
 * 零存活轮的覆盖债就是这批文件：变异单的去重种子用它（`mutation-ticket` 的 `nocov:` 键），
 * 而不是用 head —— 同一批没被测到的文件换一个提交，仍是同一笔债。
 */
export declare function noCoverageFileNames(report: MutationReport): string[];
export declare function survivedLocations(report: MutationReport): SurvivedLocations;
/**
 * 每个文件的存活突变体条数（台账 `t-96czss2a`）：只有「存活文件 N 个」会被读成
 * 「N 个突变体存活」——今晚真发生过一次（133 个被当成 1 个）。这里给出每文件的真实条数。
 */
export declare function survivedCounts(report: MutationReport): SurvivedCounts;
/** 存活突变体摘要（文件:行 变异算子），最多 {@link SURVIVED_HEAD} 条。 */
export declare function survivedLines(report: MutationReport, head?: number): string[];
export {};
