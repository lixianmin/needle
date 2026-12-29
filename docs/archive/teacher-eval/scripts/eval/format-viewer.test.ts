/**
 * 人工并排查看页单测（spec 12-16T20-11）：A 用 `format.tsx`、B 用 iframe sandbox srcdoc 独立渲染，
 * 带揭开臂名开关、引用剥出、耗时 / token / 硬闸标注，单文件自包含。
 */
import { describe, expect, test } from "bun:test";

import type { FormatPair, FormatRuns, FormatTurn } from "./format-ab.ts";
import type { EvalFormat } from "./format-metrics.ts";
import { viewerHtmlOf } from "./format-viewer.ts";

const CURRENT_ANSWER = "结论 [u-1]。\n\n:::steps\n1 | 检索 | 先找原文\n:::";
const HTML_ANSWER = '<section class="card"><p>结论 [u-1]。</p><p onclick="x()">正文</p><section>';
const RICH_HTML_ANSWER = [
  "<style>",
  "  .card .title { transition: opacity .3s; }",
  "</style>",
  '<div class="card">',
  '  <h2 class="title">标题 [u-1]</h2>',
  "  <pre>  第一行",
  "    第二行</pre>",
  "</div>",
  '<script>const ref = "[u-2]";</script>',
].join("\n");

function turnOf(arm: EvalFormat, round: number): FormatTurn {
  return {
    questionId: "Q01",
    question: "问题一？",
    arm,
    round,
    answer: arm === "html" ? HTML_ANSWER : CURRENT_ANSWER,
    citedUnitIds: ["u-1"],
    evidenceUnitIds: ["u-1"],
    sentences: 2,
    uncitedSentences: 0,
    hallucinated: [],
    hardCheckFailed: false,
    formatValid: arm === "current",
    visualBlocks: arm === "html" ? 3 : 1,
    conclusionFirst: true,
    avgParagraphChars: 30,
    totalChars: 80,
    paragraphCount: 1,
    interactiveCount: arm === "html" ? 2 : 0,
    animationCount: arm === "html" ? 1 : 0,
    textShare: arm === "html" ? 0.4 : 0.8,
    claims: [],
    diagram: null,
    claimAccuracy: null,
    diagramAccuracy: null,
    supportedClaims: 0,
    knowledgePerSec: null,
    knowledgePerKTok: null,
    firstScreenMs: 62,
    expectsHitRate: null,
    keyPoints: [],
    immediateRecall: null,
    promptTokens: arm === "html" ? 20 : 10,
    completionTokens: 8,
    reasoningTokens: 1,
    totalMs: arm === "html" ? 150 : 200,
    firstByteMs: 60,
    renderMs: 2,
  };
}

function runsOf(): FormatRuns {
  const pairs: FormatPair[] = [1, 2].map((round) => ({
    questionId: "Q01",
    round,
    jiaArm: "current",
    yiArm: "html",
    judgeFailed: false,
    verdict: {
      jia: { factual: 4, coverage: 4, supported: 4, readability: 4, richness: 4, note: "" },
      yi: { factual: 4, coverage: 4, supported: 4, readability: 5, richness: 5, note: "" },
      winner: "yi",
      why: "",
    },
    promptTokens: 1,
    completionTokens: 1,
  }));
  const runs = (arm: EvalFormat): FormatTurn[] => [1, 2].map((round) => turnOf(arm, round));

  return {
    current: {
      createdAt: "2026-12-16T11:45:00.000+08:00",
      seed: 7,
      repeats: 2,
      plan: "SAG-1",
      format: "current",
      runs: runs("current"),
      pairs,
    },
    html: {
      createdAt: "2026-12-16T11:45:00.000+08:00",
      seed: 7,
      repeats: 2,
      plan: "SAG-1",
      format: "html",
      runs: runs("html"),
      pairs,
    },
  };
}

describe("viewerHtmlOf", () => {
  const html = viewerHtmlOf(runsOf());

  test("单文件页面：标题、开关脚本、问题与两轮并排", () => {
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("揭开臂名");
    expect(html).toContain("问题一？");
    expect(html).toContain("第 2 轮");
    expect(html.match(/class="question-card"/gu)).toHaveLength(1);
  });

  test("A 用 format.tsx 渲染（md-steps）；B 用 sandbox iframe srcdoc 独立渲染且不直接写进父页面", () => {
    expect(html).toContain('class="md-steps"');
    expect(html).toContain('<iframe class="answer-frame" sandbox="allow-scripts" srcdoc="');
    expect(html).not.toContain("allow-same-origin");
    expect(html).not.toContain('class="html-answer"');
    expect(html).not.toContain('<p onclick="x()">');
    expect(html).toContain("&lt;p onclick=&quot;x()&quot;&gt;");
    expect(html).not.toContain("[u-1]");
    expect(html).toContain('class="cite-chip">u-1<');
  });

  test("iframe 可滚动高度与样本 HTML 内容被转义进 srcdoc", () => {
    expect(html).toContain(".answer-frame { display: block; width: 100%; height: 460px;");
    expect(html).toContain("&lt;section class=&quot;card&quot;&gt;");
    expect(html).not.toContain(".html-answer");
  });

  test("B 臂保留原始 HTML 空白 / 缩进 / style，只删可见文本引用并跳过 style/script", () => {
    const base = runsOf();
    const richRuns: FormatRuns = {
      ...base,
      html: {
        ...base.html,
        runs: base.html.runs.map((turn, index) =>
          index === 0
            ? { ...turn, answer: RICH_HTML_ANSWER, evidenceUnitIds: ["u-1", "u-2"] }
            : turn,
        ),
      },
    };
    const out = viewerHtmlOf(richRuns);

    expect(out).toContain("  .card .title { transition: opacity .3s; }");
    expect(out).toContain("&lt;pre&gt;  第一行\n    第二行&lt;/pre&gt;");
    expect(out).toContain("  &lt;h2 class=&quot;title&quot;&gt;标题 &lt;/h2&gt;");
    expect(out).toContain("const ref = &quot;[u-2]&quot;;");
    expect(out).toContain('class="cite-chip">u-1<');
    expect(out).not.toContain('class="cite-chip">u-2<');
  });

  test("臂名默认隐藏、可揭开；标注耗时 / token / 硬闸 / 格式合法", () => {
    expect(html).toContain('class="arm-alias">版本一<');
    expect(html).toContain('class="arm-alias">版本二<');
    expect(html).toContain('class="arm-real">当前排版（current）<');
    expect(html).toContain('class="arm-real">HTML 版（html）<');
    expect(html).toContain("body.revealed .arm-real");
    expect(html).toContain("classList.toggle('revealed')");
    expect(html).toContain("totalMs 150");
    expect(html).toContain("totalMs 200");
    expect(html).toContain("prompt 20 / completion 8 / reasoning 1");
    expect(html).toContain("硬闸 通过");
    expect(html).toContain("格式 非法");
    expect(html).toContain("textShare 40.0%");
    expect(html).toContain("interactiveCount 2");
    expect(html).toContain("animationCount 1");
    expect(html).toContain("textShare 80.0%");
    expect(html).toContain("interactiveCount 0");
    expect(html).toContain("animationCount 0");
  });
});
