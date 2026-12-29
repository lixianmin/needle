/**
 * `--format` 对照的浏览器渲染（spec 12-18T11-50 任务 1.1 / 1.2）：
 * - 两臂答案都在真 headless Chrome 里渲染：`current` 走现有 `Markdown` 组件，
 *   `html` 走与 viewer 同口径的 `<iframe sandbox="allow-scripts" srcdoc>`，等有限动画稳定；
 * - 取渲染后的可见文本、结构摘要（标题 / 列表 / 表格 / 图 / 交互控件 / 可见字数）与 PNG 截图；
 * - `renderMs` 用真实浏览器从发起渲染（含导航、CDP 往返与 html 臂 iframe target attach）到首屏两帧 rAF 量，替掉旧的 SSR 近似。
 *
 * 盲评只吃这里产出的可见文本 / 结构摘要 / 截图，不吃 HTML 源码。
 *
 * Stryker 排除（`stryker.conf.json`，与 `scripts/shots.ts` 同口径）：浏览器驱动必须起真 headless Chrome，单测环境不启浏览器，不纳入 mutate 范围；
 * 纯函数（文档装配 / 结构摘要 / 可见字数 / iframe target 匹配）仍有单测覆盖。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Markdown } from "../../web/src/chat/format.tsx";
import { type Cdp, connectCdp, openPage } from "../cdp.ts";
import { launchChrome } from "../chrome.ts";
import type { EvalFormat } from "./format-metrics.ts";

/** 一条回答渲染后的结构摘要。 */
export interface RenderStructure {
  readonly headings: number;
  readonly lists: number;
  readonly tables: number;
  readonly figures: number;
  readonly interactiveControls: number;
  readonly visibleChars: number;
}

/** 一次浏览器渲染的产出。 */
export interface RenderArtifact {
  readonly visibleText: string;
  readonly structure: RenderStructure;
  /** PNG 的 base64（不含 data: 前缀）；截图失败时为 null。 */
  readonly screenshotPngBase64: string | null;
  /** 从设置文档到首屏可绘制（两帧 rAF）的毫秒耗时；渲染失败记 null。 */
  readonly renderMs: number | null;
}

export interface RenderInput {
  readonly answer: string;
  readonly format: EvalFormat;
}

/** 整轮采集复用同一个浏览器实例与页面。 */
export interface AnswerRenderer {
  render: (input: RenderInput) => Promise<RenderArtifact>;
  close: () => void;
}

/** 空结构摘要：渲染失败降级时用。 */
export const EMPTY_STRUCTURE: RenderStructure = {
  headings: 0,
  lists: 0,
  tables: 0,
  figures: 0,
  interactiveControls: 0,
  visibleChars: 0,
};

/** 盲评 prompt 里的结构摘要行（与可见文本一起给评委，不含任何源码）。 */
export function structureSummaryTextOf(structure: RenderStructure): string {
  return `标题 ${String(structure.headings)} · 列表 ${String(structure.lists)} · 表格 ${String(structure.tables)} · 图 ${String(structure.figures)} · 交互控件 ${String(structure.interactiveControls)} · 可见字数 ${String(structure.visibleChars)}`;
}

/** 可见字数：空白压成一个空格并 trim 后按码点计。 */
export function visibleCharsOf(text: string): number {
  return [...text.replace(/\s+/gu, " ").trim()].length;
}

function escapeHtmlAttribute(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const RENDER_CSS = `
* { box-sizing: border-box; }
body { margin: 0; padding: 20px; font: 15px/1.7 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1b2230; background: #fff; }
.md-head { font-size: 16px; margin: 12px 0 6px; }
.md-p { margin: 0 0 10px; }
.md-list { margin: 0 0 10px; padding-left: 22px; }
.md-quote { border-left: 3px solid #d8dee9; margin: 0 0 10px; padding-left: 10px; color: #5b6577; }
.md-table-wrap { overflow-x: auto; margin: 0 0 10px; }
.md-table { border-collapse: collapse; width: 100%; }
.md-table th, .md-table td { border: 1px solid #d8dee9; padding: 6px 8px; text-align: left; }
.md-raw { white-space: pre-wrap; background: #f1f3f7; padding: 8px; border-radius: 6px; }
.md-tiers { display: grid; gap: 8px; margin: 0 0 10px; }
.md-tier { border: 1px solid #d8dee9; border-radius: 8px; padding: 8px 10px; }
.md-tier-head { display: flex; gap: 8px; align-items: center; }
.md-tier-badge { font-size: 12px; color: #5b6577; }
.md-tier-note { color: #364152; }
.md-steps { margin: 0 0 10px; padding-left: 22px; }
.md-step-title { display: block; }
.md-step-note { margin: 0; }
.md-diagram { border: 1px solid #d8dee9; border-radius: 8px; padding: 10px; margin: 0 0 10px; }
`;

/** 渲染页 HTML：`current` 预渲染 Markdown，`html` 用与 viewer 相同的 sandbox iframe。 */
export function renderDocumentHtmlOf(input: RenderInput): string {
  const body =
    input.format === "html"
      ? `<iframe id="answer-frame" sandbox="allow-scripts" srcdoc="${escapeHtmlAttribute(input.answer)}"></iframe>`
      : renderToStaticMarkup(createElement(Markdown, { text: input.answer }));
  const frameCss =
    input.format === "html"
      ? "#answer-frame { display: block; width: 100%; height: 1600px; border: 0; background: #fff; }"
      : "";

  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    `<style>${RENDER_CSS}${frameCss}</style>`,
    "</head>",
    "<body>",
    body,
    "</body>",
    "</html>",
  ].join("\n");
}

interface FrameTreeNode {
  readonly frame?: { readonly id?: string };
}

export interface RenderTargetInfo {
  readonly targetId?: string;
  readonly type?: string;
  readonly parentId?: string;
  readonly url?: string;
}

async function evaluateIn<T>(
  cdp: Cdp,
  session: string,
  expression: string,
  contextId?: number,
): Promise<T | null> {
  const message = await cdp.send(
    "Runtime.evaluate",
    {
      expression,
      returnByValue: true,
      awaitPromise: true,
      ...(contextId === undefined ? {} : { contextId }),
    },
    session,
  );
  const result = message.result?.result as { readonly value?: unknown } | undefined;
  return (result?.value ?? null) as T | null;
}

async function mainFrameIdOf(cdp: Cdp, session: string): Promise<string> {
  const reply = await cdp.send("Page.getFrameTree", {}, session);
  const tree = reply.result?.["frameTree"] as FrameTreeNode | undefined;
  return tree?.frame?.id ?? "";
}

/** 从 Target.getTargets 里挑本案 sandbox iframe：优先按父 frame id 匹配，父 id 缺省时才限定 about:srcdoc。 */
export function renderIframeTargetIdOf(
  targets: readonly RenderTargetInfo[],
  parentFrameId: string,
): string | null {
  const target = targets.find(
    (info) =>
      info.type === "iframe" &&
      (info.parentId === undefined ? info.url === "about:srcdoc" : info.parentId === parentFrameId),
  );

  return target?.targetId ?? null;
}

async function waitForIframeTargetId(
  cdp: Cdp,
  parentFrameId: string,
  timeoutMs: number,
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const reply = await cdp.send("Target.getTargets", {});
    const targets = (reply.result?.["targetInfos"] ?? []) as readonly RenderTargetInfo[];
    const targetId = renderIframeTargetIdOf(targets, parentFrameId);
    if (targetId !== null) {
      return targetId;
    }

    await Bun.sleep(25);
  }

  return null;
}

async function contextOfFrame(cdp: Cdp, session: string, frameId: string): Promise<number> {
  const reply = await cdp.send(
    "Page.createIsolatedWorld",
    { frameId, worldName: "eval-render", grantUniveralAccess: false },
    session,
  );
  return Number(reply.result?.["executionContextId"] ?? 0);
}

const READY_EXPRESSION = `(async () => {
  const deadline = Date.now() + 3000;
  while (document.readyState !== "complete" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
})()`;

const FIRST_PAINT_EXPRESSION = `new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
})`;

const SETTLE_ANIMATIONS_EXPRESSION = `(async () => {
  const cap = new Promise((resolve) => setTimeout(resolve, 1200));
  const wait = (async () => {
    try {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
      const animations = document.getAnimations ? document.getAnimations() : [];
      const finite = animations.filter((animation) => {
        try {
          const timing = animation.effect && animation.effect.getComputedTiming
            ? animation.effect.getComputedTiming()
            : null;
          return !(timing && timing.iterations === Infinity);
        } catch {
          return true;
        }
      });
      await Promise.all(finite.map((animation) => animation.finished.catch(() => null)));
    } catch {}
    return true;
  })();
  await Promise.race([wait, cap]);
  return true;
})()`;

interface RawExtract {
  readonly text: string;
  readonly headings: number;
  readonly lists: number;
  readonly tables: number;
  readonly figures: number;
  readonly interactiveControls: number;
}

const EXTRACT_EXPRESSION = `(() => {
  const root = document.body ? document.body : document.documentElement;
  const text = root ? (root.innerText || "") : "";
  const count = (selector) => document.querySelectorAll(selector).length;
  const standaloneMedia = Array.from(document.querySelectorAll("svg, img")).filter(
    (element) => !element.closest("figure")
  ).length;
  const controls = new Set();
  document.querySelectorAll('button, input, select, textarea, summary, [role="button"], [onclick], [tabindex]').forEach(
    (element) => controls.add(element)
  );
  return {
    text,
    headings: count("h1, h2, h3, h4, h5, h6"),
    lists: count("ul, ol"),
    tables: count("table"),
    figures: count("figure") + standaloneMedia,
    interactiveControls: controls.size,
  };
})()`;

function artifactOf(
  raw: RawExtract,
  screenshotPngBase64: string | null,
  renderMs: number | null,
): RenderArtifact {
  const visibleText = raw.text.trim();
  return {
    visibleText,
    structure: {
      headings: raw.headings,
      lists: raw.lists,
      tables: raw.tables,
      figures: raw.figures,
      interactiveControls: raw.interactiveControls,
      visibleChars: visibleCharsOf(visibleText),
    },
    screenshotPngBase64,
    renderMs,
  };
}

/**
 * 起一个 headless Chrome 并把渲染页跑在同一个 tab 上；返回可复用渲染器与关闭函数。
 * `chromePath` 缺省走 `scripts/chrome.ts` 的内置路径（生产从 `server.chrome_path` 传入）。
 */
export async function createBrowserRenderer(
  options: {
    readonly chromePath?: string;
  } = {},
): Promise<AnswerRenderer> {
  const dir = mkdtempSync(join(tmpdir(), "teacher-eval-render-"));
  const chrome = await launchChrome({
    userDataDir: join(dir, "profile"),
    ...(options.chromePath === undefined ? {} : { chromePath: options.chromePath }),
  });
  let cdp: Cdp | null = null;
  try {
    cdp = await connectCdp(chrome.port);
    const session = await openPage(cdp, { width: 1100, height: 1800 });
    const mainFrameId = await mainFrameIdOf(cdp, session);
    let closed = false;
    const close = (): void => {
      if (closed) {
        return;
      }

      closed = true;
      cdp?.close();
      chrome.close();
      rmSync(dir, { recursive: true, force: true });
    };

    const render = async (input: RenderInput): Promise<RenderArtifact> => {
      if (cdp === null) {
        throw new Error("渲染器已关闭");
      }

      const started = performance.now();
      const html = renderDocumentHtmlOf(input);
      const url = `data:text/html;charset=utf-8;base64,${Buffer.from(html, "utf8").toString("base64")}`;
      const loaded = cdp.waitFor("Page.loadEventFired");
      await cdp.send("Page.navigate", { url }, session);
      await Promise.race([loaded, Bun.sleep(3000)]);
      let targetSession = session;
      let contextId: number | undefined;
      let iframeSession: string | undefined;
      if (input.format === "html") {
        const targetId = await waitForIframeTargetId(cdp, mainFrameId, 3000);
        if (targetId === null) {
          throw new Error("html 渲染页未生成 sandbox iframe");
        }

        const attached = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
        targetSession = String(attached.result?.["sessionId"] ?? "");
        iframeSession = targetSession;
      } else {
        contextId = await contextOfFrame(cdp, session, mainFrameId);
      }

      try {
        await evaluateIn(cdp, targetSession, READY_EXPRESSION, contextId);
        await evaluateIn(cdp, targetSession, FIRST_PAINT_EXPRESSION, contextId);
        const renderMs = Math.round((performance.now() - started) * 100) / 100;
        await evaluateIn(cdp, targetSession, SETTLE_ANIMATIONS_EXPRESSION, contextId);
        const extracted = await evaluateIn<RawExtract>(
          cdp,
          targetSession,
          EXTRACT_EXPRESSION,
          contextId,
        );
        if (extracted === null) {
          throw new Error("渲染页提取可见内容失败");
        }

        let screenshotPngBase64: string | null = null;
        try {
          const shot = await cdp.send(
            "Page.captureScreenshot",
            { format: "png", captureBeyondViewport: true },
            session,
          );
          const data = shot.result?.["data"];
          screenshotPngBase64 = typeof data === "string" && data !== "" ? data : null;
        } catch {
          screenshotPngBase64 = null;
        }

        return artifactOf(extracted, screenshotPngBase64, renderMs);
      } finally {
        if (iframeSession !== undefined) {
          await Promise.resolve(
            cdp.send("Target.detachFromTarget", { sessionId: iframeSession }),
          ).catch(() => null);
        }
      }
    };

    return { render, close };
  } catch (cause) {
    cdp?.close();
    chrome.close();
    rmSync(dir, { recursive: true, force: true });
    throw cause;
  }
}
