/**
 * 中英停用词表：索引口径与查询口径共用。
 *
 * 这两张表是检索口径的一部分：改动等于改索引内容，入库过的文档要重建索引才对得上。
 * 只收高频虚词，实词（工具、划分、模型……）一个不动。
 */
/** 中文停用词：只收高频虚词，实词（工具、划分、模型……）一个不动。 */
export declare const ZH_STOPWORDS: ReadonlySet<string>;
/** 英文停用词：冠词、代词、介词、助动词与最常见的连接词。 */
export declare const EN_STOPWORDS: ReadonlySet<string>;
//# sourceMappingURL=stopwords.d.ts.map