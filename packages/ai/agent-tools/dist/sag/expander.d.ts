/**
 * 扩展词：从第一轮留下种子里挑出「原 query 没有、但在证据附近反复出现」的词。
 *
 * score = (1 + ln tf) × idf(term) × (1 + context) × (0.5 + 0.5 × seed.score / maxSeedScore)
 * - `context` = 同一句里原 query 词的 idf 之和；
 * - `idf` = `ln(1 + (N - df + 0.5)/(df + 0.5))`，`N` 是片段数、`df` 来自 `chunk_vocab`；
 * - 实体名短语（连续大写词）整段当一个 term，`kind = "name_phrase"`。
 */
import { FtsStore } from "./store.js";
import type { Candidate, Term } from "./types.js";
/** 从种子片段抽扩展词。 */
export declare class Expander {
    private readonly _store;
    constructor(store: FtsStore);
    /** 抽最多 `limit` 个扩展词，score 降序、同分按词面升序。 */
    expand(query: string, seeds: readonly Candidate[], limit: number): Term[];
    private _rankSeed;
}
//# sourceMappingURL=expander.d.ts.map