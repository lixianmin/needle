/** 分块前的中间形态：标题路径、正文与粗粒度类别（text / fence / atom）。 */
export type Block = {
    readonly heading: string;
    readonly text: string;
    readonly kind: "text" | "fence" | "atom";
};
export declare function blocksOf(text: string, base: string): Block[];
//# sourceMappingURL=chunker-blocks.d.ts.map