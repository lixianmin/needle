/**
 * `--format` 对照的人工并排查看页（spec 12-16T11-45 验收 1 / 任务 2.3）：
 * `reports/format-ab/<东八区时刻>/viewer.html` 一个文件用浏览器直接打开即可。
 *
 * - 逐题并排展示 A / B 两臂回答：A 用现有 `web/src/chat/format.tsx` 的 `Markdown` 渲染，
 *   B 用 `<iframe sandbox="allow-scripts" srcdoc="...">` 在独立沙箱里渲染（不给
 *   allow-same-origin，不把 B 答案直接写入父页面），离线可滚动、可交互；
 * - 回答先走 `extractCitations`（与落库同一套引用标记正则），引用正文显示在答案下方；
 * - 默认显示「版本一 / 版本二」，点「揭开臂名」才显示 `current` / `html`；
 * - 每题标注耗时 / token / 首包 / 渲染 / 硬闸 / 格式合法率 / 声明核验结果。
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { extractCitations } from "../../core/chat/citation.ts";
import { Markdown } from "../../web/src/chat/format.tsx";
import type { FormatRuns, FormatTurn } from "./format-ab.ts";
import type { EvalFormat } from "./format-metrics.ts";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const ARM_ALIAS: Readonly<Record<EvalFormat, string>> = {
  current: "版本一",
  html: "版本二",
};

const ARM_REAL: Readonly<Record<EvalFormat, string>> = {
  current: "当前排版（current）",
  html: "HTML 版（html）",
};

function armLabelOf(arm: EvalFormat): string {
  return `<span class="arm-alias">${ARM_ALIAS[arm]}</span><span class="arm-real">${ARM_REAL[arm]}</span>`;
}

/**
 * A 臂 current 逐行剥引用标记：容器行（`:::`）原样留着，别让 `extractCitations` 的 `tidy` 把
 * 空行 + `:::` 的冒号当标点前的空白吃掉（那会把容器和上段粘成一行）。
 */
function citationFreeOf(
  answer: string,
  evidenceUnitIds: readonly string[],
): { readonly text: string; readonly unitIds: readonly string[] } {
  const known = new Set(evidenceUnitIds);
  const unitIds: string[] = [];
  const lines = answer.split("\n").map((line) => {
    if (line.trim().startsWith(":::")) {
      return line;
    }

    const extracted = extractCitations(line, known);
    for (const id of extracted.unitIds) {
      if (!unitIds.includes(id)) {
        unitIds.push(id);
      }
    }

    return extracted.text;
  });

  return { text: lines.join("\n"), unitIds };
}

const HIDDEN_HTML_BLOCK =
  /(?:<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<(?:script|style)\b[^>]*>[\s\S]*$)/giu;
const CITATION_MARKER = /\[[^[\]]{1,200}\]/gu;

/** 在可见文本片段里只删已知引用标记，不做 `extractCitations` 的 trim / tidy 空白规整。 */
function stripKnownCitationsOf(
  text: string,
  known: ReadonlySet<string>,
  unitIds: string[],
): string {
  return text.replace(CITATION_MARKER, (marker) => {
    const extracted = extractCitations(marker, known);
    if (extracted.unitIds.length === 0) {
      return marker;
    }

    for (const id of extracted.unitIds) {
      if (!unitIds.includes(id)) {
        unitIds.push(id);
      }
    }

    return "";
  });
}

/**
 * B 臂 html 保留原始空白 / 缩进 / CSS：跳过 `<style>` / `<script>` 整块，只在其余可见文本删引用标记。
 */
function citationFreeHtmlOf(
  answer: string,
  evidenceUnitIds: readonly string[],
): { readonly text: string; readonly unitIds: readonly string[] } {
  const known = new Set(evidenceUnitIds);
  const unitIds: string[] = [];
  let text = "";
  let lastIndex = 0;
  for (const match of answer.matchAll(HIDDEN_HTML_BLOCK)) {
    const at = match.index ?? 0;
    text += stripKnownCitationsOf(answer.slice(lastIndex, at), known, unitIds);
    text += match[0];
    lastIndex = at + match[0].length;
  }

  text += stripKnownCitationsOf(answer.slice(lastIndex), known, unitIds);

  return { text, unitIds };
}

function renderAnswerOf(turn: FormatTurn): string {
  const extracted =
    turn.arm === "html"
      ? citationFreeHtmlOf(turn.answer, turn.evidenceUnitIds)
      : citationFreeOf(turn.answer, turn.evidenceUnitIds);
  const body =
    turn.arm === "html"
      ? `<iframe class="answer-frame" sandbox="allow-scripts" srcdoc="${escapeHtml(extracted.text)}" title="答案预览"></iframe>`
      : renderToStaticMarkup(createElement(Markdown, { text: extracted.text }));
  const cites = extracted.unitIds
    .map((id) => `<span class="cite-chip">${escapeHtml(id)}</span>`)
    .join("");

  return `${body}${cites === "" ? "" : `<div class="cites">引用：${cites}</div>`}`;
}

function metaOf(turn: FormatTurn): string {
  const cells = [
    `totalMs ${String(turn.totalMs)}`,
    `首包 ${turn.firstByteMs === null ? "n/a" : `${String(turn.firstByteMs)} ms`}`,
    `renderMs ${turn.renderMs === null ? "n/a" : `${String(turn.renderMs)} ms`}`,
    `prompt ${String(turn.promptTokens)} / completion ${String(turn.completionTokens)} / reasoning ${String(turn.reasoningTokens)}`,
    `硬闸 ${turn.hardCheckFailed ? `失败（幻觉：${turn.hallucinated.join(", ")}）` : "通过"}`,
    `格式 ${turn.formatValid ? "合法" : "非法"}`,
    `visualBlocks ${String(turn.visualBlocks)}`,
    `textShare ${(turn.textShare * 100).toFixed(1)}%`,
    `interactiveCount ${String(turn.interactiveCount)}`,
    `animationCount ${String(turn.animationCount)}`,
    `claimAccuracy ${turn.claimAccuracy === null ? "n/a" : `${(turn.claimAccuracy * 100).toFixed(1)}%`}`,
    `diagramAccuracy ${turn.diagramAccuracy === null ? "n/a" : `${(turn.diagramAccuracy * 100).toFixed(1)}%`}`,
    `supportedClaims ${String(turn.supportedClaims)}`,
    `knowledgePerSec ${turn.knowledgePerSec === null ? "n/a" : turn.knowledgePerSec.toFixed(3)}`,
    `knowledgePerKTok ${turn.knowledgePerKTok === null ? "n/a" : turn.knowledgePerKTok.toFixed(3)}`,
    `expectsHitRate ${turn.expectsHitRate === null ? "n/a" : `${(turn.expectsHitRate * 100).toFixed(1)}%`}`,
    `immediateRecall ${turn.immediateRecall === null ? "n/a" : `${(turn.immediateRecall * 100).toFixed(1)}%`}`,
  ];
  if (turn.error !== undefined) {
    cells.push(`错误：${turn.error}`);
  }

  if (turn.claimError !== undefined) {
    cells.push(`声明核验失败：${turn.claimError}`);
  }

  return `<div class="meta">${cells.map((cell) => `<span>${escapeHtml(cell)}</span>`).join("")}</div>`;
}

function sideHtmlOf(turn: FormatTurn): string {
  return [
    `<article class="answer-side" data-arm="${turn.arm}">`,
    `<header><span class="arm-name">${armLabelOf(turn.arm)}</span><span class="round-tag">第 ${String(turn.round)} 轮</span></header>`,
    metaOf(turn),
    `<div class="answer-body">${renderAnswerOf(turn)}</div>`,
    "</article>",
  ].join("");
}

function groupKeyOf(turn: FormatTurn): string {
  return `${turn.questionId}:${String(turn.round)}`;
}

function pairsInOrder(runs: FormatRuns): { current: FormatTurn; html: FormatTurn }[] {
  const htmlIndex = new Map<string, FormatTurn>();
  for (const turn of runs.html.runs) {
    htmlIndex.set(groupKeyOf(turn), turn);
  }

  return runs.current.runs.flatMap((current) => {
    const html = htmlIndex.get(groupKeyOf(current));

    return html === undefined ? [] : [{ current, html }];
  });
}

const VIEWER_CSS = `
:root { color-scheme: light; --line: #d8dee9; --muted: #5b6577; --bg: #f7f8fa; --card: #fff; --accent: #2b6cb0; }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px; font: 15px/1.7 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1b2230; background: var(--bg); }
h1 { margin: 0 0 8px; font-size: 22px; }
.topbar { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-bottom: 20px; }
.topbar p { margin: 0; color: var(--muted); }
button { border: 1px solid var(--line); background: var(--card); border-radius: 8px; padding: 6px 14px; cursor: pointer; font: inherit; }
.arm-real { display: none; }
body.revealed .arm-real { display: inline; }
body.revealed .arm-alias { display: none; }
.question-card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 18px; margin-bottom: 22px; }
.question-card h2 { margin: 0 0 4px; font-size: 17px; }
.question-meta { color: var(--muted); font-size: 13px; margin-bottom: 10px; }
.round-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; margin-top: 14px; }
.answer-side { border: 1px solid var(--line); border-radius: 10px; padding: 12px; min-width: 0; }
.answer-side header { display: flex; justify-content: space-between; gap: 8px; font-weight: 600; margin-bottom: 6px; }
.round-tag { color: var(--muted); font-weight: 400; font-size: 13px; }
.meta { display: flex; flex-wrap: wrap; gap: 4px 10px; margin-bottom: 10px; font-size: 12px; color: var(--muted); }
.answer-body { overflow-wrap: anywhere; }
.answer-frame { display: block; width: 100%; height: 460px; border: 1px solid var(--line); border-radius: 8px; background: #fff; }
.cites { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 6px; font-size: 12px; color: var(--muted); }
.cite-chip { background: #eef2ff; border-radius: 6px; padding: 1px 6px; color: var(--accent); }
.md-head { font-size: 15px; margin: 12px 0 6px; }
.md-p { margin: 0 0 10px; }
.md-list { margin: 0 0 10px; padding-left: 22px; }
.md-quote { border-left: 3px solid var(--line); margin: 0 0 10px; padding-left: 10px; color: var(--muted); }
.md-table-wrap { overflow-x: auto; margin: 0 0 10px; }
.md-table { border-collapse: collapse; width: 100%; }
.md-table th, .md-table td { border: 1px solid var(--line); padding: 6px 8px; text-align: left; }
.md-raw { white-space: pre-wrap; background: #f1f3f7; padding: 8px; border-radius: 6px; }
.md-tiers { display: grid; gap: 8px; margin: 0 0 10px; }
.md-tier { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; }
.md-tier-head { display: flex; gap: 8px; align-items: center; }
.md-tier-badge { font-size: 12px; color: var(--muted); }
.md-tier-note { color: #364152; }
.md-steps { margin: 0 0 10px; padding-left: 22px; }
.md-step-title { display: block; }
.md-step-note { margin: 0; }
.md-diagram { border: 1px solid var(--line); border-radius: 8px; padding: 10px; margin: 0 0 10px; }
@media (max-width: 900px) { .round-grid { grid-template-columns: 1fr; } }
`;

/** 生成人工并排查看页的完整 HTML（自包含，无外部资源）。 */
export function viewerHtmlOf(runs: FormatRuns): string {
  const pairs = pairsInOrder(runs);
  const groups = new Map<string, FormatTurn[]>();
  for (const pair of pairs) {
    const list = groups.get(pair.current.questionId) ?? [];
    list.push(pair.current, pair.html);
    groups.set(pair.current.questionId, list);
  }

  const cards: string[] = [];
  for (const [questionId, turns] of groups) {
    const question = turns[0]?.question ?? "";
    const rows: string[] = [];
    for (let index = 0; index < turns.length; index += 2) {
      const current = turns[index];
      const html = turns[index + 1];
      if (current === undefined || html === undefined) {
        continue;
      }

      rows.push(`<div class="round-grid">${sideHtmlOf(current)}${sideHtmlOf(html)}</div>`);
    }

    cards.push(
      [
        '<section class="question-card">',
        `<h2>${escapeHtml(questionId)} · ${escapeHtml(question)}</h2>`,
        `<div class="question-meta">每题 ${String(runs.current.repeats)} 轮，共 ${String(rows.length)} 对回答</div>`,
        ...rows,
        "</section>",
      ].join(""),
    );
  }

  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>排版约定 A/B 并排查看</title>",
    `<style>${VIEWER_CSS}</style>`,
    "</head>",
    "<body>",
    '<div class="topbar">',
    "<h1>排版约定 A/B 并排查看</h1>",
    `<p>种子 ${String(runs.current.seed)} · 创建于 ${escapeHtml(runs.current.createdAt)} · 共 ${String(pairs.length)} 对回答</p>`,
    '<button type="button" id="reveal">揭开臂名</button>',
    "</div>",
    ...cards,
    "<script>",
    "document.getElementById('reveal').addEventListener('click', function () {",
    "  var on = document.body.classList.toggle('revealed');",
    "  this.textContent = on ? '遮住臂名' : '揭开臂名';",
    "});",
    "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}
