import { describe, expect, test } from "bun:test";

import type { LlmClient } from "../../core/llm/client.ts";
import {
  AB_ARMS,
  type BlindBundle,
  blindBundleOf,
  blindOrderOf,
  blindPromptMessagesOf,
  type BlindVerdict,
  judgeBlindOf,
  parseArms,
  parseBlindVerdict,
} from "./benchmark-ab-blind.ts";

const VERDICT: BlindVerdict = {
  sides: {
    jia: { factual: 5, coverage: 4, supported: 5, readability: 4, note: "好" },
    yi: { factual: 3, coverage: 3, supported: 3, readability: 3, note: "" },
    bing: { factual: 4, coverage: 4, supported: 4, readability: 4, note: "中" },
  },
  winner: "jia",
  why: "甲最好",
};

describe("parseArms 原文、去空白与边界", () => {
  test("去空白、忽略空段、保持原序（旧别名归一到规范名）", () => {
    expect(parseArms(" deep1 , shallow2 ")).toStrictEqual(["SAG-1", "shallow-2"]);
    expect(parseArms("deep1,,shallow2,")).toStrictEqual(["SAG-1", "shallow-2"]);
    expect(parseArms("raw1,deep1,shallow2")).toStrictEqual(["bitter-3", "SAG-1", "shallow-2"]);
    expect(parseArms("SAG-1,shallow-2")).toStrictEqual(["SAG-1", "shallow-2"]);
  });

  test("benchmark-ab 单臂验证可显式传 minArms=1", () => {
    expect(parseArms("shallow-2", 1)).toStrictEqual(["shallow-2"]);
    expect(() => parseArms("", 1)).toThrow(
      '--arms 至少要一臂（SAG-1,shallow-2,bitter-3），收到 ""',
    );
  });

  test("四类错误原文逐字", () => {
    expect(() => parseArms("deep1")).toThrow(
      '--arms 至少要两臂（SAG-1,shallow-2,bitter-3），收到 "deep1"',
    );
    expect(() => parseArms("")).toThrow('--arms 至少要两臂（SAG-1,shallow-2,bitter-3），收到 ""');
    expect(() => parseArms("deep1,shallow2,raw1,deep1")).toThrow(
      '--arms 最多 3 臂，收到 "deep1,shallow2,raw1,deep1"',
    );
    expect(() => parseArms("deep1,ghost")).toThrow(
      '--arms 只认 SAG-1 / shallow-2 / bitter-3，收到 "ghost"',
    );
    expect(() => parseArms("deep1,deep1")).toThrow("--arms 有重复臂：SAG-1");
  });
});

describe("blindOrderOf 精确顺序", () => {
  test("同 seed 顺序固定，两臂只取甲乙", () => {
    expect(blindOrderOf(1, "q1", 1, [...AB_ARMS])).toStrictEqual({
      slots: ["jia", "yi", "bing"],
      armBySlot: { jia: "SAG-1", yi: "bitter-3", bing: "shallow-2" },
    });
    expect(blindOrderOf(7, "q1", 1, [...AB_ARMS])).toStrictEqual({
      slots: ["jia", "yi", "bing"],
      armBySlot: { jia: "bitter-3", yi: "shallow-2", bing: "SAG-1" },
    });
    expect(blindOrderOf(7, "q1", 1, ["bitter-3", "SAG-1"])).toStrictEqual({
      slots: ["jia", "yi"],
      armBySlot: { jia: "SAG-1", yi: "bitter-3" },
    });
  });
});

describe("盲评 prompt 全文", () => {
  test("system prompt 逐字（三槽）", () => {
    const bundle: BlindBundle = {
      questionId: "q1",
      round: 1,
      question: "问题一？",
      slots: ["jia", "yi", "bing"],
      sides: {
        jia: { answer: "甲答", citations: [] },
        yi: {
          answer: "乙答",
          citations: [
            { unitId: "u-1", text: "正文一" },
            { unitId: "u-2", text: "正文二" },
          ],
        },
        bing: { answer: "丙答", citations: [{ unitId: "u-3", text: "正文三" }] },
      },
    };
    const messages = blindPromptMessagesOf(bundle);
    expect(messages[0]).toStrictEqual({
      role: "system",
      content: [
        "你是严格的答案评审。只输出一个 JSON 对象，不要 markdown 代码围栏，不要额外解释。",
        "你会看到同一个问题的3份答案，标为「答案甲」「答案乙」「答案丙」，你不知道它们出自哪个系统。",
        "请分别按四个轴各打 1–5 的整数分：",
        "- factual：答案里的断言能否被它引用的段落正文支持；引用撑不住的断言越多，分越低。",
        "- coverage：是否回答了问题的全部要点；只答一半最多 3 分。",
        "- supported：每条引用是否真的支撑它所在的那一句；按「对得上的引用 / 全部引用」的比例给分。",
        "- readability：读完是否愿意继续读下去；结构清楚、重点醒目、不堆成长段，1 = 很难读，5 = 很愿意读完。",
        "5 = 完全站得住 / 要点齐全 / 引用全对得上 / 很愿意读；3 = 一半；1 = 基本没有。没有引用的答案 supported 记 1。",
        '输出 JSON：{"jia":{"factual":1,"coverage":1,"supported":1,"readability":1,"note":"…"},"yi":{"factual":1,"coverage":1,"supported":1,"readability":1,"note":"…"},"bing":{"factual":1,"coverage":1,"supported":1,"readability":1,"note":"…"},"winner":"…","why":"…"}',
        '其中 winner 只能是 "jia" / "yi" / "bing" / "tie" 之一；note 与 why 写简短中文理由。',
      ].join("\n"),
    });
    expect(messages[1]).toStrictEqual({
      role: "user",
      content: [
        "问题：问题一？",
        "",
        "【答案甲】",
        "甲答",
        "",
        "【答案甲引用的段落】",
        "（无引用）",
        "",
        "【答案乙】",
        "乙答",
        "",
        "【答案乙引用的段落】",
        "- u-1：正文一",
        "- u-2：正文二",
        "",
        "【答案丙】",
        "丙答",
        "",
        "【答案丙引用的段落】",
        "- u-3：正文三",
        "",
        "按 system 里的四个轴给这些答案打分，只输出 JSON。",
      ].join("\n"),
    });
  });

  test("blindBundleOf 按槽位映射答案与引用", () => {
    const order = blindOrderOf(1, "q1", 1, [...AB_ARMS]);
    const bundle = blindBundleOf({
      questionId: "q1",
      round: 1,
      question: "问题一？",
      order,
      sidesByArm: {
        "SAG-1": { answer: "深", citations: [] },
        "shallow-2": { answer: "浅", citations: [] },
        "bitter-3": { answer: "原", citations: [] },
      },
    });
    expect(bundle.sides["jia"]).toStrictEqual({ answer: "深", citations: [] });
    expect(bundle.sides["yi"]).toStrictEqual({ answer: "原", citations: [] });
    expect(bundle.sides["bing"]).toStrictEqual({ answer: "浅", citations: [] });
  });
});

describe("parseBlindVerdict 精确校验", () => {
  const raw = {
    jia: { factual: 5, coverage: 4, supported: 5, readability: 4, note: "好" },
    yi: { factual: 3, coverage: 3, supported: 3, readability: 3 },
    bing: { factual: 4, coverage: 4, supported: 4, readability: 4, note: "中" },
    winner: "jia",
    why: "甲最好",
  };

  test("合法输入保留 note / why，tie 也是合法 winner", () => {
    const parsed = parseBlindVerdict(raw, ["jia", "yi", "bing"]);
    expect(parsed.sides["jia"]?.note).toBe("好");
    expect(parsed.sides["yi"]?.note).toBe("");
    expect(parsed.sides["yi"]?.factual).toBe(3);
    expect(parsed.why).toBe("甲最好");
    expect(parseBlindVerdict({ ...raw, winner: "tie" }, ["jia", "yi", "bing"]).winner).toBe("tie");
  });

  test("缺字段 / 非对象 / 分数类型与边界 / winner 校验原文", () => {
    expect(() => parseBlindVerdict(null, ["jia"])).toThrow("评委输出不是 JSON 对象");
    expect(() => parseBlindVerdict([], ["jia"])).toThrow("评委输出不是 JSON 对象");
    expect(() => parseBlindVerdict({ ...raw, jia: "x" }, ["jia", "yi", "bing"])).toThrow(
      "jia 不是对象",
    );
    expect(() =>
      parseBlindVerdict({ ...raw, jia: { ...raw.jia, factual: "5" } }, ["jia", "yi", "bing"]),
    ).toThrow('jia.factual 缺失或不在 1–5："5"');
    expect(() =>
      parseBlindVerdict({ ...raw, jia: { ...raw.jia, factual: 3.5 } }, ["jia", "yi", "bing"]),
    ).toThrow("jia.factual 缺失或不在 1–5：3.5");
    expect(() =>
      parseBlindVerdict({ ...raw, jia: { ...raw.jia, factual: 0 } }, ["jia", "yi", "bing"]),
    ).toThrow("jia.factual 缺失或不在 1–5：0");
    expect(() =>
      parseBlindVerdict({ ...raw, jia: { ...raw.jia, factual: 6 } }, ["jia", "yi", "bing"]),
    ).toThrow("jia.factual 缺失或不在 1–5：6");
    expect(parseBlindVerdict({ ...raw, jia: { ...raw.jia, factual: 1 } }, ["jia"])).toBeTruthy();
    expect(() => parseBlindVerdict({ ...raw, winner: null }, ["jia", "yi", "bing"])).toThrow(
      "winner 只能是 jia / yi / bing / tie：null",
    );
    expect(() => parseBlindVerdict({ ...raw, winner: "me" }, ["jia", "yi", "bing"])).toThrow(
      'winner 只能是 jia / yi / bing / tie："me"',
    );
    const noWhy = parseBlindVerdict({ ...raw, why: 7 }, ["jia", "yi", "bing"]);
    expect(noWhy.why).toBe("");
    const noNote = parseBlindVerdict(
      { ...raw, jia: { factual: 1, coverage: 1, supported: 1, readability: 1, note: 9 } },
      ["jia"],
    );
    expect(noNote.sides["jia"]?.note).toBe("");
  });
});

describe("judgeBlindOf 请求与失败回执", () => {
  test("complete 收到精确 options，异常折成 verdict null", async () => {
    const bundle: BlindBundle = {
      questionId: "q1",
      round: 2,
      question: "问题一？",
      slots: ["jia", "yi"],
      sides: {
        jia: { answer: "甲答", citations: [] },
        yi: { answer: "乙答", citations: [] },
      },
    };
    const requests: unknown[] = [];
    const llm = {
      complete: async (request: unknown) => {
        requests.push(request);
        return {
          json: {
            jia: VERDICT.sides["jia"],
            yi: VERDICT.sides["yi"],
            winner: "tie",
            why: "平",
          },
          usage: { prompt_tokens: 1, completion_tokens: 2, reasoning_tokens: 3 },
          model: "m",
        };
      },
    } as unknown as LlmClient;
    const ok = await judgeBlindOf(llm, bundle);
    expect(ok.verdict?.winner).toBe("tie");
    expect(requests[0]).toStrictEqual({
      messages: blindPromptMessagesOf(bundle),
      json: true,
      requestId: "benchmark-ab-blind-q1-2",
    });

    const failed = await judgeBlindOf(
      {
        complete: async () => {
          throw "boom";
        },
      } as unknown as LlmClient,
      bundle,
    );
    expect(failed).toStrictEqual({
      verdict: null,
      error: "boom",
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
    });
  });
});
