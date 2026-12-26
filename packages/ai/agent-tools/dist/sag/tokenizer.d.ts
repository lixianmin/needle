/** 分词器：构造时定语言，之后暴露索引用 `tokenize` 与查询用 `tokenizeQuery`。 */
export declare class Tokenizer {
    private readonly _language;
    constructor(options?: {
        readonly language?: string;
    });
    /** 语言标签：只作记录。 */
    get language(): string;
    /**
     * 索引口径：`cut_for_search`，精确词 + 子词。写进 FTS 的就是它。
     */
    tokenize(text: string): string[];
    /**
     * 查询口径：`cut` 精确粒度，且丢单字 CJK。查询词表与扩展词都用它。
     */
    tokenizeQuery(text: string): string[];
}
//# sourceMappingURL=tokenizer.d.ts.map