/**
 * `external-annotation.ts` 的用例：prompt 组装、JSON 校验、失败折成判废、采纳率与噪声率算式。
 * 全部是纯函数与假客户端：不碰库、不联网。
 */
import { describe, expect, test } from "bun:test";

import type { LlmClient, LlmResult } from "../../core/llm/client.ts";
import {
  adoptionOf,
  ANNOTATE_SYSTEM,
  annotateMessagesOf,
  annotateOf,
  labeledOf,
  noiseRateOf,
  parseTally,
} from "./external-annotation.ts";

/** 假客户端：固定返回 `json`，记下每次请求的 requestId。 */
function fakeLlm(json: unknown, seen: string[] = []): LlmClient {
  return {
    complete: (request): Promise<LlmResult> => {
      seen.push(request.requestId ?? "");
      if (request.json !== true) {
        throw new Error("标注必须走 JSON 模式");
      }

      return Promise.resolve({
        json,
        usage: { prompt_tokens: 7, completion_tokens: 3, reasoning_tokens: 0 },
        model: "fake",
      });
    },
  };
}

const INPUT = {
  question: "问题一？",
  answer: "答案第一句 [u-1]。答案第二句。",
  citations: [{ unitId: "u-1", text: "书内正文" }],
};

describe("annotateMessagesOf", () => {
  test("system 是口径，user 带问题、答案与引用正文", () => {
    const messages = annotateMessagesOf(INPUT);

    expect(messages[0]).toStrictEqual({ role: "system", content: ANNOTATE_SYSTEM });
    const user = messages[1]?.content ?? "";

    expect(user).toContain("问题：问题一？");
    expect(user).toContain("答案第一句 [u-1]。答案第二句。");
    expect(user).toContain("- u-1：书内正文");
    expect(ANNOTATE_SYSTEM).toContain('{"book":0,"external":0,"other":0,"noise":0}');
  });

  test("没有引用时明说，不留空白", () => {
    const user = annotateMessagesOf({ ...INPUT, citations: [] })[1]?.content ?? "";

    expect(user).toContain("（这份答案没有引用任何书内段落）");
  });
});

describe("parseTally", () => {
  test("四个键齐全的非负整数照收", () => {
    expect(parseTally({ book: 3, external: 2, other: 1, noise: 1 })).toStrictEqual({
      book: 3,
      external: 2,
      other: 1,
      noise: 1,
    });
  });

  test("缺键 / 非整数 / 负数 / 非对象都抛", () => {
    expect(() => parseTally({ book: 1, external: 1, other: 1 })).toThrow(/noise/);
    expect(() => parseTally({ book: 1.5, external: 1, other: 1, noise: 0 })).toThrow(/book/);
    expect(() => parseTally({ book: -1, external: 1, other: 1, noise: 0 })).toThrow(/book/);
    expect(() => parseTally([1, 2, 3, 4])).toThrow(/不是 JSON 对象/);
  });

  test("噪声不能超过外部句数", () => {
    expect(() => parseTally({ book: 0, external: 1, other: 0, noise: 2 })).toThrow(/不能超过/);
  });
});

describe("annotateOf", () => {
  test("成功：回 tally 与用量，requestId 原样透传", async () => {
    const seen: string[] = [];
    const result = await annotateOf(
      fakeLlm({ book: 2, external: 1, other: 0, noise: 0 }, seen),
      INPUT,
      "forced-search-annotate-Q01-1",
    );

    expect(result).toStrictEqual({
      tally: { book: 2, external: 1, other: 0, noise: 0 },
      promptTokens: 7,
      completionTokens: 3,
    });
    expect(seen).toStrictEqual(["forced-search-annotate-Q01-1"]);
  });

  test("失败折成判废：不抛，记 error，用量归零", async () => {
    const result = await annotateOf(fakeLlm({ book: 1 }), INPUT, "x");

    expect(result.tally).toBeNull();
    expect(result.error).toContain("external");
    expect(result.promptTokens).toBe(0);
    expect(result.completionTokens).toBe(0);
  });

  test("客户端抛错也折成判废", async () => {
    const llm: LlmClient = {
      complete: () => Promise.reject(new Error("网关 500")),
    };

    expect((await annotateOf(llm, INPUT, "x")).error).toBe("网关 500");
  });
});

describe("adoptionOf / noiseRateOf", () => {
  test("采纳率按有分档的句子算，噪声率按外部句算", () => {
    const tally = { book: 3, external: 1, other: 0, noise: 1 };

    expect(labeledOf(tally)).toBe(4);
    expect(adoptionOf(tally)).toBe(0.25);
    expect(noiseRateOf(tally)).toBe(1);
  });

  test("分母为 0 时回 null，不打 NaN", () => {
    const empty = { book: 0, external: 0, other: 0, noise: 0 };

    expect(adoptionOf(empty)).toBeNull();
    expect(noiseRateOf(empty)).toBeNull();
  });
});
