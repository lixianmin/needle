/**
 * 业务判断：用 System One 的 `noul` 原语判「这一段本身是不是回答原问题所必需的证据」。
 */
import { JevClassifier, type JevClassifierOptions } from "./jev.js";
import type { Candidate, SystemOneRequestOptions } from "./types.js";
/** 判定口径：sag-wiki 的 `CRITERION` 原文。 */
export declare const CRITERION: string;
/** 上一轮分数的说明：sag-wiki 的 `SCORE_NOTE` 原文。 */
export declare const SCORE_NOTE: string;
/** `criteria.true`：候选本身能提供一条必要事实。 */
export declare const TRUE_CRITERION = "This candidate itself supplies a necessary fact in a supported answer chain, with the required entity identities and relationships.";
/** `criteria.false`：只是背景、指错实体 / 关系，或有用事实只在别的段落里。 */
export declare const FALSE_CRITERION = "The candidate is merely related background, refers to the wrong entity or relationship, or the useful fact occurs only in other context passages.";
/** 业务评判的产出：打分成功的候选，与超单条上下文预算被跳过的候选 id。 */
export type JudgeResult = {
    candidates: Candidate[];
    skipped: string[];
    attempts?: number;
};
/** 业务评判：把候选交给 `noul`，把概率写回 `score`。 */
export declare class EvidenceJudge {
    private readonly _client;
    constructor(client: JevClassifier | JevClassifierOptions);
    judge(query: string, candidates: readonly Candidate[], evidence: readonly Candidate[], options?: SystemOneRequestOptions): Promise<JudgeResult>;
}
/** `AgenticSearch` 依赖的评判形状：真实实现是 `EvidenceJudge`，测试可注入假实现。 */
export type Judge = {
    judge(query: string, candidates: readonly Candidate[], evidence: readonly Candidate[], options?: SystemOneRequestOptions): Promise<JudgeResult>;
};
//# sourceMappingURL=judge.d.ts.map