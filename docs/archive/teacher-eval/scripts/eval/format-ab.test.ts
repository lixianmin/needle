/**
 * `--format current,html` 轴单测（spec 12-16T11-45 任务 1.2–1.4）：参数解析、系统提示替换、
 * 采集、五轴汇总、R1/R2/R3 判定、报告文本与机器可读结论。
 */
import { describe, expect, test } from "bun:test";

import { systemPromptFor } from "../../app/chat/tools/system-prompt.ts";
import {
  collectFormatsOf,
  conclusionsOf,
  type FormatCollectDeps,
  formatOrderOf,
  type FormatPair,
  type FormatRuns,
  formatStatsOf,
  formatSystemPromptOf,
  type FormatTurn,
  type FormatTurnSample,
  parseFormatArms,
  reportOfFormatAb,
} from "./format-ab.ts";
import type { ClaimCheck, ClaimOutcome, FormatPairJudgement } from "./format-blind.ts";
import type { EvalFormat } from "./format-metrics.ts";
import type { RenderArtifact } from "./format-render.ts";
import type { RecallOutcome } from "./format-retention.ts";
import type { EvalQuestion } from "./retrieval-plan-report.ts";

describe("parseFormatArms", () => {
  test("逗号分隔与重复写都认，去重保序", () => {
    expect(parseFormatArms(["--format", "current,html"])).toStrictEqual(["current", "html"]);
    expect(parseFormatArms(["--format=html", "--format=current"])).toStrictEqual([
      "html",
      "current",
    ]);
    expect(parseFormatArms(["--format", "current,html,current"])).toStrictEqual([
      "current",
      "html",
    ]);
  });

  test("不写返回空；非法臂 / 少于两臂 / 空值都抛", () => {
    expect(parseFormatArms([])).toStrictEqual([]);
    expect(() => parseFormatArms(["--format", "current"])).toThrow(/2/);
    expect(() => parseFormatArms(["--format", "current,markdown"])).toThrow(/只认/);
    expect(() => parseFormatArms(["--format"])).toThrow(/两臂/);
    expect(() => parseFormatArms(["--format", "current,"])).toThrow(/只认/);
  });

  test("去空白；-- 开头、错误文案与连接符都按约定", () => {
    expect(parseFormatArms(["--format", " current , html "])).toStrictEqual(["current", "html"]);
    expect(() => parseFormatArms(["--format"])).toThrow("--format 要给两臂：current / html");
    expect(() => parseFormatArms(["--format", "--repeat"])).toThrow(/两臂/);
    expect(() => parseFormatArms(["--format", " markdown "])).toThrow(
      '--format 只认 current / html，收到 "markdown"',
    );
    expect(() => parseFormatArms(["--format", "current"])).toThrow(
      "--format 要给 2 个臂（跨臂盲评只有甲 / 乙），收到 current",
    );
  });
});

describe("formatSystemPromptOf", () => {
  test("current 逐字等于生产系统提示", () => {
    expect(formatSystemPromptOf("current")).toBe(systemPromptFor("SAG-1"));
  });

  test("html 只换排版约定段：自包含 HTML/CSS/JS、禁外链外网、保留 [unitId]", () => {
    const html = formatSystemPromptOf("html");
    const current = formatSystemPromptOf("current");

    expect(html).not.toBe(current);
    for (const anchor of [
      "section",
      "figure",
      "figcaption",
      "svg",
      "table",
      "<style>",
      "<script>",
      "@keyframes",
      "transition",
      "点击事件",
      "外链",
      "http(s)://",
      "fetch",
      "[unitId]",
      "自包含",
    ]) {
      expect({ anchor, present: html.includes(anchor) }).toStrictEqual({ anchor, present: true });
    }

    // 两臂只差排版约定段：从 `排版约定` 那一行开始不同，前面逐字一致
    const htmlLines = html.split("\n");
    const currentLines = current.split("\n");
    const marker = currentLines.findIndex((line) => line.startsWith("排版约定"));
    expect(marker).toBeGreaterThan(0);
    expect(htmlLines.slice(0, marker)).toStrictEqual(currentLines.slice(0, marker));
    expect(htmlLines.length).not.toBe(currentLines.length);
  });
});

describe("formatOrderOf", () => {
  test("同一入参同一顺序，两臂互斥", () => {
    const first = formatOrderOf(7, "Q01", 1);
    expect(formatOrderOf(7, "Q01", 1)).toStrictEqual(first);
    expect([first.jia, first.yi].sort()).toStrictEqual(["current", "html"]);
  });

  test("奇偶两类哈希都确定到具体先后", () => {
    expect(formatOrderOf(7, "Q01", 1)).toStrictEqual({ jia: "html", yi: "current" });
    expect(formatOrderOf(7, "Q01", 2)).toStrictEqual({ jia: "current", yi: "html" });
  });

  test("两臂未给满时按 current / html 补位", () => {
    expect(formatOrderOf(2, "Q01", 1, [])).toStrictEqual({ jia: "current", yi: "html" });
    expect(formatOrderOf(2, "Q01", 1, ["current"])).toStrictEqual({
      jia: "current",
      yi: "html",
    });
    expect(formatOrderOf(2, "Q01", 1, ["html"])).toStrictEqual({
      jia: "html",
      yi: "html",
    });
  });
});

const QUESTIONS: readonly EvalQuestion[] = [
  { id: "Q01", bookId: "b-1", kind: "fact", text: "问题一？", expects: [] },
];

const SAMPLE_ANSWERS: Readonly<Record<EvalFormat, string>> = {
  current: "结论 [u-1]。\n\n:::steps\n1 | 检索 | 先找原文\n:::",
  html: '<style>.x::after{content:"[u-404] 样式假句。"}</style><script>const fake="[u-404] 脚本假句。";</script><section class="card"><p>结论 [u-1]。</p><ul class="steps"><li class="step">检索</li></ul></section>',
};

function renderedOf(renderMs: number | null = 2, png: string | null = null): RenderArtifact {
  return {
    visibleText: "结论 [u-1]。 检索 先找原文",
    structure: {
      headings: 0,
      lists: 1,
      tables: 0,
      figures: 0,
      interactiveControls: 0,
      visibleChars: 13,
    },
    screenshotPngBase64: png,
    renderMs,
  };
}

function recallNone(): Promise<RecallOutcome> {
  return Promise.resolve({
    keyPoints: [],
    hits: [],
    total: 0,
    immediateRecall: null,
    promptTokens: 0,
    completionTokens: 0,
  });
}

describe("collectFormatsOf", () => {
  test("逐题逐轮跑两臂，写材料、盲评与声明核验都落盘；顺序跟着解盲掷", async () => {
    const calls: string[] = [];
    const bundles: { readonly name: string; readonly text: string }[] = [];
    const renders: { readonly name: string; readonly data: string | Uint8Array }[] = [];
    const claimInputs: Parameters<FormatCollectDeps["verifyClaims"]>[0][] = [];
    const recallInputs: Parameters<FormatCollectDeps["immediateRecall"]>[0][] = [];
    const deps: FormatCollectDeps = {
      questions: QUESTIONS,
      arms: ["current", "html"],
      repeats: 2,
      seed: 7,
      createdAt: "2026-12-16T11:45:00.000+08:00",
      blindInput: "visible-text",
      async runTurn({ question, format, round }): Promise<FormatTurnSample> {
        calls.push(`${question.id}:${String(round)}:${format}`);
        return {
          answer: SAMPLE_ANSWERS[format],
          evidenceUnitIds: ["u-1"],
          promptTokens: format === "html" ? 20 : 10,
          completionTokens: 8,
          reasoningTokens: 1,
          totalMs: format === "html" ? 90 : 100,
          firstByteMs: 50,
          rendered: renderedOf(2, format === "html" ? "QUJD" : null),
        };
      },
      async judge(): Promise<FormatPairJudgement> {
        return {
          verdict: {
            jia: { factual: 4, coverage: 4, supported: 4, readability: 4, richness: 4, note: "" },
            yi: { factual: 3, coverage: 3, supported: 3, readability: 3, richness: 3, note: "" },
            winner: "jia",
            why: "甲",
          },
          promptTokens: 5,
          completionTokens: 3,
        };
      },
      async verifyClaims(input): Promise<ClaimOutcome> {
        claimInputs.push(input);
        const { format } = input;
        return {
          verification: {
            claims: [
              { text: "结论", unitId: "u-1", verdict: "supported" },
              ...(format === "html" ? [] : [{ text: "多余", verdict: "unsupported" as const }]),
            ],
            diagram: null,
          },
          promptTokens: 4,
          completionTokens: 2,
        };
      },
      async immediateRecall(input): Promise<RecallOutcome> {
        recallInputs.push(input);
        return {
          keyPoints: ["结论"],
          hits: ["结论"],
          total: 1,
          immediateRecall: 1,
          promptTokens: 2,
          completionTokens: 1,
        };
      },
      excerptsOf: (ids) => ids.map((unitId) => ({ unitId, text: `正文 ${unitId}` })),
      async writeBundle(name, text) {
        bundles.push({ name, text });
      },
      async writeRender(name, data) {
        renders.push({ name, data });
      },
    };

    const runs = await collectFormatsOf(deps);

    expect(calls).toHaveLength(4);
    expect(runs.current.runs).toHaveLength(2);
    expect(runs.html.runs).toHaveLength(2);
    expect(runs.current.pairs).toHaveLength(2);
    expect(runs.current.pairs).toStrictEqual(runs.html.pairs);
    expect(runs.current.pairs[0]?.verdict).not.toBeNull();
    expect(runs.current.pairs[0]?.judgeFailed).toBe(false);
    expect("judgeError" in (runs.current.pairs[0] as object)).toBe(false);
    expect(bundles.map((entry) => entry.name)).toStrictEqual([
      "bundle-Q01-1.json",
      "bundle-Q01-2.json",
    ]);
    expect(bundles.every((entry) => entry.text.endsWith("\n"))).toBe(true);
    const firstBundle = JSON.parse(bundles[0]?.text ?? "null") as {
      questionId: string;
      round: number;
      question: string;
      jia: {
        visibleText: string;
        structure: { visibleChars: number };
        citations: { unitId: string; text: string }[];
        screenshotFile?: string;
      };
      yi: {
        visibleText: string;
        citations: { unitId: string; text: string }[];
        screenshotFile?: string;
      };
    };

    expect(Object.keys(firstBundle).sort()).toStrictEqual([
      "jia",
      "question",
      "questionId",
      "round",
      "yi",
    ]);
    expect(firstBundle.questionId).toBe("Q01");
    expect(firstBundle.round).toBe(1);
    expect(firstBundle.question).toBe("问题一？");
    expect(firstBundle.jia.visibleText).toBe("结论 [u-1]。 检索 先找原文");
    expect(firstBundle.yi.visibleText).toBe("结论 [u-1]。 检索 先找原文");
    expect(Object.values(SAMPLE_ANSWERS)).not.toContain(firstBundle.jia.visibleText);
    expect(bundles[0]?.text).not.toContain("<section");
    expect(bundles[0]?.text).not.toContain("<style");
    expect(bundles[0]?.text).not.toContain("current");
    expect(bundles[0]?.text).not.toContain("html");
    expect(firstBundle.jia.citations).toStrictEqual([{ unitId: "u-1", text: "正文 u-1" }]);
    // 只有 html 那侧（有截图）写 png 与 screenshotFile；无截图的一侧不造空 png 文件
    expect(firstBundle.jia.screenshotFile).toBe("bundle-Q01-1-jia.png");
    expect("screenshotFile" in firstBundle.yi).toBe(false);
    expect(renders.map((entry) => entry.name).sort()).toStrictEqual([
      "bundle-Q01-1-jia.png",
      "bundle-Q01-1-jia.txt",
      "bundle-Q01-1-yi.txt",
      "bundle-Q01-2-jia.txt",
      "bundle-Q01-2-yi.png",
      "bundle-Q01-2-yi.txt",
    ]);
    expect(recallInputs).toHaveLength(4);
    expect(recallInputs[0]?.visibleText).toBe("结论 [u-1]。 检索 先找原文");
    expect(recallInputs[0]?.structureSummary).toContain("列表 1");
    expect(claimInputs).toHaveLength(4);
    for (const input of claimInputs) {
      expect(input.questionId).toBe("Q01");
      expect(input.answer).toBe(SAMPLE_ANSWERS[input.format]);
      expect(input.citations).toStrictEqual([{ unitId: "u-1", text: "正文 u-1" }]);
    }

    const currentTurn = runs.current.runs[0] as FormatTurn;
    const htmlTurn = runs.html.runs[0] as FormatTurn;
    expect(currentTurn.claimAccuracy).toBeCloseTo(0.5, 6);
    expect(currentTurn.diagramAccuracy).toBeNull();
    expect(currentTurn.supportedClaims).toBe(1);
    expect(currentTurn.knowledgePerSec).toBeCloseTo(10, 6);
    expect(currentTurn.knowledgePerKTok).toBeCloseTo(1 / 0.018, 6);
    expect(currentTurn.firstScreenMs).toBe(52);
    expect(currentTurn.expectsHitRate).toBeNull();
    expect(currentTurn.immediateRecall).toBe(1);
    expect(htmlTurn.knowledgePerSec).toBeCloseTo(1 / 0.09, 6);
    expect(htmlTurn.expectsHitRate).toBeNull();
    expect(currentTurn.formatValid).toBe(true);
    expect(currentTurn.hardCheckFailed).toBe(false);
    expect(htmlTurn.hardCheckFailed).toBe(false);
    expect(htmlTurn.citedUnitIds).toStrictEqual(["u-1"]);
    expect(htmlTurn.hallucinated).toStrictEqual([]);
    expect(htmlTurn.formatValid).toBe(true);
    expect("claimError" in currentTurn).toBe(false);
    expect("error" in currentTurn).toBe(false);
    expect(currentTurn.visualBlocks).toBe(1);
    // 句子硬闸按臂对称剥离标记：容器正文保留，两臂同轮同口径
    expect(currentTurn.sentences).toBe(2);
    expect(currentTurn.uncitedSentences).toBe(1);
    expect(htmlTurn.sentences).toBe(2);
    expect(htmlTurn.uncitedSentences).toBe(1);
    expect(runs.current.blindInput).toBe("visible-text");
    expect(runs.current.conclusions?.map((verdict) => verdict.rubric)).toStrictEqual([
      "R1",
      "R2",
      "R3",
      "R4",
      "R5",
    ]);
    expect(runs.html.conclusions).toStrictEqual(runs.current.conclusions);
  });

  test("盲评判废与声明核验失败都不中断采集", async () => {
    let recallCalls = 0;
    const deps: FormatCollectDeps = {
      questions: [QUESTIONS[0] as EvalQuestion],
      arms: ["current", "html"],
      repeats: 1,
      seed: 1,
      createdAt: "2026-12-16T11:45:00.000+08:00",
      async runTurn({ format }) {
        return {
          answer: SAMPLE_ANSWERS[format],
          evidenceUnitIds: ["u-1"],
          promptTokens: 1,
          completionTokens: 1,
          reasoningTokens: 0,
          totalMs: 10,
          firstByteMs: null,
          rendered: renderedOf(null),
          error: "模型超时",
        };
      },
      async judge() {
        return {
          verdict: null,
          error: "坏 JSON",
          promptTokens: 0,
          completionTokens: 0,
        };
      },
      async verifyClaims() {
        return {
          verification: null,
          error: "核验失败",
          promptTokens: 0,
          completionTokens: 0,
        };
      },
      immediateRecall: () => {
        recallCalls += 1;
        return recallNone();
      },
      excerptsOf: () => [],
      async writeBundle() {},
      async writeRender() {},
    };

    const runs = await collectFormatsOf(deps);
    const turn = runs.current.runs[0] as FormatTurn;

    expect(runs.current.pairs[0]?.judgeFailed).toBe(true);
    expect(runs.current.pairs[0]?.judgeError).toBe("坏 JSON");
    expect(turn.claimError).toBe("核验失败");
    expect(turn.error).toBe("模型超时");
    expect(turn.claimAccuracy).toBeNull();
    expect(turn.diagramAccuracy).toBeNull();
    expect(turn.knowledgePerSec).toBeNull();
    expect(turn.knowledgePerKTok).toBeNull();
    expect(turn.expectsHitRate).toBeNull();
    expect(turn.immediateRecall).toBeNull();
    expect(recallCalls).toBe(0);
    expect(formatStatsOf(runs.current).errors).toBe(1);
    expect(formatStatsOf(runs.current).judgeFailures).toBe(1);
  });

  test("错误轮与声明核验失败轮分别记 null 密度/记忆并跳过即时回忆，不进入有效配对", async () => {
    const recallCalls: string[] = [];
    const question: EvalQuestion = { ...(QUESTIONS[0] as EvalQuestion), expects: ["结论"] };
    const deps: FormatCollectDeps = {
      questions: [question],
      arms: ["current", "html"],
      repeats: 1,
      seed: 1,
      createdAt: "2026-12-16T11:45:00.000+08:00",
      async runTurn({ format }) {
        return {
          answer: SAMPLE_ANSWERS[format],
          evidenceUnitIds: ["u-1"],
          promptTokens: 10,
          completionTokens: 8,
          reasoningTokens: 0,
          totalMs: 100,
          firstByteMs: 50,
          rendered: renderedOf(2),
          ...(format === "current" ? { error: "模型超时" } : {}),
        };
      },
      async judge() {
        return {
          verdict: {
            jia: { factual: 3, coverage: 3, supported: 3, readability: 3, richness: 3, note: "" },
            yi: { factual: 3, coverage: 3, supported: 3, readability: 3, richness: 3, note: "" },
            winner: "tie",
            why: "",
          },
          promptTokens: 1,
          completionTokens: 1,
        };
      },
      async verifyClaims({ format }) {
        if (format === "current") {
          return {
            verification: {
              claims: [{ text: "结论", unitId: "u-1", verdict: "supported" }],
              diagram: null,
            },
            promptTokens: 1,
            completionTokens: 1,
          };
        }

        return {
          verification: null,
          error: "核验失败",
          promptTokens: 0,
          completionTokens: 0,
        };
      },
      immediateRecall: (input) => {
        recallCalls.push(input.format);
        return recallNone();
      },
      excerptsOf: (ids) => ids.map((unitId) => ({ unitId, text: `正文 ${unitId}` })),
      async writeBundle() {},
      async writeRender() {},
    };

    const runs = await collectFormatsOf(deps);
    const currentTurn = runs.current.runs[0] as FormatTurn;
    const htmlTurn = runs.html.runs[0] as FormatTurn;

    // current：sample.error 非空但声明核验成功；html：无 error 但声明核验失败
    expect(currentTurn.error).toBe("模型超时");
    expect(currentTurn.supportedClaims).toBe(1);
    expect(currentTurn.knowledgePerSec).toBeNull();
    expect(currentTurn.knowledgePerKTok).toBeNull();
    expect(currentTurn.expectsHitRate).toBeNull();
    expect(currentTurn.immediateRecall).toBeNull();
    expect(htmlTurn.error).toBeUndefined();
    expect(htmlTurn.claimAccuracy).toBeNull();
    expect(htmlTurn.knowledgePerSec).toBeNull();
    expect(htmlTurn.knowledgePerKTok).toBeNull();
    expect(htmlTurn.expectsHitRate).toBeNull();
    expect(htmlTurn.immediateRecall).toBeNull();
    expect(recallCalls).toStrictEqual([]);
    const report = reportOfFormatAb(runs);
    expect(report).toContain(
      "- knowledgePerSec 配对差（html − current）：均值 n/a（95% CI n/a），p50 n/a（95% CI n/a），n=0",
    );
    expect(report).toContain(
      "- expectsHitRate 配对差（html − current）：均值 n/a（95% CI n/a），p50 n/a（95% CI n/a），n=0",
    );
    expect(report).toContain(
      "- immediateRecall 配对差（html − current）：均值 n/a（95% CI n/a），p50 n/a（95% CI n/a），n=0",
    );
  });
  test("正常轮按实际指标记 formatValid：坏回答不因无 error 被洗白", async () => {
    const deps: FormatCollectDeps = {
      questions: [QUESTIONS[0] as EvalQuestion],
      arms: ["current", "html"],
      repeats: 1,
      seed: 1,
      createdAt: "2026-12-16T11:45:00.000+08:00",
      async runTurn({ format }) {
        return {
          answer: format === "html" ? "纯文本没有 HTML 标签" : ":::diagram\n{坏 JSON}\n:::",
          evidenceUnitIds: [],
          promptTokens: 1,
          completionTokens: 1,
          reasoningTokens: 0,
          totalMs: 10,
          firstByteMs: null,
          rendered: renderedOf(null),
        };
      },
      async judge() {
        return {
          verdict: {
            jia: { factual: 3, coverage: 3, supported: 3, readability: 3, richness: 3, note: "" },
            yi: { factual: 3, coverage: 3, supported: 3, readability: 3, richness: 3, note: "" },
            winner: "tie",
            why: "",
          },
          promptTokens: 1,
          completionTokens: 1,
        };
      },
      async verifyClaims() {
        return {
          verification: { claims: [], diagram: null },
          promptTokens: 0,
          completionTokens: 0,
        };
      },
      immediateRecall: () => recallNone(),
      excerptsOf: () => [],
      async writeBundle() {},
      async writeRender() {},
    };
    const runs = await collectFormatsOf(deps);

    expect(runs.current.runs[0]?.formatValid).toBe(false);
    expect(runs.html.runs[0]?.formatValid).toBe(false);
  });
  test("模型错误 / 超时空答案：两臂都不记格式失败，hardGateFailures 一致", async () => {
    const deps: FormatCollectDeps = {
      questions: [QUESTIONS[0] as EvalQuestion],
      arms: ["current", "html"],
      repeats: 1,
      seed: 1,
      createdAt: "2026-12-16T11:45:00.000+08:00",
      async runTurn() {
        return {
          answer: "",
          evidenceUnitIds: [],
          promptTokens: 1,
          completionTokens: 0,
          reasoningTokens: 0,
          totalMs: 10,
          firstByteMs: null,
          rendered: renderedOf(null),
          error: "模型超时",
        };
      },
      async judge() {
        return { verdict: null, error: "无答案", promptTokens: 0, completionTokens: 0 };
      },
      async verifyClaims() {
        return { verification: null, error: "无答案", promptTokens: 0, completionTokens: 0 };
      },
      immediateRecall: () => recallNone(),
      excerptsOf: () => [],
      async writeBundle() {},
      async writeRender() {},
    };

    const runs = await collectFormatsOf(deps);
    const current = formatStatsOf(runs.current);
    const html = formatStatsOf(runs.html);

    expect(runs.current.runs[0]?.formatValid).toBe(true);
    expect(runs.html.runs[0]?.formatValid).toBe(true);
    expect(current.errors).toBe(1);
    expect(html.errors).toBe(1);
    expect(current.hardGateFailures).toBe(0);
    expect(html.hardGateFailures).toBe(0);
    expect(current.formatValidRate).toBeNull();
    expect(html.formatValidRate).toBeNull();
    expect(reportOfFormatAb(runs)).toContain("格式合法率（不含模型错误轮）：current n/a，html n/a");
  });
});

/** 构造 30 对同质样本：`win` 指 html 胜；`claim` 为 html 声明中 supported 的比例。 */
function syntheticRuns(options: {
  readonly htmlWins: boolean;
  readonly claimSupported: number;
  readonly totalMsCurrent: number;
  readonly totalMsHtml: number;
}): FormatRuns {
  const pairs: FormatPair[] = [];
  const current: FormatTurn[] = [];
  const html: FormatTurn[] = [];
  const claimsOf = (supported: number): readonly ClaimCheck[] =>
    [0, 1, 2, 3].map((index) => ({
      text: `声明 ${String(index)}`,
      verdict: index < supported ? "supported" : "unsupported",
    }));

  for (let index = 0; index < 30; index += 1) {
    const round = index + 1;
    const jiaArm: EvalFormat = index % 2 === 0 ? "current" : "html";
    const high = { factual: 5, coverage: 5, supported: 5, readability: 5, richness: 4, note: "" };
    const low = { factual: 3, coverage: 3, supported: 3, readability: 3, richness: 3, note: "" };
    const htmlWins = options.htmlWins;
    const htmlOnJia = jiaArm === "html";
    const winner = htmlWins === htmlOnJia ? "jia" : "yi";
    pairs.push({
      questionId: "Q01",
      round,
      jiaArm,
      yiArm: jiaArm === "current" ? "html" : "current",
      judgeFailed: false,
      verdict: {
        jia: htmlWins === htmlOnJia ? high : low,
        yi: htmlWins === htmlOnJia ? low : high,
        winner,
        why: "",
      },
      promptTokens: 1,
      completionTokens: 1,
    });

    const makeTurn = (arm: EvalFormat): FormatTurn => {
      const claims = arm === "html" ? claimsOf(options.claimSupported) : claimsOf(4);
      const supportedClaims = claims.filter((claim) => claim.verdict === "supported").length;
      const totalMs = arm === "html" ? options.totalMsHtml : options.totalMsCurrent;
      const promptTokens = arm === "html" ? 20 : 10;
      const renderMs = 2;
      const recall = arm === "html" ? (options.htmlWins ? 0.8 : 0.2) : 0.5;
      const expects = arm === "html" ? (options.htmlWins ? 0.75 : 0.25) : 0.5;

      return {
        questionId: "Q01",
        question: "问题一？",
        arm,
        round,
        answer: SAMPLE_ANSWERS[arm],
        citedUnitIds: ["u-1"],
        evidenceUnitIds: ["u-1"],
        sentences: 2,
        uncitedSentences: arm === "current" ? 1 : 0,
        hallucinated: [],
        hardCheckFailed: false,
        formatValid: true,
        visualBlocks: arm === "html" ? 3 : 1,
        conclusionFirst: true,
        avgParagraphChars: arm === "html" ? 40 : 80,
        totalChars: 200,
        paragraphCount: 1,
        interactiveCount: arm === "html" ? 3 : 0,
        animationCount: arm === "html" ? 2 : 0,
        textShare: arm === "html" ? 0.3 : 0.6,
        claims,
        diagram: null,
        claimAccuracy: arm === "html" ? options.claimSupported / 4 : 1,
        diagramAccuracy: null,
        supportedClaims,
        knowledgePerSec: supportedClaims / (totalMs / 1000),
        knowledgePerKTok: supportedClaims / ((promptTokens + 8) / 1000),
        firstScreenMs: (arm === "html" ? 40 : 50) + renderMs,
        expectsHitRate: expects,
        keyPoints: ["要点"],
        immediateRecall: recall,
        promptTokens,
        completionTokens: 8,
        reasoningTokens: 1,
        totalMs,
        firstByteMs: arm === "html" ? 40 : 50,
        renderMs,
      };
    };

    current.push(makeTurn("current"));
    html.push(makeTurn("html"));
  }

  const draft = {
    current: {
      createdAt: "2026-12-16T11:45:00.000+08:00",
      seed: 7,
      repeats: 30,
      plan: "SAG-1" as const,
      format: "current" as const,
      runs: current,
      pairs,
    },
    html: {
      createdAt: "2026-12-16T11:45:00.000+08:00",
      seed: 7,
      repeats: 30,
      plan: "SAG-1" as const,
      format: "html" as const,
      runs: html,
      pairs,
    },
  };
  const conclusions = conclusionsOf(draft);

  return {
    current: { ...draft.current, conclusions },
    html: { ...draft.html, conclusions },
  };
}

describe("formatStatsOf / conclusionsOf / reportOfFormatAb", () => {
  const runs = syntheticRuns({
    htmlWins: true,
    claimSupported: 4,
    totalMsCurrent: 200,
    totalMsHtml: 150,
  });

  test("统计：五轴均值、胜负平、硬闸、代理、声明与耗时", () => {
    const current = formatStatsOf(runs.current);
    const html = formatStatsOf(runs.html);

    expect(current.judged).toBe(30);
    expect(current.win + current.tie + current.loss).toBe(30);
    expect(html.readability).toBeGreaterThan(current.readability);
    expect(html.richness).toBeGreaterThan(current.richness);
    expect(html.visualBlocks).toBe(3);
    expect(html.citationCoverage).toBe(1);
    expect(current.citationCoverage).toBe(0.5);
    expect(html.claimAccuracy).toBe(1);
    expect(html.diagramAccuracy).toBeNull();
    expect(html.duration.p50).toBe(150);
    expect(current.duration.p90).toBe(200);
  });

  test("textShare 达标线：恰好 0.5 记达标，0.51 不达标", () => {
    const base = syntheticRuns({
      htmlWins: true,
      claimSupported: 4,
      totalMsCurrent: 200,
      totalMsHtml: 150,
    });
    const withShares = (file: FormatRuns["current"]): FormatRuns["current"] => ({
      ...file,
      runs: file.runs.map((turn, index) => ({
        ...turn,
        textShare: index === 0 ? 0.5 : index === 1 ? 0.51 : 0.3,
      })),
    });
    const atBoundary: FormatRuns = {
      current: withShares(base.current),
      html: withShares(base.html),
    };

    // 30 轮：0.5 达标、0.51 不达标、其余 28 轮达标
    expect(formatStatsOf(atBoundary.current).textShareOkTurns).toBe(29);
    expect(formatStatsOf(atBoundary.html).textShareOkTurns).toBe(29);
  });

  test("图文交互统计只算非错误轮：错误轮空答案 textShare=0 不计达标、不拉低均值", () => {
    const base = syntheticRuns({
      htmlWins: true,
      claimSupported: 4,
      totalMsCurrent: 200,
      totalMsHtml: 150,
    });
    const template = base.html.runs[1] as FormatTurn;
    const withError: FormatRuns = {
      current: base.current,
      html: {
        ...base.html,
        runs: [
          ...base.html.runs,
          {
            ...template,
            round: 31,
            answer: "",
            textShare: 0,
            interactiveCount: 0,
            animationCount: 0,
            error: "模型超时",
          },
        ],
      },
    };
    const stats = formatStatsOf(withError.html);

    expect(stats.turns).toBe(31);
    expect(stats.errors).toBe(1);
    expect(stats.textShareOkTurns).toBe(30);
    expect(stats.textShare).toBeCloseTo(0.3, 10);
    expect(stats.interactiveCount).toBe(3);
    expect(stats.animationCount).toBe(2);
    expect(reportOfFormatAb(withError)).toContain("| html | 3.00 | 2.00 | 30.0% | 30/31 |");
  });

  test("R1/R2/R3 在优势样本上全部可行：html_more_engaging / faster / adopt", () => {
    const conclusions = conclusionsOf(runs);

    expect(conclusions.map((verdict) => verdict.rubric)).toStrictEqual([
      "R1",
      "R2",
      "R3",
      "R4",
      "R5",
    ]);
    expect(conclusions[0]?.verdict).toBe("html_more_engaging");
    expect(conclusions[0]?.ok).toBe(true);
    expect(conclusions[1]?.verdict).toBe("html_faster");
    expect(conclusions[1]?.metrics["p50Diff"]).toBe(-50);
    expect(conclusions[2]?.verdict).toBe("adopt_html");
    expect(conclusions[2]?.ok).toBe(true);
    expect(conclusions[2]?.reason).toContain("bootstrap 95% CI");
    expect(conclusions[2]?.reason).toContain("[");
    expect(conclusions[3]?.verdict).toBe("html_denser");
    expect(conclusions[3]?.ok).toBe(true);
    expect(conclusions[3]?.ci["knowledgePerSecDiff"]).toStrictEqual({ low: 6.667, high: 6.667 });
    expect(conclusions[4]?.verdict).toBe("html_better_recall");
    expect(conclusions[4]?.ok).toBe(true);
  });

  test("相反样本：不采纳 / 更慢 / R1 不成立", () => {
    const reversedRuns = syntheticRuns({
      htmlWins: false,
      claimSupported: 1,
      totalMsCurrent: 100,
      totalMsHtml: 180,
    });
    const reversed = conclusionsOf(reversedRuns);

    expect(reversed[0]?.verdict).toBe("inconclusive");
    expect(reversed[0]?.ok).toBe(false);
    expect(reversed[1]?.verdict).toBe("html_slower");
    expect(reversed[1]?.metrics["p50Diff"]).toBe(80);
    expect(reversed[2]?.verdict).toBe("reject_html");
    expect(reversed[2]?.ok).toBe(false);
    const reversedReport = reportOfFormatAb(reversedRuns);

    expect(reversedReport).toContain("- R1 inconclusive：未满足判定条件：胜率差 CI [");
    expect(reversedReport).toContain("readability/richness 最大均值差");
    expect(reversedReport).toContain("- R2 html_slower：totalMs p50 差（html − current）= 80 ms");
    expect(reversedReport).toContain("- R3 reject_html：不满足采纳前提");
    expect(reversed[3]?.verdict).toBe("html_lower_density");
    expect(reversed[3]?.ok).toBe(true);
    expect(reversed[4]?.verdict).toBe("html_worse_recall");
    expect(reversedReport).toContain("## 单位时间有效知识密度");
    expect(reversedReport).toContain("## 记忆代理（代理，不是长期记忆）");
    expect(reversedReport).toContain("## 渲染后盲评（五轴与硬闸）");
  });

  test("报告含所有验收数字：五轴、胜率+CI、耗时 p50/p90、token、硬闸、claimAccuracy、κ、三条判定", () => {
    const report = reportOfFormatAb(runs);

    expect(report).toBe(
      [
        "# 排版约定对照（current vs html，计划 SAG-1）",
        "",
        "随机种子 7，每臂 30 轮/题，创建于 2026-12-16T11:45:00.000+08:00。",
        "盲评输入：浏览器渲染后的可见文本 + 结构摘要（数据未记录视觉探测结果，按可见文本口径呈现）。",
        "",
        "## 渲染后盲评（五轴与硬闸）",
        "",
        "| 臂 | 轮数 | 盲评 | judgeFailed | factual | coverage | supported | readability | richness | 胜 | 平 | 负 | 硬闸失败 | 格式合法率 | 幻觉率 | 引用覆盖率 | claimAccuracy | diagramAccuracy |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        "| current | 30 | 30 | 0 | 3.00 | 3.00 | 3.00 | 3.00 | 3.00 | 0 | 0 | 30 | 0 | 100.0% | 0.0% | 50.0% | 100.0%（120/120） | n/a |",
        "| html | 30 | 30 | 0 | 5.00 | 5.00 | 5.00 | 5.00 | 4.00 | 30 | 0 | 0 | 0 | 100.0% | 0.0% | 100.0% | 100.0%（120/120） | n/a |",
        "",
        "## 客观代理（不经评委）",
        "",
        "| 臂 | visualBlocks/轮 | 首句结论率 | 平均段落字数 | 总字数 |",
        "| --- | --- | --- | --- | --- |",
        "| current | 1.00 | 100.0% | 80.00 | 200.00 |",
        "| html | 3.00 | 100.0% | 40.00 | 200.00 |",
        "",
        "代理口径：visualBlocks A = `tiers` / `steps` / `diagram` / `table` 块数，B = `section` / `table` / `figure` / `ul` / `ol` 元素数；",
        "conclusionFirst = 第一块是普通段落且 ≤200 字；段落字数与总字数把空白压成一个空格后按码点计。",
        "",
        "## 图文与交互",
        "",
        "| 臂 | interactiveCount/轮 | animationCount/轮 | textShare 均值 | 文字占比达标轮数 |",
        "| --- | --- | --- | --- | --- |",
        "| current | 0.00 | 0.00 | 60.0% | 0/30 |",
        "| html | 3.00 | 2.00 | 30.0% | 30/30 |",
        "",
        "口径：interactiveCount B = `<button>` / `<input>` / `<select>` 元素数 + 内联事件属性（`on…=`，如 `onclick`）数 + `.addEventListener(` 调用数，A 无脚本能力记 0；",
        "animationCount B = `@keyframes` + CSS `animation*:` / `transition*:` 声明出现次数，A 记 0；",
        "textShare = 可见文字字数 / (可见文字字数 + 100 × (visualBlocks + interactiveCount))，视觉块 / 交互控件各按 100 字正文等量估重，≤ 50% 记达标轮。",
        "",
        "## 耗时与成本",
        "",
        "| 臂 | totalMs p50 | totalMs p90 | totalMs 均值 | 首包 p50 | 首包 p90 | 首包均值 | renderMs p50 | renderMs p90 | renderMs 均值 | promptTokens/轮 | completionTokens/轮 | reasoningTokens/轮 | 计费 token/回答（prompt+completion） |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        "| current | 200.00 | 200.00 | 200.00 | 50.00 | 50.00 | 50.00 | 2.00 | 2.00 | 2.00 | 10.00 | 8.00 | 1.00 | 18.00 |",
        "| html | 150.00 | 150.00 | 150.00 | 40.00 | 40.00 | 40.00 | 2.00 | 2.00 | 2.00 | 20.00 | 8.00 | 1.00 | 28.00 |",
        "",
        "- totalMs 配对差（html − current）：均值 -50.00（95% CI [-50.00, -50.00]），p50 -50.00（95% CI [-50.00, -50.00]），n=30",
        "- 首包 配对差（html − current）：均值 -10.00（95% CI [-10.00, -10.00]），p50 -10.00（95% CI [-10.00, -10.00]），n=30",
        "- renderMs 配对差（html − current）：均值 0.00（95% CI [0.00, 0.00]），p50 0.00（95% CI [0.00, 0.00]），n=30",
        "",
        "成本按 token 数折算：每回答成本 = promptTokens + completionTokens（实际金额再乘各家单价）；",
        "`reasoningTokens` 已包含在 completionTokens 里（pi 用量契约），单独列出但不重复计入计费 token / 成本。",
        "current 每回答 18.00 token，html 28.00 token，差 10.00 token。",
        "注：renderMs 用真实 headless Chrome 浏览器测得：从发起渲染（含导航、CDP 往返与 html 臂 iframe target attach）到首屏可绘制（两帧 rAF），已替掉旧的 SSR 近似。",
        "",
        "## 单位时间有效知识密度",
        "",
        "| 臂 | supportedClaims/轮 | totalMs p50 | knowledgePerSec 均值 | knowledgePerSec p50 | knowledgePerKTok 均值 | knowledgePerKTok p50 | 首屏（首包+renderMs）p50 | 首屏均值 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        "| current | 4.00 | 200.00 | 20.00 | 20.00 | 222.22 | 222.22 | 52.00 | 52.00 |",
        "| html | 4.00 | 150.00 | 26.67 | 26.67 | 142.86 | 142.86 | 42.00 | 42.00 |",
        "",
        "- knowledgePerSec 配对差（html − current）：均值 6.67（95% CI [6.67, 6.67]），p50 6.67（95% CI [6.67, 6.67]），n=30",
        "- knowledgePerKTok 配对差（html − current）：均值 -79.37（95% CI [-79.37, -79.37]），p50 -79.37（95% CI [-79.37, -79.37]），n=30",
        "- 首屏 配对差（html − current）：均值 -10.00（95% CI [-10.00, -10.00]），p50 -10.00（95% CI [-10.00, -10.00]），n=30",
        "",
        "口径：supportedClaims = 该轮声明核验判 supported 的条数；knowledgePerSec = supportedClaims / (totalMs / 1000)；knowledgePerKTok = supportedClaims / ((promptTokens + completionTokens) / 1000)。",
        "只报原始 supportedClaims、totalMs 与比值，不加未经验证的交互权重。",
        "renderMs 用真实 headless Chrome 渲染测得：从发起渲染（含导航、CDP 往返与 html 臂 iframe target attach）到首屏可绘制（两帧 rAF）；首屏时刻 = 首包 + renderMs（任一项缺失记 n/a）。",
        "",
        "## 记忆代理（代理，不是长期记忆）",
        "",
        "| 臂 | expectsHitRate 均值 | expectsHitRate p50 | immediateRecall 均值 | immediateRecall p50 |",
        "| --- | --- | --- | --- | --- |",
        "| current | 0.50 | 0.50 | 0.50 | 0.50 |",
        "| html | 0.75 | 0.75 | 0.80 | 0.80 |",
        "",
        "- expectsHitRate 配对差（html − current）：均值 0.25（95% CI [0.25, 0.25]），p50 0.25（95% CI [0.25, 0.25]），n=30",
        "- immediateRecall 配对差（html − current）：均值 0.30（95% CI [0.30, 0.30]），p50 0.30（95% CI [0.30, 0.30]），n=30",
        "",
        "ExpectsHitRate = 归一化子串命中题单 expects 的比例（对渲染后可见文本机械匹配，不经 LLM）。",
        "immediateRecall 两段调用：① 只读渲染后可见文本 + 结构摘要整理 ≤6 条关键点；② 只看原问题与关键点对照 expects 判命中数 / 期望数。",
        "这只是代理指标，不是人类长期记忆实验；真实记忆需要用户实验（本单不做）。",
        "",
        "## R1 愿意阅读（渲染后盲评 engagement / richness）",
        "",
        "二选一胜率（含平局分母，n=30）：current 0 胜 / html 30 胜 / 平 0（平局率 0.0%）。",
        "- current 胜率 0.0%，Wilson 95% CI [0.00, 0.11]",
        "- html 胜率 100.0%，Wilson 95% CI [0.89, 1.00]",
        "- 胜率差（html − current）1.000，bootstrap 95% CI [1.00, 1.00]",
        "- readability 均值差（html − current）2.00，95% CI [2.00, 2.00]",
        "- richness 均值差（html − current）1.00，95% CI [1.00, 1.00]",
        "",
        "## R3 知识表达准确性",
        "",
        "- 编造率（引用了不在本轮证据里的 id）：current 0.0%，html 0.0%（要求 0）",
        "- 引用覆盖率（含引用句 / 全部句子）：current 50.0%，html 100.0%",
        "- 格式合法率（不含模型错误轮）：current 100.0%，html 100.0%",
        "- 硬闸失败轮数（幻觉或格式非法，不含模型错误轮）：current 0/30（非错误轮；总 30，错误 0），html 0/30（非错误轮；总 30，错误 0）",
        "- factual 均值差（html − current）2.00，95% CI [2.00, 2.00]",
        "- claimAccuracy：current 100.0%（120/120），html 100.0%（120/120）",
        "- claimAccuracy 配对差（html − current）：0.000，bootstrap 95% CI [0.00, 0.00]（n=30）",
        "- diagramAccuracy（无图记 n/a，不混入均值）：current n/a（0/0），html n/a（0/0）",
        "- 人工复核 κ：n/a（未做 20% 抽样人工标注；落盘字段 `claim.humanVerdict` 补上后重算）",
        "",
        "## 预注册判定",
        "",
        "- R1 html_more_engaging：胜率差 1 的 95% CI 不跨 0，且 readability/richness 最大均值差 2 ≥ 0.5。",
        "- R2 html_faster：totalMs p50 差（html − current）= -50 ms，95% CI [-50, -50]。",
        "- R3 adopt_html：硬闸失败率不高于 current（0 ≤ 0），且 claimAccuracy 配对差 0（bootstrap 95% CI [0, 0]）下界 ≥ −2 个百分点。",
        "- R4 html_denser：knowledgePerSec 配对差（html − current）= 6.6667，bootstrap 95% CI [6.6667, 6.6667]：密度更高。",
        "- R5 html_better_recall：记忆代理配对差（html − current）：immediateRecall 0.3（95% CI [0.3, 0.3]），expectsHitRate 0.25（95% CI [0.25, 0.25]）。",
        "",
        "## 口径",
        "",
        "- 盲评甲 / 乙随机（同一种子复现同一套顺序），材料不含臂名；五轴 1–5 分。",
        "- 盲评材料是浏览器渲染后的可见文本 + 结构摘要（+ 可行时截图），不喂 HTML 源码；截图与可见文本落同目录。",
        "- R1 判定需胜率差 CI 不跨 0 且 readability / richness 至少一轴均值差 ≥ 0.5。",
        "- R2 用 totalMs p50 差与 bootstrap 95% CI 报快了 / 慢了 X ms。",
        "- R3 需硬闸失败率不高于 current 且 claimAccuracy 差的 CI 下界 ≥ −2 个百分点。",
        "- R4 主判定看 knowledgePerSec 配对差（html − current）bootstrap 95% CI：全正 = 密度更高，全负 = 更低，跨 0 = 无差。",
        "- R5 记忆代理看 immediateRecall 与 expectsHitRate 配对差 CI；仅代理，不是人类长期记忆实验。",
        "- claimAccuracy 表内两臂准确率按「supported / 全部声明」汇总；配对差按每题每轮两臂都非空（非 n/a）的",
        "  逐轮 claimAccuracy 配对均值 + bootstrap 95% CI，两者分母不同。",
        "- 行为代理（首屏停留 / 滚动深度 / 复制率 / 继续追问率）未做：不接入真实聊天流，报告里明确记未做。",
      ].join("\n"),
    );

    for (const anchor of [
      "# 排版约定对照",
      "factual",
      "readability",
      "richness",
      "Wilson 95% CI",
      "胜率差",
      "totalMs p50",
      "totalMs p90",
      "promptTokens",
      "completionTokens",
      "硬闸失败",
      "格式合法率",
      "claimAccuracy",
      "claimAccuracy 配对差",
      "逐轮 claimAccuracy 配对均值",
      "bootstrap 95% CI",
      "计费 token/回答（prompt+completion）",
      "已包含在 completionTokens",
      "diagramAccuracy",
      "人工复核 κ",
      "R1 ",
      "R2 ",
      "R3 ",
      "R4 ",
      "R5 ",
      "知识密度",
      "记忆代理",
      "渲染后盲评",
      "行为代理",
    ]) {
      expect({ anchor, present: report.includes(anchor) }).toStrictEqual({ anchor, present: true });
    }
  });

  test("盲评输入按 blindInput 实际值写，缺省不冒充视觉探测失败", () => {
    const withMode = (blindInput: "vision" | "visible-text"): FormatRuns => ({
      current: { ...runs.current, blindInput },
      html: { ...runs.html, blindInput },
    });
    const vision = reportOfFormatAb(withMode("vision"));
    const visible = reportOfFormatAb(withMode("visible-text"));

    expect(vision).toContain(
      "盲评输入：浏览器渲染后的可见文本 + 结构摘要 + 截图 PNG（端点视觉实测可用，走 vision）。",
    );
    expect(vision).not.toContain("端点视觉实测不可用");
    expect(visible).toContain(
      "盲评输入：浏览器渲染后的可见文本 + 结构摘要（端点视觉实测不可用，不传截图，走 visible-text）。",
    );
    expect(reportOfFormatAb(runs)).toContain(
      "盲评输入：浏览器渲染后的可见文本 + 结构摘要（数据未记录视觉探测结果，按可见文本口径呈现）。",
    );
  });

  test("R3 claimAccuracy 差与 CI 同用配对口径：缺 null 轮次两侧一致", () => {
    const base = syntheticRuns({
      htmlWins: true,
      claimSupported: 4,
      totalMsCurrent: 200,
      totalMsHtml: 150,
    });
    const htmlRuns = base.html.runs.map((turn, index) =>
      index === 0
        ? {
            ...turn,
            claims: turn.claims.map((claim) => ({ ...claim, verdict: "unsupported" as const })),
            claimAccuracy: null,
          }
        : turn,
    );
    const modified: FormatRuns = {
      current: base.current,
      html: { ...base.html, runs: htmlRuns },
    };
    const r3 = conclusionsOf(modified)[2];

    // 聚合率仍会差 -1/30，但配对差跳过 html 为 null 的那轮，剩 29 对全为 0
    expect(r3?.metrics["claimAccuracyDiff"]).toBe(0);
    expect(r3?.ci["claimAccuracyDiff"]).toStrictEqual({ low: 0, high: 0 });
    expect(reportOfFormatAb(modified)).toContain("claimAccuracy 配对差（html − current）：0.000");
  });

  test("胜率差为负但 readability/richness 偏高：R1 不得判 html_more_engaging", () => {
    const base = syntheticRuns({
      htmlWins: false,
      claimSupported: 4,
      totalMsCurrent: 200,
      totalMsHtml: 150,
    });
    const enhanced = base.current.pairs.map((pair) => {
      if (pair.verdict === null) {
        return pair;
      }

      const htmlSide = pair.jiaArm === "html" ? "jia" : "yi";
      const high = { ...pair.verdict[htmlSide], readability: 5, richness: 5 };
      const low = {
        ...pair.verdict[htmlSide === "jia" ? "yi" : "jia"],
        readability: 3,
        richness: 3,
      };

      return {
        ...pair,
        verdict: {
          ...pair.verdict,
          jia: htmlSide === "jia" ? high : low,
          yi: htmlSide === "yi" ? high : low,
        },
      };
    });
    const biased: FormatRuns = {
      current: { ...base.current, pairs: enhanced },
      html: { ...base.html, pairs: enhanced },
    };
    const r1 = conclusionsOf(biased)[0];

    expect(r1?.metrics["winRateDiff"]).toBeLessThan(0);
    expect(r1?.verdict).toBe("inconclusive");
    expect(r1?.ok).toBe(false);
  });

  test("两侧错误轮数不等时，R3 硬闸失败率分母都用非错误轮", () => {
    const base = syntheticRuns({
      htmlWins: true,
      claimSupported: 4,
      totalMsCurrent: 200,
      totalMsHtml: 150,
    });
    // 两臂各 1 个合法轮硬闸失败（失败率同为 1/30）；current 另多 5 个超时错误轮。
    // 若分母错用 turns（1/35 < 1/30），旧的会误判 reject_html；正确分母下应通过硬闸前提。
    const markFailure = (turns: readonly FormatTurn[], index: number): FormatTurn => ({
      ...(turns[index] as FormatTurn),
      hardCheckFailed: true,
    });
    const currentRuns = base.current.runs.map((turn, index) =>
      index === 0 ? markFailure(base.current.runs, 0) : turn,
    );
    const htmlRuns = base.html.runs.map((turn, index) =>
      index === 0 ? markFailure(base.html.runs, 0) : turn,
    );
    const template = base.current.runs[1] as FormatTurn;
    for (let index = 0; index < 5; index += 1) {
      currentRuns.push({
        ...template,
        round: 31 + index,
        answer: "",
        sentences: 0,
        uncitedSentences: 0,
        hallucinated: [],
        hardCheckFailed: false,
        formatValid: true,
        claims: [],
        claimAccuracy: null,
        supportedClaims: 0,
        knowledgePerSec: null,
        knowledgePerKTok: null,
        firstScreenMs: null,
        expectsHitRate: null,
        keyPoints: [],
        immediateRecall: null,
        error: "模型超时",
      });
    }

    const modified: FormatRuns = {
      current: { ...base.current, runs: currentRuns },
      html: { ...base.html, runs: htmlRuns },
    };
    const currentStats = formatStatsOf(modified.current);
    const htmlStats = formatStatsOf(modified.html);
    const r3 = conclusionsOf(modified)[2];

    expect(currentStats.turns).toBe(35);
    expect(currentStats.errors).toBe(5);
    expect(currentStats.nonErrorTurns).toBe(30);
    expect(htmlStats.nonErrorTurns).toBe(30);
    expect(currentStats.hardGateFailures).toBe(1);
    expect(htmlStats.hardGateFailures).toBe(1);
    expect(r3?.metrics["hardGateEligibleCurrent"]).toBe(30);
    expect(r3?.metrics["hardGateEligibleHtml"]).toBe(30);
    expect(r3?.verdict).toBe("adopt_html");
    expect(reportOfFormatAb(modified)).toContain("current 1/30（非错误轮；总 35，错误 5）");
  });

  test("有 humanVerdict 时报告算出 κ", () => {
    const withHuman: FormatRuns = {
      current: {
        ...runs.current,
        runs: runs.current.runs.map((turn) => ({
          ...turn,
          claims: turn.claims.map((claim) => ({ ...claim, humanVerdict: claim.verdict })),
        })),
      },
      html: {
        ...runs.html,
        runs: runs.html.runs.map((turn) => ({
          ...turn,
          claims: turn.claims.map((claim) => ({ ...claim, humanVerdict: claim.verdict })),
        })),
      },
    };
    const report = reportOfFormatAb(withHuman);

    expect(report).toContain("人工复核 κ：1.000");
  });

  test("R4/R5 配对差 CI 跨 0 判无差；无配对样本判 inconclusive", () => {
    const base = syntheticRuns({
      htmlWins: true,
      claimSupported: 4,
      totalMsCurrent: 200,
      totalMsHtml: 150,
    });
    const flipping: FormatRuns = {
      current: base.current,
      html: {
        ...base.html,
        runs: base.html.runs.map((turn, index) => ({
          ...turn,
          knowledgePerSec: index % 2 === 0 ? 21 : 19,
          expectsHitRate: index % 2 === 0 ? 0.6 : 0.4,
          immediateRecall: 0.5,
        })),
      },
    };
    const flippedConclusions = conclusionsOf(flipping);

    expect(flippedConclusions[3]?.verdict).toBe("no_difference");
    expect(flippedConclusions[3]?.ok).toBe(true);
    expect(flippedConclusions[3]?.ci["knowledgePerSecDiff"]?.low).toBeLessThanOrEqual(0);
    expect(flippedConclusions[3]?.ci["knowledgePerSecDiff"]?.high).toBeGreaterThanOrEqual(0);
    expect(flippedConclusions[4]?.verdict).toBe("no_difference");
    expect(flippedConclusions[4]?.ok).toBe(true);

    const missing: FormatRuns = {
      current: {
        ...base.current,
        runs: base.current.runs.map((turn) => ({
          ...turn,
          knowledgePerSec: null,
          expectsHitRate: null,
          immediateRecall: null,
        })),
      },
      html: {
        ...base.html,
        runs: base.html.runs.map((turn) => ({
          ...turn,
          knowledgePerSec: null,
          expectsHitRate: null,
          immediateRecall: null,
        })),
      },
    };
    const missingConclusions = conclusionsOf(missing);

    expect(missingConclusions[3]?.verdict).toBe("inconclusive");
    expect(missingConclusions[3]?.ok).toBe(false);
    expect(missingConclusions[4]?.verdict).toBe("inconclusive");
    expect(missingConclusions[4]?.ok).toBe(false);
    const missingWithConclusions: FormatRuns = {
      current: { ...missing.current, conclusions: missingConclusions },
      html: { ...missing.html, conclusions: missingConclusions },
    };
    expect(reportOfFormatAb(missingWithConclusions)).toContain(
      "- R4 inconclusive：knowledgePerSec 无配对样本",
    );
  });

  test("R2 两侧打平：verdict 为 same，差与 CI 均为 0", () => {
    const equalRuns = syntheticRuns({
      htmlWins: true,
      claimSupported: 4,
      totalMsCurrent: 150,
      totalMsHtml: 150,
    });
    const r2 = conclusionsOf(equalRuns)[1];

    expect(r2?.verdict).toBe("same");
    expect(r2?.metrics["p50Diff"]).toBe(0);
    expect(reportOfFormatAb(equalRuns)).toContain(
      "- R2 same：totalMs p50 差（html − current）= 0 ms",
    );
  });

  test("空 runs 报告：判废、n/a 与 0 值都按口径渲染", () => {
    const empty: FormatRuns = {
      current: {
        createdAt: "2026-12-16T11:45:00.000+08:00",
        seed: 7,
        repeats: 1,
        plan: "SAG-1",
        format: "current",
        runs: [],
        pairs: [],
      },
      html: {
        createdAt: "2026-12-16T11:45:00.000+08:00",
        seed: 7,
        repeats: 1,
        plan: "SAG-1",
        format: "html",
        runs: [],
        pairs: [],
      },
    };
    const report = reportOfFormatAb(empty);
    const row =
      "| current | 0 | 0 | 0 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0 | 0 | 0 | 0 | n/a | 0.0% | n/a | n/a | n/a |";

    expect(report).toContain(row);
    expect(report).toContain(row.replace("| current |", "| html |"));
    expect(report).toContain(
      "二选一胜率（含平局分母，n=0）：current 0 胜 / html 0 胜 / 平 0（平局率 n/a）。",
    );
    expect(report).toContain("- current 胜率 n/a，Wilson 95% CI n/a");
    expect(report).toContain("- html 胜率 n/a，Wilson 95% CI n/a");
    expect(report).toContain(
      "- totalMs 配对差（html − current）：均值 n/a（95% CI n/a），p50 n/a（95% CI n/a），n=0",
    );
    expect(report).toContain("current 每回答 0.00 token，html 0.00 token，差 0.00 token。");
    expect(report).toContain("- 人工复核 κ：n/a（");
    expect(report).toContain(
      "- R1 inconclusive：未满足判定条件：胜率差 CI n/a，readability/richness 最大均值差 0。",
    );
    expect(report).toContain("- R2 same：totalMs p50 差（html − current）= 0 ms，95% CI n/a。");
    expect(report).toContain(
      "- R3 reject_html：不满足采纳前提：硬闸失败率 html 0 vs current 0；claimAccuracy 配对差 n/a，bootstrap 95% CI n/a。",
    );
    expect(report).toContain(
      "- claimAccuracy 配对差（html − current）：n/a，bootstrap 95% CI n/a（n=0）",
    );
  });

  test("有平局时平局率与两臂胜率都按除法算", () => {
    const pairs = runs.current.pairs.map((pair, index) => {
      if (pair.verdict === null) {
        return pair;
      }

      const htmlSide = pair.jiaArm === "html" ? "jia" : "yi";
      const currentSide = htmlSide === "jia" ? "yi" : "jia";
      const winner = (index < 10 ? htmlSide : index < 20 ? currentSide : "tie") as
        "jia" | "yi" | "tie";

      return { ...pair, verdict: { ...pair.verdict, winner } };
    });
    const draft: FormatRuns = {
      current: { ...runs.current, pairs },
      html: { ...runs.html, pairs },
    };
    const conclusions = conclusionsOf(draft);
    const mixed: FormatRuns = {
      current: { ...draft.current, conclusions },
      html: { ...draft.html, conclusions },
    };
    const report = reportOfFormatAb(mixed);

    expect(report).toContain("平 10（平局率 33.3%）");
    expect(report).toContain("- current 胜率 33.3%");
    expect(report).toContain("- html 胜率 33.3%");
  });

  test("有图表声明的轮次：diagramAccuracy 非 null 时表格与报告都算率", () => {
    const withDiagram = (file: FormatRuns["current"]): FormatRuns["current"] => ({
      ...file,
      runs: file.runs.map((turn, index) =>
        index === 0
          ? {
              ...turn,
              diagram: [
                { text: "甲", verdict: "supported" as const },
                { text: "乙", verdict: "unsupported" as const },
              ],
            }
          : turn,
      ),
    });
    const report = reportOfFormatAb({
      current: withDiagram(runs.current),
      html: withDiagram(runs.html),
    });

    expect(report).toContain("| 50.0%（1/2） |");
    expect(report).toContain(
      "- diagramAccuracy（无图记 n/a，不混入均值）：current 50.0%（1/2），html 50.0%（1/2）",
    );
  });

  test("κ 非平凡值：人工分布与评委不同时算出 0.000", () => {
    const withHuman = (file: FormatRuns["current"]): FormatRuns["current"] => ({
      ...file,
      runs: file.runs.map((turn, turnIndex) => ({
        ...turn,
        claims: turn.claims.map((claim, claimIndex) => ({
          ...claim,
          humanVerdict:
            file.format === "current" && turnIndex === 0 && claimIndex === 0
              ? ("unsupported" as const)
              : claim.verdict,
        })),
      })),
    });
    const report = reportOfFormatAb({
      current: withHuman(runs.current),
      html: withHuman(runs.html),
    });

    expect(report).toContain("人工复核 κ：0.000（n=240，抽 20% 声明对照）");
  });
});
