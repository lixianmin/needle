/**
 * `mutate:diff` 车道的**纯判定**：改动集合与 `mutate` 范围的交集、回执的文本。
 *
 * 从 `scripts/mutate-diff.ts` 切进 `orch/core/`（台账 `t-m5hym13w`）：`scripts/**` 不在
 * `stryker.conf.json` 的 `mutate` 范围里，留在那里就永远没有分数。跑 git、拿锁、跑 stryker 现在在
 * 包内的 `src/run.ts` / `src/diff.ts`（装配与 IO 不进 `orch/core`），那份 `scripts/mutate-diff.ts`
 * 已随 `12-07T12-07-mutation-kick-wiring` A.4 删除。
 */
/**
 * 改动集合与 stryker `mutate` 范围的交集。
 *
 * 口径同 Stryker：命中任一包含项且不命中任何 `!` 排除项才算在范围内。
 */
export declare function selectScopedFiles(changed: readonly string[], patterns: readonly string[]): string[];
/** 回执的输入：四个必答项（基线、交集、锁、报告）都在这里。 */
interface ScopedReceipt {
    readonly base: string;
    readonly files: readonly string[];
    readonly reportPath: string;
    readonly leaseUrl: string;
    readonly waitedMs: number;
}
/** 回执里必须出现的一句：别让人以为未提交的改动也被变异过。 */
export declare const NOT_COMMITTED_NOTE = "\u6CE8\u610F\uFF1A\u672A\u63D0\u4EA4\u7684\u5DE5\u4F5C\u533A\u6539\u52A8\u4E0D\u8986\u76D6\uFF08\u53EA\u8BA4\u5DF2\u63D0\u4EA4\u7684 <base>...HEAD \u6539\u52A8\uFF09";
/** 回执：先写清楚跑的是什么范围，再交给 stryker 的分数行。 */
export declare function diffReceipt(receipt: ScopedReceipt): string[];
export {};
