import type { Block } from "./chunker-blocks.js";
/** 一段文本切成片后的结果：片文本与其中的句子。 */
export type Part = {
    readonly text: string;
    readonly sentences: readonly string[];
};
/** 一次切块的草稿：标题路径、正文和它包含的句子。 */
export type Draft = {
    readonly heading: string;
    body: string;
    readonly sentences: string[];
};
export declare function draftsOf(blocks: readonly Block[], bodyLimit: number): Draft[];
export declare function applyOverlap(drafts: readonly Draft[], overlapChars: number): void;
//# sourceMappingURL=chunker-sentences.d.ts.map