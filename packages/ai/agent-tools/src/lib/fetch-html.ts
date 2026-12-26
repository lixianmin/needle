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

const ENTITIES: readonly (readonly [RegExp, string])[] = [
  [/&nbsp;/gi, " "],
  [/&lt;/gi, "<"],
  [/&gt;/gi, ">"],
  [/&quot;/gi, '"'],
  [/&#0*39;/g, "'"],
  [/&apos;/gi, "'"],
  [/&amp;/gi, "&"],
];
function decodeEntities(text: string): string {
  return ENTITIES.reduce((result, [pattern, value]) => result.replace(pattern, value), text);
}

function stripComments(html: string): string {
  let kept = "";
  let rest = html;
  for (;;) {
    const start = rest.indexOf("<!--");
    if (start === -1) {
      return kept + rest;
    }

    const end = rest.indexOf("-->", start);
    if (end === -1) {
      return kept + rest;
    }

    kept += `${rest.slice(0, start)} `;
    rest = rest.slice(end + 3);
  }
}

/** 删注释与 script/style 后去标签、解实体、收空白：只求给模型一份可读正文。 */
export function htmlToText(html: string): string {
  const stripped = stripComments(html)
    .replace(/<script\b.*?<\/script>/gis, " ")
    .replace(/<style\b.*?<\/style>/gis, " ")
    .replace(/<[^<>]*>/g, " ");
  return decodeEntities(stripped).replace(/\s+/g, " ").trim();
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
