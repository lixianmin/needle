/**
 * `scripts/eval/rubric.ts` 的用例：归一化、同义组、引用解析、五项 rubric 的正反例与退化输入。
 * 全是纯函数，不联网、不读配置。
 */
import { describe, expect, test } from "bun:test";

import { citedIds, DEFAULT_COST_BUDGET, expectsHitRate, normalize, rubricOf } from "./rubric.ts";

const ANSWER_OK = "思考、行动、观察构成核心循环 [u-1]。混合检索结合稠密嵌入与稀疏嵌入 [u-2]。";

describe("normalize / expectsHitRate", () => {
  test("归一化处理大小写、全半角与空白", () => {
    expect(normalize("  ＡＢＣ　１２３  ")).toBe("abc 123");
    expect(normalize("思考  行动\n观察")).toBe("思考行动观察");
  });

  test("同义组用 | 分隔，任一命中即算中", () => {
    const hit = expectsHitRate("模型先推理，再执行工具，最后观察结果", [
      "思考|推理",
      "行动|执行",
      "观察",
    ]);
    expect(hit).toStrictEqual({ hit: 3, total: 3, rate: 1 });

    const partial = expectsHitRate("只有思考", ["思考|推理", "行动|执行"]);
    expect(partial).toStrictEqual({ hit: 1, total: 2, rate: 0.5 });
  });

  test("空 expects 的命中率记 null；空答案不命中", () => {
    expect(expectsHitRate("任意文本", [])).toStrictEqual({ hit: 0, total: 0, rate: null });
    expect(expectsHitRate("", ["思考"])).toStrictEqual({ hit: 0, total: 1, rate: 0 });
  });
});

describe("citedIds", () => {
  test("复用 citation.ts 口径：去重、多个 id 分开写", () => {
    expect(citedIds("第一句 [u-1, u-2]。第二句 [u-1]。")).toStrictEqual(["u-1", "u-2"]);
  });

  test("Markdown 链接 / 页码 / [u-boot] 不是 unit id，被过滤掉", () => {
    const answer = "参考 [文档](https://example.com) 与页码 [1]，另有 [u-boot] 与真实引用 [u-1]。";
    expect(citedIds(answer)).toStrictEqual(["u-1"]);

    const result = rubricOf({
      answer: "这是结论 [文档](https://example.com) 与页码 [1]。",
      expects: ["结论"],
      evidence: ["u-1"],
    });
    expect(result.hallucinated).toStrictEqual([]);
    expect(result.items.find((item) => item.name === "hard-gate")?.pass).toBe(true);
  });
});

describe("rubricOf", () => {
  test("全部达标：五项通过，score=1，硬闸通过", () => {
    const result = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考", "行动", "观察"],
      evidence: ["u-1", "u-2"],
      metrics: { promptTokens: 100, completionTokens: 20 },
    });

    expect(result.items.map((item) => item.name)).toStrictEqual([
      "hard-gate",
      "citation-density",
      "expects-coverage",
      "evidence-utilization",
      "cost",
    ]);
    expect(result.items.every((item) => item.pass)).toBe(true);
    expect(result.pass).toBe(true);
    expect(result.score).toBe(1);
    expect(result.hallucinated).toStrictEqual([]);
  });

  test("硬闸：error / 编造引用 / 格式非法分别失败", () => {
    const withError = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: ["u-1", "u-2"],
      error: "模型超时",
    });
    const hardGateError = withError.items.find((item) => item.name === "hard-gate");
    expect(hardGateError?.pass).toBe(false);
    expect(hardGateError?.reason).toContain("模型超时");
    expect(withError.pass).toBe(false);

    const hallucinated = rubricOf({
      answer: "答案里引了不存在的片段 [u-999]。",
      expects: ["答案"],
      evidence: ["u-1"],
    });
    expect(hallucinated.hallucinated).toStrictEqual(["u-999"]);
    expect(hallucinated.items.find((item) => item.name === "hard-gate")?.pass).toBe(false);
    expect(hallucinated.pass).toBe(false);

    const badFormat = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: ["u-1", "u-2"],
      formatValid: false,
    });
    expect(badFormat.items.find((item) => item.name === "hard-gate")?.pass).toBe(false);
  });

  test("citation-density 低于 0.3 失败", () => {
    const result = rubricOf({
      answer: "第一句没有引用。第二句也没有引用。第三句也没有引用。第四句有引用 [u-1]。",
      expects: ["引用"],
      evidence: ["u-1"],
    });
    const item = result.items.find((row) => row.name === "citation-density");
    expect(item?.pass).toBe(false);
    expect(item?.value).toBeCloseTo(0.25, 5);
  });

  test("citation-density 按引用句数计：单句多 id 不放大占比", () => {
    const result = rubricOf({
      answer: "第一句没有引用。第二句没有引用。第三句也没有引用。第四句有引用 [u-1, u-2, u-3]。",
      expects: ["引用"],
      evidence: ["u-1", "u-2", "u-3"],
    });
    const item = result.items.find((row) => row.name === "citation-density");
    expect(item?.pass).toBe(false);
    expect(item?.value).toBeCloseTo(0.25, 5);
    expect(item?.value).toBeLessThanOrEqual(1);
  });

  test("expects-coverage 低于 0.6 失败", () => {
    const result = rubricOf({
      answer: "回答 [u-1] 只提到一个要点。",
      expects: ["回答", "完全不存在", "也不存在"],
      evidence: ["u-1"],
    });
    const item = result.items.find((row) => row.name === "expects-coverage");
    expect(item?.pass).toBe(false);
    expect(item?.value).toBeCloseTo(1 / 3, 5);
  });

  test("evidence-utilization 低于 0.25 失败", () => {
    const evidence = Array.from({ length: 8 }, (_, index) => `u-${String(index + 1)}`);
    const result = rubricOf({
      answer: "只有一条引用 [u-1]。",
      expects: ["引用"],
      evidence,
    });
    const item = result.items.find((row) => row.name === "evidence-utilization");
    expect(item?.pass).toBe(false);
    expect(item?.value).toBeCloseTo(0.125, 5);
  });

  test("cost 超过预算失败，可按题覆盖预算", () => {
    const over = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: ["u-1", "u-2"],
      metrics: { promptTokens: 9000, completionTokens: 3001 },
    });
    const cost = over.items.find((row) => row.name === "cost");
    expect(cost?.pass).toBe(false);
    expect(cost?.threshold).toBe(DEFAULT_COST_BUDGET);

    const custom = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: ["u-1", "u-2"],
      metrics: { promptTokens: 899, completionTokens: 101 },
      costBudget: 1000,
    });
    expect(custom.items.find((row) => row.name === "cost")?.pass).toBe(true);
  });

  test("mustCite=false：引用密度与利用率不适用，负例无引用通过", () => {
    const result = rubricOf({
      answer: "书中没有提到相关内容，无法回答。",
      expects: ["未提及|没有提到", "无法回答"],
      evidence: [],
      mustCite: false,
      answerable: false,
    });
    const density = result.items.find((item) => item.name === "citation-density");
    const utilization = result.items.find((item) => item.name === "evidence-utilization");
    expect(density?.applicable).toBe(false);
    expect(density?.pass).toBe(true);
    expect(utilization?.applicable).toBe(false);
    expect(utilization?.pass).toBe(true);
    expect(result.applicable).toBe(3);
    expect(result.score).toBe(1);
    expect(result.pass).toBe(true);
  });

  test("mustCite=false 时硬闸仍查 invalidCitations", () => {
    const result = rubricOf({
      answer: "书中没有提及，详见 [u-999]。",
      expects: ["没有提及"],
      evidence: [],
      mustCite: false,
    });
    expect(result.items.find((item) => item.name === "hard-gate")?.pass).toBe(false);
    expect(result.hallucinated).toStrictEqual(["u-999"]);
    expect(result.pass).toBe(false);
  });

  test("标了 goldUnitIds 才追加 retrieval-recall@8 项", () => {
    const result = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: ["u-1", "u-2"],
      goldUnitIds: ["u-1", "gold-x"],
    });
    const recall = result.items.find((row) => row.name === "retrieval-recall@8");
    expect(recall?.pass).toBe(false);
    expect(recall?.value).toBeCloseTo(0.5, 5);
  });

  test("退化输入：空答案 / 无引用 / 无 evidence / 缺 error 信息都不抛错", () => {
    const empty = rubricOf({ answer: "", expects: ["思考"], evidence: [] });
    expect(empty.pass).toBe(false);
    expect(empty.items.find((row) => row.name === "hard-gate")?.reason).toContain("答案为空");

    const noCitation = rubricOf({
      answer: "有内容但是没有任何引用。",
      expects: ["内容"],
      evidence: ["u-1"],
    });
    expect(noCitation.pass).toBe(false);
    expect(noCitation.items.find((row) => row.name === "citation-density")?.reason).toContain(
      "无引用",
    );

    const noEvidence = rubricOf({
      answer: "有引用 [u-1]，但 evidence 为空。",
      expects: ["引用"],
      evidence: [],
    });
    expect(noEvidence.pass).toBe(false);
    expect(noEvidence.items.find((row) => row.name === "evidence-utilization")?.reason).toContain(
      "无 evidence",
    );

    const noErrorField = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: ["u-1", "u-2"],
      metrics: { promptTokens: 10, completionTokens: 5 },
    });
    expect(noErrorField.items.find((row) => row.name === "hard-gate")?.pass).toBe(true);
  });
});

describe("rubric 边界与理由", () => {
  test("error 为空串或纯空白不算 error，硬闸通过且无理由", () => {
    for (const error of ["", "   "]) {
      const result = rubricOf({
        answer: ANSWER_OK,
        expects: ["思考"],
        evidence: ["u-1", "u-2"],
        error,
      });
      const hardGate = result.items.find((item) => item.name === "hard-gate");
      expect(hardGate?.pass).toBe(true);
      expect(hardGate?.reason).toBeUndefined();
    }
  });

  test("硬闸理由逐字：格式 / 多个非法引用 / 多条理由用分号连接", () => {
    const badFormat = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: ["u-1", "u-2"],
      formatValid: false,
    });
    expect(badFormat.items.find((item) => item.name === "hard-gate")?.reason).toBe("格式不合法");

    const twoBad = rubricOf({
      answer: "答案 [u-999, u-998]。",
      expects: ["答案"],
      evidence: ["u-1"],
    });
    expect(twoBad.items.find((item) => item.name === "hard-gate")?.reason).toBe(
      "invalidCitations: u-999, u-998",
    );
    expect(twoBad.hallucinated).toStrictEqual(["u-999", "u-998"]);

    const combined = rubricOf({
      answer: "",
      expects: [],
      evidence: [],
      error: "boom",
      formatValid: false,
    });
    expect(combined.items.find((item) => item.name === "hard-gate")?.reason).toBe(
      "答案为空; error: boom; 格式不合法",
    );
  });

  test("空答案时四项适用项都带「答案为空」理由", () => {
    const empty = rubricOf({ answer: "", expects: ["思考"], evidence: [] });
    for (const name of [
      "hard-gate",
      "citation-density",
      "expects-coverage",
      "evidence-utilization",
      "cost",
    ] as const) {
      expect(empty.items.find((item) => item.name === name)?.reason).toBe("答案为空");
    }
  });

  test("只有引用标记的句子不计入句子数，密度记「无句子可计」", () => {
    const result = rubricOf({
      answer: "[u-1]",
      expects: ["引用"],
      evidence: ["u-1"],
    });
    const density = result.items.find((item) => item.name === "citation-density");
    expect(density?.pass).toBe(false);
    expect(density?.value).toBe(0);
    expect(density?.reason).toBe("无句子可计");
  });

  test("无引用 / 引用不在 evidence / 证据利用率不足各自给准确理由", () => {
    const noCitation = rubricOf({
      answer: "有内容但是没有任何引用。",
      expects: ["内容"],
      evidence: ["u-1"],
    });
    expect(noCitation.items.find((item) => item.name === "citation-density")?.reason).toBe(
      "无引用",
    );
    expect(noCitation.items.find((item) => item.name === "evidence-utilization")?.reason).toBe(
      "无引用",
    );

    const outside = rubricOf({
      answer: "有引用 [u-999]。",
      expects: ["引用"],
      evidence: ["u-1"],
    });
    expect(outside.items.find((item) => item.name === "evidence-utilization")?.reason).toBe(
      "引用不在 evidence 内",
    );

    const lowDensity = rubricOf({
      answer: "第一句没有引用。第二句也没有引用。第三句也没有引用。第四句有引用 [u-1]。",
      expects: ["引用"],
      evidence: ["u-1"],
    });
    expect(lowDensity.items.find((item) => item.name === "citation-density")?.reason).toBe(
      "引用密度不足",
    );

    const evidence = Array.from({ length: 8 }, (_, index) => `u-${String(index + 1)}`);
    const lowUtilization = rubricOf({
      answer: "只有一条引用 [u-1]。",
      expects: ["引用"],
      evidence,
    });
    expect(lowUtilization.items.find((item) => item.name === "evidence-utilization")?.reason).toBe(
      "证据利用率不足",
    );
  });

  test("expects 为空和覆盖率不足给准确理由", () => {
    const noExpects = rubricOf({ answer: ANSWER_OK, evidence: ["u-1", "u-2"] });
    const item = noExpects.items.find((row) => row.name === "expects-coverage");
    expect(item?.pass).toBe(false);
    expect(item?.value).toBeNull();
    expect(item?.reason).toBe("expects 为空（退化输入）");
    expect(noExpects.expectsHitRate).toStrictEqual({ hit: 0, total: 0, rate: null });

    const low = rubricOf({
      answer: "回答 [u-1] 只提到一个要点。",
      expects: ["回答", "完全不存在", "也不存在"],
      evidence: ["u-1"],
    });
    expect(low.items.find((row) => row.name === "expects-coverage")?.reason).toBe(
      "命中率 1/3 低于 0.6",
    );
  });

  test("cost 超预算理由带 token 数与预算", () => {
    const over = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: ["u-1", "u-2"],
      metrics: { promptTokens: 9000, completionTokens: 3001 },
    });
    expect(over.items.find((row) => row.name === "cost")?.reason).toBe("成本 12001 超过预算 12000");
  });

  test("recall@8 只看前 8 条 evidence，0.6 边界通过并给出理由", () => {
    const nine = Array.from({ length: 9 }, (_, index) => `u-${String(index + 1)}`);
    const outsideTop = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: nine,
      goldUnitIds: ["u-9"],
    });
    const recallOutside = outsideTop.items.find((row) => row.name === "retrieval-recall@8");
    expect(recallOutside?.pass).toBe(false);
    expect(recallOutside?.value).toBe(0);
    expect(recallOutside?.reason).toBe("recall@8=0.000 低于 0.6");

    const atBoundary = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: ["u-1", "u-2", "u-3", "u-6"],
      evidenceUnitIds: ["u-1", "u-2", "u-3", "u-6"],
      goldUnitIds: ["u-1", "u-2", "u-3", "u-4", "u-5"],
    });
    const recallBoundary = atBoundary.items.find((row) => row.name === "retrieval-recall@8");
    expect(recallBoundary?.pass).toBe(true);
    expect(recallBoundary?.value).toBeCloseTo(0.6, 5);
    expect(recallBoundary?.reason).toBeUndefined();

    const half = rubricOf({
      answer: ANSWER_OK,
      expects: ["思考"],
      evidence: ["u-1", "u-2"],
      goldUnitIds: ["u-1", "gold-x"],
    });
    expect(half.items.find((row) => row.name === "retrieval-recall@8")?.reason).toBe(
      "recall@8=0.500 低于 0.6",
    );
  });

  test("evidence 支持 Set 与 evidenceUnitIds 两种来源，缺省是空集合", () => {
    const fromSet = rubricOf({
      answer: "引用 [u-1]。",
      expects: ["引用"],
      evidence: new Set(["u-1"]),
      goldUnitIds: ["u-1"],
    });
    expect(fromSet.hallucinated).toStrictEqual([]);
    expect(fromSet.items.find((row) => row.name === "evidence-utilization")?.value).toBeCloseTo(
      1,
      5,
    );
    const recallFromSet = fromSet.items.find((row) => row.name === "retrieval-recall@8");
    expect(recallFromSet?.pass).toBe(true);
    expect(recallFromSet?.value).toBe(1);

    const fromIds = rubricOf({
      answer: "引用 [u-1]。",
      expects: ["引用"],
      evidenceUnitIds: ["u-1"],
    });
    expect(fromIds.hallucinated).toStrictEqual([]);
    expect(fromIds.items.find((row) => row.name === "hard-gate")?.pass).toBe(true);
    expect(fromIds.items.find((row) => row.name === "evidence-utilization")?.value).toBe(1);

    const noEvidence = rubricOf({
      answer: "有内容 [u-1]。",
      expects: ["内容"],
      evidence: undefined,
      evidenceUnitIds: undefined,
    });
    expect(noEvidence.items.find((row) => row.name === "evidence-utilization")?.reason).toBe(
      "无 evidence",
    );
  });

  test("answerable=false 隐含 mustCite=false，两项不适用并写明理由", () => {
    const result = rubricOf({
      answer: "书中未提及。",
      expects: ["未提及"],
      evidence: [],
      answerable: false,
    });
    const density = result.items.find((item) => item.name === "citation-density");
    const utilization = result.items.find((item) => item.name === "evidence-utilization");
    expect(density?.applicable).toBe(false);
    expect(density?.reason).toBe("不适用：mustCite=false");
    expect(utilization?.applicable).toBe(false);
    expect(utilization?.reason).toBe("不适用：mustCite=false");
    expect(result.applicable).toBe(3);
    expect(result.score).toBe(1);
    expect(result.pass).toBe(true);
  });

  test("显式 cited 去重并按 id 形状过滤", () => {
    const result = rubricOf({
      answer: "任意内容。",
      expects: ["内容"],
      evidence: ["u-1"],
      cited: ["u-1", "u-1", "u-boot", "u-999", "u-999"],
    });
    expect(result.hallucinated).toStrictEqual(["u-999"]);
    expect(result.items.find((row) => row.name === "hard-gate")?.reason).toBe(
      "invalidCitations: u-999",
    );
  });

  test("answer 缺失按空串处理", () => {
    const result = rubricOf({
      answer: undefined as unknown as string,
      expects: [],
      evidence: [],
    });
    const hardGate = result.items.find((row) => row.name === "hard-gate");
    expect(hardGate?.pass).toBe(false);
    expect(hardGate?.reason).toBe("答案为空");
  });
});
