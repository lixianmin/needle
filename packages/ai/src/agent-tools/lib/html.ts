// html-to-text 10.x 不随附类型声明；这里只用 convert(html, { wordwrap: false })。
// @ts-expect-error -- 依赖包未提供 .d.ts
import { convert } from "html-to-text";

import { MAX_RESPONSE_BYTES } from "./limits.js";
import { truncate } from "./text.js";

export type ContentKind = "html" | "text" | "unsupported";
export type FetchShape = {
  readonly url: string;
  readonly status: number;
  readonly contentType: string;
  readonly bytes: number;
  readonly body: string;
  readonly maxChars: number;
  readonly sourceMark: string;
  readonly capped?: boolean;
};
export function contentKind(contentType: string): ContentKind {
  const bare = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (bare === "text/html") {
    return "html";
  }

  // JS/ECMAScript 按纯文本放行；text/javascript 与 text/ecmascript 已由 text/* 覆盖。
  return bare.startsWith("text/") ||
    bare === "application/json" ||
    bare === "application/xml" ||
    bare === "application/javascript" ||
    bare === "application/x-javascript" ||
    bare === "application/ecmascript"
    ? "text"
    : "unsupported";
}

/** 用 html-to-text 把 HTML 转成可读正文：去注释 / script / style、解实体、按块分段。 */
export function htmlToText(html: string): string {
  return convert(html, { wordwrap: false }).trim();
}

/** 结构化的一份先算出来：最终 URL / 状态 / 来源标记与正文同源。 */
export function shapeFetch(input: FetchShape): string {
  const mark = input.sourceMark === "" ? "" : `${input.sourceMark}\n`;
  const limit = input.capped === true ? `，已到 ${MAX_RESPONSE_BYTES} 字节上限，后续未读` : "";
  const head = `${mark}最终 URL：${input.url}（status ${input.status}，${input.contentType}，${input.bytes} 字节${limit}）`;
  return `${head}\n\n${truncate(input.body, input.maxChars)}`;
}
