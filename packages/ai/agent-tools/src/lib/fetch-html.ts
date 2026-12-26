// html-to-text 10.x 不随附类型声明；这里只用 convert(html, { wordwrap: false })。
// @ts-expect-error -- 依赖包未提供 .d.ts
import { convert } from "html-to-text";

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
export function contentKind(contentType: string): ContentKind {
  const bare = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (bare === "text/html") {
    return "html";
  }

  return bare.startsWith("text/") || bare === "application/json" || bare === "application/xml"
    ? "text"
    : "unsupported";
}

/** 用 html-to-text 把 HTML 转成可读正文：去注释 / script / style、解实体、按块分段。 */
export function htmlToText(html: string): string {
  return convert(html, { wordwrap: false }).trim();
}

export function truncate(text: string, maxChars: number): string {
  return text.length <= maxChars
    ? text
    : `${text.slice(0, maxChars)}\n…（已截断，原文 ${text.length} 字符）`;
}

/** 结构化的一份先算出来：最终 URL / 状态 / 来源标记与正文同源。 */
export function shapeFetch(input: FetchShape): string {
  const mark = input.sourceMark === "" ? "" : `${input.sourceMark}\n`;
  const head = `${mark}最终 URL：${input.url}（status ${input.status}，${input.contentType}，${input.bytes} 字节）`;
  return `${head}\n\n${truncate(input.body, input.maxChars)}`;
}
