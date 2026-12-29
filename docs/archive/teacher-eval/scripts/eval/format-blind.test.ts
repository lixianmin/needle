/**
 * 盲评扩展单测（spec 12-16T11-45 任务 1.4）：五轴盲评 prompt / 校验、声明核验解析与准确率。
 */
import { describe, expect, test } from "bun:test";

import {
  type LlmClient,
  type LlmRequest,
  type LlmResult,
  textOfContent,
} from "../../core/llm/client.ts";
import {
  claimAccuracyOf,
  claimMessagesOf,
  compactBundleOf,
  diagramAccuracyOf,
  FORMAT_JUDGE_AXES,
  type FormatBlindBundle,
  formatJudgeMessagesOf,
  judgeFormatPairOf,
  parseClaimVerification,
  parseFormatVerdict,
  probeVisionSupportOf,
  verifyClaimsOf,
} from "./format-blind.ts";
import type { RenderStructure } from "./format-render.ts";
import type { CitationExcerpt } from "./quality-blind.ts";

const CITATIONS: readonly CitationExcerpt[] = [{ unitId: "u-1", text: "窗口决定检索量。" }];

const STRUCTURE: RenderStructure = {
  headings: 0,
  lists: 0,
  tables: 0,
  figures: 0,
  interactiveControls: 0,
  visibleChars: 3,
};

const BUNDLE: FormatBlindBundle = {
  questionId: "Q01",
  round: 1,
  question: "窗口与检索？",
  jia: { visibleText: "甲答。", structure: STRUCTURE, citations: CITATIONS },
  yi: { visibleText: "乙答。", structure: STRUCTURE, citations: CITATIONS },
};

const VERDICT_RAW = {
  jia: {
    factual: 4,
    coverage: 4,
    supported: 4,
    readability: 5,
    richness: 4,
    note: "甲清楚",
  },
  yi: {
    factual: 3,
    coverage: 3,
    supported: 3,
    readability: 3,
    richness: 3,
    note: "乙普通",
  },
  winner: "jia",
  why: "甲更好读",
};

function fakeClient(json: unknown, error?: string): LlmClient {
  return {
    async complete(_request: LlmRequest): Promise<LlmResult> {
      if (error !== undefined) {
        throw new Error(error);
      }

      return {
        json,
        usage: { prompt_tokens: 11, completion_tokens: 7, reasoning_tokens: 0 },
        model: "fake",
      };
    },
  };
}

describe("formatJudgeMessagesOf / parseFormatVerdict", () => {
  test("prompt 给出五轴判据，材料只写甲 / 乙且带引用正文", () => {
    const messages = formatJudgeMessagesOf(BUNDLE);
    const system = textOfContent(messages[0]?.content ?? "");
    const user = textOfContent(messages[1]?.content ?? "");

    expect(messages.map((message) => message.role)).toStrictEqual(["system", "user"]);
    for (const axis of FORMAT_JUDGE_AXES) {
      expect({ axis, present: system.includes(axis) }).toStrictEqual({ axis, present: true });
    }

    expect(system).toContain("readability");
    expect(system).toContain("richness");
    expect(system).toContain("只输出一个 JSON");
    expect(user).toContain("【答案甲（渲染后可见文本）】");
    expect(user).toContain("【答案乙（渲染后可见文本）】");
    expect(user).toContain("u-1：窗口决定检索量。");
    expect(user).not.toContain("current");
    expect(user).not.toContain("html");
  });

  test("盲评 prompt 全文：多段引用逐行拼接；无引用写（无引用）", () => {
    const citations: readonly CitationExcerpt[] = [
      { unitId: "u-1", text: "正文一" },
      { unitId: "u-2", text: "正文二" },
    ];
    const bundle: FormatBlindBundle = {
      ...BUNDLE,
      jia: { visibleText: "甲答。", structure: STRUCTURE, citations },
      yi: { visibleText: "乙答。", structure: STRUCTURE, citations },
    };
    const messages = formatJudgeMessagesOf(bundle);

    expect(messages[1]?.content).toBe(
      [
        `问题：${bundle.question}`,
        "",
        "【答案甲（渲染后可见文本）】",
        "甲答。",
        "",
        "【答案甲结构摘要】",
        "标题 0 · 列表 0 · 表格 0 · 图 0 · 交互控件 0 · 可见字数 3",
        "",
        "【答案甲引用的段落】",
        "- u-1：正文一\n- u-2：正文二",
        "",
        "【答案乙（渲染后可见文本）】",
        "乙答。",
        "",
        "【答案乙结构摘要】",
        "标题 0 · 列表 0 · 表格 0 · 图 0 · 交互控件 0 · 可见字数 3",
        "",
        "【答案乙引用的段落】",
        "- u-1：正文一\n- u-2：正文二",
        "",
        "按 system 里的五轴给两份答案打分，只输出 JSON。",
      ].join("\n"),
    );

    const noCitations = formatJudgeMessagesOf({
      ...BUNDLE,
      jia: { visibleText: "甲答。", structure: STRUCTURE, citations: [] },
    });

    expect(noCitations[1]?.content).toContain("【答案甲引用的段落】\n（无引用）");
  });

  test("可见文本盲评路径不含 HTML 源码；截图只在 includeImages 时作为 image_url 发送", () => {
    const bundle: FormatBlindBundle = {
      questionId: "Q01",
      round: 1,
      question: "窗口与检索？",
      jia: {
        visibleText: "甲答。",
        structure: { ...STRUCTURE, headings: 1, lists: 2, visibleChars: 3 },
        citations: CITATIONS,
        screenshotPngBase64: "QUJD",
        screenshotFile: "bundle-Q01-1-jia.png",
      },
      yi: { visibleText: "乙答。", structure: STRUCTURE, citations: CITATIONS },
    };
    const plain = formatJudgeMessagesOf(bundle);
    const plainText = textOfContent(plain[1]?.content ?? "");
    const withImages = formatJudgeMessagesOf(bundle, { includeImages: true });
    const parts = withImages[1]?.content;

    expect(plainText).toContain("甲答。");
    expect(plainText).toContain("标题 1 · 列表 2 · 表格 0 · 图 0 · 交互控件 0 · 可见字数 3");
    expect(plainText).not.toContain("<p>");
    expect(plainText).not.toContain("<section");
    expect(plainText).not.toContain("<script");
    expect(plainText).not.toContain("current");
    expect(plainText).not.toContain("html");
    expect(Array.isArray(parts)).toBe(true);
    expect(parts as readonly { type: string; image_url?: { url: string } }[]).toContainEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,QUJD" },
    });
    expect(textOfContent(parts ?? "")).toContain("【答案甲渲染截图】");
    expect(JSON.stringify(compactBundleOf(bundle))).not.toContain("QUJD");
    expect(JSON.stringify(compactBundleOf(bundle))).toContain("bundle-Q01-1-jia.png");
    const noImages = formatJudgeMessagesOf(bundle, { includeImages: false });
    expect(typeof noImages[1]?.content).toBe("string");
  });

  test("解析合法 JSON 的五轴与 winner", () => {
    expect(parseFormatVerdict(VERDICT_RAW)).toStrictEqual({
      jia: {
        factual: 4,
        coverage: 4,
        supported: 4,
        readability: 5,
        richness: 4,
        note: "甲清楚",
      },
      yi: { factual: 3, coverage: 3, supported: 3, readability: 3, richness: 3, note: "乙普通" },
      winner: "jia",
      why: "甲更好读",
    });
  });

  test("缺轴 / 越界 / winner 认不出都抛", () => {
    const missing = {
      ...VERDICT_RAW,
      yi: { factual: 3, coverage: 3, supported: 3, readability: 3 },
    };
    expect(() => parseFormatVerdict(missing)).toThrow(/richness/);
    expect(() =>
      parseFormatVerdict({ ...VERDICT_RAW, jia: { ...VERDICT_RAW.jia, factual: 6 } }),
    ).toThrow(/1–5/);
    expect(() =>
      parseFormatVerdict({ ...VERDICT_RAW, jia: { ...VERDICT_RAW.jia, factual: 0 } }),
    ).toThrow(/1–5/);
    expect(() =>
      parseFormatVerdict({ ...VERDICT_RAW, jia: { ...VERDICT_RAW.jia, factual: 2.5 } }),
    ).toThrow(/1–5/);
    expect(() => parseFormatVerdict({ ...VERDICT_RAW, winner: "draw" })).toThrow(/winner/);
    expect(() => parseFormatVerdict({ ...VERDICT_RAW, winner: "" })).toThrow(/winner/);
    expect(() => parseFormatVerdict("not object")).toThrow(/JSON 对象/);
    expect(() => parseFormatVerdict({ ...VERDICT_RAW, jia: "坏" })).toThrow(/jia 不是对象/);
  });

  test("边界分 1 合法；winner yi / tie 合法；缺省 note / why 回空串", () => {
    const low = parseFormatVerdict({
      ...VERDICT_RAW,
      jia: { ...VERDICT_RAW.jia, factual: 1, note: 42 },
      why: 42,
    });

    expect(low.jia.factual).toBe(1);
    expect(low.jia.note).toBe("");
    expect(low.why).toBe("");
    expect(parseFormatVerdict({ ...VERDICT_RAW, winner: "yi" }).winner).toBe("yi");
    expect(parseFormatVerdict({ ...VERDICT_RAW, winner: "tie" }).winner).toBe("tie");
  });

  test("错误文案带侧名 jia / yi 的轴路径", () => {
    expect(() =>
      parseFormatVerdict({ ...VERDICT_RAW, jia: { ...VERDICT_RAW.jia, factual: undefined } }),
    ).toThrow(/jia\.factual/);
    expect(() =>
      parseFormatVerdict({ ...VERDICT_RAW, yi: { ...VERDICT_RAW.yi, factual: undefined } }),
    ).toThrow(/yi\.factual/);
  });

  test("judgeFormatPairOf：发出完整请求，成功带用量；失败折成 verdict null 不抛", async () => {
    const seen: LlmRequest[] = [];
    const capturing: LlmClient = {
      async complete(request: LlmRequest): Promise<LlmResult> {
        seen.push(request);

        return {
          json: VERDICT_RAW,
          usage: { prompt_tokens: 11, completion_tokens: 7, reasoning_tokens: 0 },
          model: "fake",
        };
      },
    };
    const ok = await judgeFormatPairOf(capturing, BUNDLE);

    expect(seen).toHaveLength(1);
    expect(seen[0]?.json).toBe(true);
    expect(seen[0]?.requestId).toBe("format-blind-Q01-1");
    expect(seen[0]?.messages).toStrictEqual(formatJudgeMessagesOf(BUNDLE));
    expect(ok.verdict?.jia.readability).toBe(5);
    expect(ok.promptTokens).toBe(11);
    expect(ok.completionTokens).toBe(7);

    const bad = await judgeFormatPairOf(fakeClient(null, "网络失败"), BUNDLE);

    expect(bad.verdict).toBeNull();
    expect(bad.error).toContain("网络失败");
    expect(bad.promptTokens).toBe(0);
  });
});

describe("probeVisionSupportOf", () => {
  test("带 image_url 请求成功即支持；抛错回 false", async () => {
    const seen: LlmRequest[] = [];
    const capturing: LlmClient = {
      complete(request: LlmRequest): Promise<LlmResult> {
        seen.push(request);

        return Promise.resolve({
          json: { ok: true },
          usage: { prompt_tokens: 1, completion_tokens: 1, reasoning_tokens: 0 },
          model: "fake",
        });
      },
    };

    expect(await probeVisionSupportOf(capturing)).toBe(true);
    expect(seen[0]?.requestId).toBe("format-vision-probe");
    expect(seen[0]?.json).toBe(true);
    const content = seen[0]?.messages[1]?.content;
    expect(Array.isArray(content)).toBe(true);
    expect(content as readonly { type: string; image_url?: { url: string } }[]).toContainEqual({
      type: "image_url",
      image_url: { url: expect.stringContaining("data:image/png;base64,") },
    });
    expect(await probeVisionSupportOf(fakeClient(null, "不支持图片"))).toBe(false);
  });
});

describe("声明核验", () => {
  const RAW = {
    claims: [
      { text: "窗口决定检索量", unitId: "u-1", verdict: "supported" },
      { text: "检索更快", unitId: null, verdict: "unsupported" },
      { text: "窗口越大越差", unitId: "u-1", verdict: "contradicted" },
    ],
    diagram: [{ text: "节点 A 指向 B", unitId: "u-1", verdict: "supported" }],
  };

  test("prompt 要求抽原子声明并给出三种 verdict；图表单独列", () => {
    const citations: readonly CitationExcerpt[] = [
      { unitId: "u-1", text: "正文一" },
      { unitId: "u-2", text: "正文二" },
    ];
    const messages = claimMessagesOf("答案正文 [u-1]", citations);
    const system = textOfContent(messages[0]?.content ?? "");

    expect(messages.map((message) => message.role)).toStrictEqual(["system", "user"]);
    expect(messages[1]?.content).toBe(
      [
        "【答案】",
        "答案正文 [u-1]",
        "",
        "【答案引用的段落】",
        "- u-1：正文一\n- u-2：正文二",
        "",
        "按 system 里的规则抽取并核验，只输出 JSON。",
      ].join("\n"),
    );
    for (const anchor of ["supported", "unsupported", "contradicted", '"diagram"']) {
      expect({ anchor, present: system.includes(anchor) }).toStrictEqual({ anchor, present: true });
    }

    const empty = claimMessagesOf("答案正文", []);

    expect(empty[1]?.content).toContain("【答案引用的段落】\n（无引用）");
  });

  test("解析声明与图表；diagram 缺省按 null", () => {
    const parsed = parseClaimVerification(RAW);

    expect(parsed.claims).toHaveLength(3);
    expect(parsed.claims[0]).toStrictEqual({
      text: "窗口决定检索量",
      unitId: "u-1",
      verdict: "supported",
    });
    expect(parsed.claims[1]).toStrictEqual({ text: "检索更快", verdict: "unsupported" });
    expect(parsed.diagram).toHaveLength(1);
    expect(parseClaimVerification({ claims: [] }).diagram).toBeNull();
    expect(parseClaimVerification({ claims: [], diagram: null }).diagram).toBeNull();
    expect(
      parseClaimVerification({ claims: [{ text: "甲", unitId: "", verdict: "supported" }] })
        .claims[0],
    ).toStrictEqual({ text: "甲", verdict: "supported" });
  });

  test("非法输入抛错", () => {
    expect(() => parseClaimVerification({})).toThrow(/claims/);
    expect(() => parseClaimVerification({ claims: ["坏"] })).toThrow(/claims\[0\].*不是对象/);
    expect(() => parseClaimVerification({ claims: [{ text: "", verdict: "supported" }] })).toThrow(
      /text 缺失/,
    );
    expect(() => parseClaimVerification({ claims: [{ text: 42, verdict: "supported" }] })).toThrow(
      /text 缺失/,
    );
    expect(() =>
      parseClaimVerification({ claims: [{ text: "   ", verdict: "supported" }] }),
    ).toThrow(/text 缺失/);
    expect(() => parseClaimVerification({ claims: [{ text: "x", verdict: "maybe" }] })).toThrow(
      /verdict/,
    );
    expect(() => parseClaimVerification({ claims: [], diagram: "no" })).toThrow(/diagram/);
    expect(() => parseClaimVerification(null)).toThrow(/JSON 对象/);
  });

  test("claimAccuracy = supported / 全部声明；diagramAccuracy 无图 n/a", () => {
    const parsed = parseClaimVerification(RAW);

    expect(claimAccuracyOf(parsed.claims)).toBeCloseTo(1 / 3, 6);
    expect(claimAccuracyOf([])).toBeNull();
    expect(diagramAccuracyOf(parsed.diagram)).toBe(1);
    expect(diagramAccuracyOf(null)).toBeNull();
    expect(diagramAccuracyOf([])).toBeNull();
    expect(
      diagramAccuracyOf([
        { text: "甲", verdict: "supported" },
        { text: "乙", verdict: "unsupported" },
      ]),
    ).toBe(0.5);
  });

  test("verifyClaimsOf：发出完整请求并带用量；JSON 非法折成 verification null", async () => {
    const seen: LlmRequest[] = [];
    const capturing: LlmClient = {
      async complete(request: LlmRequest): Promise<LlmResult> {
        seen.push(request);

        return {
          json: RAW,
          usage: { prompt_tokens: 11, completion_tokens: 7, reasoning_tokens: 0 },
          model: "fake",
        };
      },
    };
    const ok = await verifyClaimsOf(capturing, {
      answer: "答案",
      citations: CITATIONS,
      requestId: "r1",
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.json).toBe(true);
    expect(seen[0]?.requestId).toBe("r1");
    expect(seen[0]?.messages).toStrictEqual(claimMessagesOf("答案", CITATIONS));
    expect(ok.verification?.claims).toHaveLength(3);
    expect(ok.promptTokens).toBe(11);

    const bad = await verifyClaimsOf(fakeClient({ claims: "坏" }), {
      answer: "答案",
      citations: CITATIONS,
      requestId: "r2",
    });

    expect(bad.verification).toBeNull();
    expect(bad.error).toContain("claims");
  });
});
