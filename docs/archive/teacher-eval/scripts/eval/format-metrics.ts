/**
 * 排版对照的客观代理与格式硬计数（spec 12-16T11-45 范围 3 R1/R3；B 臂口径见 spec 12-16T20-11）：
 * 不经评委，直接用现有解析器硬数：A 走 `format.tsx` 的 `parseMarkdown`，B 走开放 HTML 的可见正文 / 结构统计。
 *
 * 口径：
 * - `visualBlocks`：A = `tiers` / `steps` / `diagram` / `table` 块数；
 *   B = `section` / `table` / `figure` / `ul` / `ol` 元素数（SVG 在 figure 里不重复计）；
 * - `conclusionFirst`：第一个内容块是普通段落（A：`para`，B：`p`）且不超过 200 字；
 * - `avgParagraphChars`：普通段落平均字数（空白压成一个空格后按码点数）；
 * - `totalChars`：回答纯文本总字数（同上口径）；
 * - `formatValid`：A = 容器解析无 `raw` 降级且每个开头的容器都解析成功；
 *   B = 非空、至少有一个 HTML 元素、不含外链资源 URL / 外网请求
 *   （脚本 / 样式 / SVG / 动画 / 点击交互 / 未知标签都不再判非法）。
 * - `interactiveCount`（spec 12-17T20-33）：B = `<button>` / `<input>` / `<select>` 元素数
 *   + 内联事件属性（`on…=`，如 `onclick`）数 + `.addEventListener(` 调用数；A 无脚本能力，记 0；
 * - `animationCount`（spec 12-17T20-33）：B = `@keyframes` + CSS `animation*:` / `transition*:` 声明数；A 记 0；
 * - `textShare`（spec 12-17T20-33）：可见文字字数 / (可见文字字数 + 100 × (visualBlocks + interactiveCount))，
 *   即视觉块与交互控件各按 100 字正文等量估重；≤ `TEXT_SHARE_GOAL` 记文字占比达标。
 */
import { parseMarkdown, plainText } from "../../web/src/chat/format.tsx";
import { type SafeNode, sanitizeReportOf } from "../../web/src/chat/html.ts";

/** 对照的两臂：`current` = 现有容器版式，`html` = 开放自包含 HTML 版式。 */
export type EvalFormat = "current" | "html";

/** 一条回答的客观代理与格式硬计数。 */
export interface AnswerMetrics {
  readonly visualBlocks: number;
  readonly conclusionFirst: boolean;
  readonly avgParagraphChars: number;
  readonly totalChars: number;
  readonly formatValid: boolean;
  readonly paragraphCount: number;
  readonly interactiveCount: number;
  readonly animationCount: number;
  readonly textShare: number;
}

const CONCLUSION_MAX_CHARS = 200;
/** 文字占比达标线：可见文字占比 ≤ 50%（spec 12-17T20-33 验收 2）。 */
export const TEXT_SHARE_GOAL = 0.5;
/** 一个视觉块 / 交互控件按 100 字正文等量估重（约一张图或一个控件的视觉占位）。 */
const VISUAL_UNIT_CHARS = 100;

/** 可见文字占比：文字字数 / (文字字数 + 视觉估重)；两者都为 0 时记 0。 */
function textShareOf(textChars: number, visualBlocks: number, interactiveCount: number): number {
  const weighted = textChars + VISUAL_UNIT_CHARS * (visualBlocks + interactiveCount);

  return weighted === 0 ? 0 : textChars / weighted;
}

function countMatchesOf(answer: string, pattern: RegExp): number {
  return [...answer.matchAll(pattern)].length;
}

/** 空白压成一个空格后按码点数。 */
function charCount(text: string): number {
  return [...text.replace(/\s+/gu, " ").trim()].length;
}

function blockTextLength(spans: readonly { readonly text: string }[]): number {
  return charCount(spans.map((span) => span.text).join(""));
}

const CONTAINER_OPENER = /^:::\s*(?:tiers|steps|diagram)\s*$/gmu;
const CONTAINER_OPEN_LINE = /^:::\s*(?:tiers|steps|diagram)\s*$/u;
const CONTAINER_CLOSE_LINE = /^:::\s*$/u;

function currentMetricsOf(answer: string): AnswerMetrics {
  const blocks = parseMarkdown(answer);
  const visual = blocks.filter(
    (block) =>
      block.kind === "tiers" ||
      block.kind === "steps" ||
      block.kind === "diagram" ||
      block.kind === "table",
  ).length;
  // Stryker disable next-line ConditionalExpression, MethodExpression: paragraphs 下游第 58 行仍按 para 过滤，先滤全部块与只滤 para 等价
  const paragraphs = blocks.filter((block) => block.kind === "para");
  const paragraphLengths = paragraphs.flatMap((block) =>
    // Stryker disable next-line ConditionalExpression: paragraphs 已只含 para，条件恒真等价
    block.kind === "para" ? [blockTextLength(block.spans)] : [],
  );
  // Stryker disable next-line ConditionalExpression, StringLiteral: raw 只在块尾或整条回答退化时出现，找不到非 raw 与取首块在 conclusionFirst 上等价
  const firstContent = blocks.find((block) => block.kind !== "raw");
  const firstLength =
    firstContent?.kind === "para" ? blockTextLength(firstContent.spans) : Number.POSITIVE_INFINITY;
  const openers = [...answer.matchAll(CONTAINER_OPENER)].length;
  const parsedContainers = blocks.filter(
    (block) => block.kind === "tiers" || block.kind === "steps" || block.kind === "diagram",
  ).length;
  // Stryker disable next-line ConditionalExpression, MethodExpression, ArrowFunction, StringLiteral: raw 块必来自一个被 CONTAINER_OPENER 计数的 opener，parsedContainers 必小于 openers，hasRaw 不影响 formatValid，等价
  const hasRaw = blocks.some((block) => block.kind === "raw");
  const textChars = charCount(plainText(answer));

  return {
    visualBlocks: visual,
    conclusionFirst: firstLength <= CONCLUSION_MAX_CHARS,
    avgParagraphChars:
      paragraphLengths.length === 0
        ? 0
        : paragraphLengths.reduce((sum, value) => sum + value, 0) / paragraphLengths.length,
    totalChars: textChars,
    formatValid: !hasRaw && parsedContainers >= openers,
    paragraphCount: paragraphLengths.length,
    // A 臂是纯 Markdown 容器，不支持脚本 / 交互 / 动画
    interactiveCount: 0,
    animationCount: 0,
    textShare: textShareOf(textChars, visual, 0),
  };
}

const HTML_VISUAL_TAGS: ReadonlySet<string> = new Set(["section", "table", "figure", "ul", "ol"]);
const HTML_COMMENT = /<!--[\s\S]*?-->/gu;
const HTML_SCRIPT_STYLE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu;
const HTML_UNCLOSED_SCRIPT_STYLE = /<(?:script|style)\b[^>]*>[\s\S]*$/iu;
const HTML_TAG = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)\b[^>]*>/gu;
const HTML_BLOCK_TAGS: ReadonlySet<string> = new Set([
  "section",
  "div",
  "main",
  "article",
  "header",
  "footer",
  "nav",
  "aside",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "figure",
  "figcaption",
  "blockquote",
  "pre",
  "br",
  "hr",
]);
const HTML_OPEN_TAG = /<[a-zA-Z][a-zA-Z0-9:-]*(?:\s[^<>]*)?\/?>/u;
const HTML_INTERACTIVE_ELEMENT = /<(?:button|input|select)\b/giu;
const HTML_INLINE_EVENT_ATTR = /\son[a-z]+\s*=/giu;
const HTML_ADD_EVENT_LISTENER = /\.addEventListener\s*\(/gu;
const HTML_KEYFRAMES = /@(?:-[a-z]+-)?keyframes\b/giu;
const HTML_ANIMATION_DECL = /\banimation(?:-[a-z]+)?\s*:/giu;
const HTML_TRANSITION_DECL = /\btransition(?:-[a-z]+)?\s*:/giu;

function interactiveCountOf(answer: string): number {
  return (
    countMatchesOf(answer, HTML_INTERACTIVE_ELEMENT) +
    countMatchesOf(answer, HTML_INLINE_EVENT_ATTR) +
    countMatchesOf(answer, HTML_ADD_EVENT_LISTENER)
  );
}

function animationCountOf(answer: string): number {
  return (
    countMatchesOf(answer, HTML_KEYFRAMES) +
    countMatchesOf(answer, HTML_ANIMATION_DECL) +
    countMatchesOf(answer, HTML_TRANSITION_DECL)
  );
}

const SVG_XMLNS_URL =
  /\bxmlns(?::[a-z0-9_-]+)?\s*=\s*(?:"https?:\/\/www\.w3\.org\/[^"]*"|'https?:\/\/www\.w3\.org\/[^']*')/giu;
const EXTERNAL_HTTP_URL = /https?:\/\//iu;
const PROTOCOL_RELATIVE_RESOURCE = /\b(?:src|href|xlink:href)\s*=\s*["']?\s*\/\//iu;
const EXTERNAL_CSS_URL = /url\s*\(\s*["']?\s*(?:https?:)?\/\//iu;
const NETWORK_REQUEST_API =
  /\b(?:fetch|importScripts|sendBeacon)\s*\(|\bnew\s+(?:WebSocket|EventSource|XMLHttpRequest)\b|\bXMLHttpRequest\s*\(/u;

/** 剥掉 HTML 注释与 `<style>` / `<script>` 整块（含未闭合到文末的）。 */
function withoutStyleAndScript(answer: string): string {
  return answer
    .replace(HTML_COMMENT, "")
    .replace(HTML_SCRIPT_STYLE, "")
    .replace(HTML_UNCLOSED_SCRIPT_STYLE, "");
}

/** HTML 版可见正文：先剥 style/script 与注释，再把标签换掉（块级标签留换行）。 */
function visibleHtmlTextOf(answer: string): string {
  return withoutStyleAndScript(answer).replace(HTML_TAG, (_whole: string, tag: string) =>
    HTML_BLOCK_TAGS.has(tag.toLowerCase()) ? "\n" : "",
  );
}

/** B 臂唯一硬约束：不加载外链资源、不发外网请求（SVG xmlns 命名空间不算资源）。 */
function hasExternalResourceOf(answer: string): boolean {
  const withoutXmlns = answer.replace(SVG_XMLNS_URL, "");

  return (
    EXTERNAL_HTTP_URL.test(withoutXmlns) ||
    PROTOCOL_RELATIVE_RESOURCE.test(withoutXmlns) ||
    EXTERNAL_CSS_URL.test(withoutXmlns) ||
    /@import\b/iu.test(withoutXmlns) ||
    NETWORK_REQUEST_API.test(withoutXmlns)
  );
}

function textOfNodes(nodes: readonly SafeNode[]): string {
  return nodes
    .map((node) => (node.kind === "text" ? node.text : textOfNodes(node.children)))
    .join("");
}

/**
 * 句子统计用的纯文本：两臂对称，只剥排版标记、保留容器 / 标签里的可见正文。
 *
 * - current：只去掉 `:::` 容器标记行、把 `|` 分隔符换成空格，容器正文行照旧保留；
 * - html：先剥 `<style>` / `<script>` 与注释，再去标签保留可见正文（块级换行）。
 *
 * HTML 臂的引用 id 也从这份可见正文抽取，不让脚本 / 样式里的方括号污染统计。
 */
export function sentenceTextOf(answer: string, format: EvalFormat): string {
  if (format === "html") {
    return visibleHtmlTextOf(answer);
  }

  return answer
    .split("\n")
    .flatMap((line) => {
      const trimmed = line.trim();
      if (CONTAINER_OPEN_LINE.test(trimmed) || CONTAINER_CLOSE_LINE.test(trimmed)) {
        return [];
      }

      return [line.replaceAll("|", " ")];
    })
    .join("\n");
}

function collectHtmlMetrics(
  nodes: readonly SafeNode[],
  acc: { visual: number; paragraphs: number[] },
): void {
  for (const node of nodes) {
    if (node.kind !== "element") {
      continue;
    }

    if (HTML_VISUAL_TAGS.has(node.tag)) {
      acc.visual += 1;
    }

    if (node.tag === "p") {
      acc.paragraphs.push(charCount(textOfNodes(node.children)));
    }

    collectHtmlMetrics(node.children, acc);
  }
}

function firstProseNodeOf(nodes: readonly SafeNode[]): SafeNode | null {
  for (const node of nodes) {
    if (node.kind === "text") {
      if (node.text.trim() !== "") {
        return node;
      }

      continue;
    }

    // Stryker disable next-line ConditionalExpression, StringLiteral, BlockStatement: 末尾 return node 对 p 元素返回同一节点，p 特判与否等价
    if (node.tag === "p") {
      return node;
    }

    // HTML 版常包一层 `section.card`：结论段落就在它里面
    if (node.tag === "section") {
      return firstProseNodeOf(node.children);
    }

    return node;
  }

  return null;
}

function htmlMetricsOf(answer: string): AnswerMetrics {
  const report = sanitizeReportOf(answer);
  const acc = { visual: 0, paragraphs: [] as number[] };
  collectHtmlMetrics(report.nodes, acc);
  const first = firstProseNodeOf(report.nodes);
  const firstLength =
    first?.kind === "element" && first.tag === "p"
      ? charCount(textOfNodes(first.children))
      : Number.POSITIVE_INFINITY;
  const interactiveCount = interactiveCountOf(answer);
  const textChars = charCount(textOfNodes(report.nodes));

  return {
    visualBlocks: acc.visual,
    conclusionFirst: firstLength <= CONCLUSION_MAX_CHARS,
    avgParagraphChars:
      acc.paragraphs.length === 0
        ? 0
        : acc.paragraphs.reduce((sum, value) => sum + value, 0) / acc.paragraphs.length,
    totalChars: textChars,
    // 采样期只要求非空、有元素、无外链资源 / 外网请求；脚本 / 样式 / 未知标签都放行。
    formatValid:
      answer.trim() !== "" &&
      HTML_OPEN_TAG.test(answer.replace(HTML_COMMENT, "")) &&
      !hasExternalResourceOf(answer),
    paragraphCount: acc.paragraphs.length,
    interactiveCount,
    animationCount: animationCountOf(answer),
    textShare: textShareOf(textChars, acc.visual, interactiveCount),
  };
}

/** 一条回答的客观代理与格式硬计数：按臂走各自的解析器。 */
export function answerMetricsOf(answer: string, format: EvalFormat): AnswerMetrics {
  return format === "html" ? htmlMetricsOf(answer) : currentMetricsOf(answer);
}
