export type ContentKind = "html" | "text" | "unsupported";
export type FetchShape = {
    readonly url: string;
    readonly status: number;
    readonly contentType: string;
    readonly bytes: number;
    readonly body: string;
    readonly maxChars: number;
    readonly sourceMark: string;
};
export declare function contentKind(contentType: string): ContentKind;
/** 删注释与 script/style 后去标签、解实体、收空白：只求给模型一份可读正文。 */
export declare function htmlToText(html: string): string;
export declare function truncate(text: string, maxChars: number): string;
/** 结构化的一份先算出来：最终 URL / 状态 / 来源标记与正文同源。 */
export declare function shapeFetch(input: FetchShape): string;
//# sourceMappingURL=fetch-html.d.ts.map