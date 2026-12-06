/**
 * 一轮变异看护的交接面：固定字段的 MD 摘要（≤25 行）。
 *
 * 为什么不是 JSON：`reports/<时刻>/mutation.json` 是 stryker 自己的输出格式（一个文件几千条突变体），
 * 人和 agent 都不会整份读。这里只渲染「这一轮能不能交接」需要的几个事实，纯函数、可直接钉住行数。
 *
 * 口径见 spec `11-24T11-04-mutation-candidates` 需求 4。
 */
import { type MutantTally, type SurvivedCounts, type SurvivedLocations } from "./mutation-tally.js";
/** 硬上限：超过这个行数的摘要没人看，等于没有交接面。 */
export declare const SUMMARY_MAX_LINES = 25;
export type RoundVerdict = "passed" | "failed" | "error";
/** 渲染摘要需要的全部事实：缺一项就写「没跑成」，不用空串顶上。 */
export interface RoundFacts {
    readonly startAt: number;
    readonly endAt: number;
    /** `null` = 读不到 base，本轮退化全量。 */
    readonly base: string | null;
    readonly head: string;
    readonly candidates: readonly string[];
    readonly fullLane: boolean;
    /** 退化全量 / 无候选的原因；正常一轮是 `null`。 */
    readonly reason: string | null;
    /** 没跑成的原因（stryker 起不来 / worktree add 失败）；跑了就是 `null`。 */
    readonly error: string | null;
    /** 没跑成的真因（`stryker.log` 抽出的 digest）；解析不出来就没有这个字段。 */
    readonly failureDigest?: string;
    /**
     * dry run 自相矛盾的幽灵失败条数；没有矛盾就没这个字段。
     * 有它就在摘要里多一行警告：分数本身不受影响，但同一批幽灵行能把「没有证据」的突变体记成 Killed。
     */
    readonly unattributedFailures?: number;
    /** `null` = 没跑（没跑成 / 无候选）；NaN = 没有有效突变体。 */
    readonly score: number | null;
    readonly breaking: number | null;
    readonly tally: MutantTally | null;
    readonly survivedFiles: readonly string[];
    /** 存活文件的第一处行号（报告没给就是空表）：开单时写进 spec，摘要只列文件名。 */
    readonly survivedLocations: SurvivedLocations;
    /** 每个文件的存活突变体条数：只写「存活文件 N 个」会被读成「N 个突变体」（台账 `t-96czss2a`）。 */
    readonly survivedCounts: SurvivedCounts;
    /**
     * 只有 `NoCoverage` 突变体的文件集（报告没给就是空表）。
     *
     * 零存活轮的开单去重种子用它：同一批没被测到的文件换一个 head 仍是同一笔覆盖债（spec `11-27T17-55`）。
     * 摘要不列这批文件（它只列存活清单），这里只做开单事实的载体。
     */
    readonly noCoverageFiles: readonly string[];
    readonly verdict: RoundVerdict;
    /** 基底有没有写回：只在通过时有意义。 */
    readonly pushed: boolean;
    /** 写回失败的原因；`null` = 没写或写成功。 */
    readonly pushFailure: string | null;
    readonly reportPath: string;
}
/** 东八区 `YYYY-MM-DD HH:mm:ss +08:00`：人读的时刻，与 `reportStamp` 同一偏移。 */
export declare function shanghaiTime(now: number): string;
/**
 * 渲染一轮摘要。保证 `split("\n").length <= SUMMARY_MAX_LINES`：
 * 超了先砍存活清单（砍掉的那部分有「还有 N 个」兜住）。
 */
export declare function renderRoundSummary(facts: RoundFacts): string;
