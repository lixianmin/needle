import type { Candidate } from "./types.js";
/** 数字 id 按数值比，非数字退化为字典序。 */
export declare function compareIds(left: string, right: string): number;
/** 按分数降序，平分时保召回顺序，再按 id 稳定排序。 */
export declare function rank(candidates: readonly Candidate[]): Candidate[];
/** 多份候选按位置交替合并（同 id 去重）。 */
export declare function interleave(lists: readonly (readonly Candidate[])[], limit: number): Candidate[];
/** 多组候选按 id 合并：同一 id 取最后一组。 */
export declare function mergeById(...groups: readonly (readonly Candidate[])[]): Candidate[];
/** 并集后按最高分取前 limit 条：同一 id 只留最高分那条，按首次出现定序。 */
export declare function mergeBest(lists: readonly (readonly Candidate[])[], limit: number): Candidate[];
//# sourceMappingURL=search-merge.d.ts.map