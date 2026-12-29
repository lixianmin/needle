/**
 * 公开集标准指标的离线单测：官方归一化 / 切分 / 规则评分器与按臂汇总，全部是纯函数。
 */
import { describe, expect, test } from "bun:test";

import {
  anlsOf,
  cmrcAnswerScoreOf,
  cmrcNormalizeForEm,
  cmrcSegment,
  dureaderAnswerScoreOf,
  dureaderNormalize,
  dureaderTokensOf,
  extractMmlongAnswer,
  extractShortAnswer,
  hotpotAnswerScoreOf,
  hotpotNormalize,
  isFloatEqual,
  mmlongCleanString,
  mmlongGeneralizedScoresOf,
  mmlongScoreOf,
  standardScoresOf,
  supportScoreOf,
} from "./standard-metrics.ts";

describe("extractShortAnswer 固定取首行规则", () => {
  test("去引用与 Markdown 标记、跳过非正文行并剥结论前缀", () => {
    expect(
      extractShortAnswer(
        ":::tiers\nhigh | x\n:::\n\n### 依据\n\n**结论：** 舜天是琉球国舜天王朝的建立者 [01MAH50Y7QFRHRADGK0FPMR072]。",
      ),
    ).toBe("舜天是琉球国舜天王朝的建立者 。");
    expect(extractShortAnswer("\n\n| A | B |\n| --- | --- |\n\nAnswer: 42\nmore")).toBe("42");
    expect(extractShortAnswer("---\n**The Marshall Mathers LP 2**")).toBe(
      "The Marshall Mathers LP 2",
    );
    expect(extractShortAnswer("## Answer: The body shows **2** figures")).toBe(
      "The body shows 2 figures",
    );
    expect(extractShortAnswer("### 结论： 舜天是琉球国舜天王朝的建立者。")).toBe(
      "舜天是琉球国舜天王朝的建立者。",
    );
    expect(extractShortAnswer("### 答案\n**42**")).toBe("42");
  });

  test("MMLong Int/Float 从首行抽首个数字或百分数", () => {
    expect(extractMmlongAnswer("**13 market names** are listed", "Int")).toBe("13");
    expect(extractMmlongAnswer("**结论：** 27.2% 受访者", "Float")).toBe("27.2%");
    expect(extractMmlongAnswer("Alpha, Beta", "List")).toBe("Alpha, Beta");
    expect(extractMmlongAnswer("no digits here", "Int")).toBe("no digits here");
  });

  test("空回答或只有非正文行时返回空串", () => {
    expect(extractShortAnswer("")).toBe("");
    expect(extractShortAnswer(":::tiers\nlow | x\n:::")).toBe("");
    expect(extractShortAnswer("| only | table |")).toBe("");
  });
});

describe("HotpotQA 官方答案与 supporting-fact 指标", () => {
  test("官方 normalize 去 ASCII 标点、剥冠词、压空白", () => {
    expect(hotpotNormalize("The Beatles!")).toBe("beatles");
    expect(hotpotNormalize("The (Quick) Fox")).toBe("quick fox");
    expect(hotpotNormalize("foo-bar")).toBe("foobar");
    expect(hotpotNormalize("  A   B  ")).toBe("b");
  });

  test("答案 EM/F1 与 yes/no/noanswer 特例", () => {
    expect(hotpotAnswerScoreOf("Ada in Paris", "Ada in Paris")).toStrictEqual({ em: 1, f1: 1 });
    const partial = hotpotAnswerScoreOf("Ada Paris", "Ada in Paris");
    expect(partial.em).toBe(0);
    expect(partial.f1).toBeCloseTo(0.8);
    expect(hotpotAnswerScoreOf("yes", "yes")).toStrictEqual({ em: 1, f1: 1 });
    expect(hotpotAnswerScoreOf("yes", "no")).toStrictEqual({ em: 0, f1: 0 });
    expect(hotpotAnswerScoreOf("no", "noanswer")).toStrictEqual({ em: 0, f1: 0 });
    expect(hotpotAnswerScoreOf("no", "Ada")).toStrictEqual({ em: 0, f1: 0 });
    expect(hotpotAnswerScoreOf("", "")).toStrictEqual({ em: 1, f1: 0 });
    expect(hotpotAnswerScoreOf("Ada", "")).toStrictEqual({ em: 0, f1: 0 });
  });

  test("supporting-fact 集合 EM/F1", () => {
    const partial = supportScoreOf(["u1"], ["u1", "u2"]);
    expect(partial.em).toBe(0);
    expect(partial.precision).toBe(1);
    expect(partial.recall).toBe(0.5);
    expect(partial.f1).toBeCloseTo(2 / 3);

    const balanced = supportScoreOf(["u1", "u3"], ["u1", "u2"]);
    expect(balanced).toStrictEqual({ em: 0, f1: 0.5, precision: 0.5, recall: 0.5 });
    expect(supportScoreOf([], ["u1"])).toStrictEqual({ em: 0, f1: 0, precision: 0, recall: 0 });
    expect(supportScoreOf([], [])).toStrictEqual({ em: 1, f1: 0, precision: 0, recall: 0 });
  });
});

describe("CMRC2018 官方混合切分与 LCS 指标", () => {
  test("去标点归一化与汉字逐字 + 英文词切分", () => {
    expect(cmrcNormalizeForEm("《甲乙-丙》！")).toBe("甲乙丙");
    expect(cmrcNormalizeForEm("甲——乙〈丙〉〖丁〗‘戊’—己")).toBe("甲乙丙丁戊己");
    expect(cmrcSegment("甲乙 abc def")).toStrictEqual(["甲", "乙", "abc", "def"]);
    expect(cmrcSegment("《甲》：A1 B2！")).toStrictEqual(["甲", "a1", "b2"]);
    expect(cmrcSegment("甲——乙〈丙〉")).toStrictEqual(["甲", "乙", "丙"]);
  });

  test("EM 任一 gold 命中；F1 按 LCS 而非词袋", () => {
    expect(cmrcAnswerScoreOf("《甲乙》！", ["甲乙"])).toStrictEqual({ em: 1, f1: 1 });
    const reversed = cmrcAnswerScoreOf("乙甲", ["甲乙"]);
    expect(reversed.em).toBe(0);
    expect(reversed.f1).toBeCloseTo(0.5);
    const partial = cmrcAnswerScoreOf("甲丙", ["甲乙丙"]);
    expect(partial.em).toBe(0);
    expect(partial.f1).toBeCloseTo(0.8);
    expect(cmrcAnswerScoreOf("abc", ["乙甲", "abc"])).toStrictEqual({ em: 1, f1: 1 });
    expect(cmrcAnswerScoreOf("any", [])).toStrictEqual({ em: 0, f1: 0 });
    expect(cmrcAnswerScoreOf("", ["甲乙"])).toStrictEqual({ em: 0, f1: 0 });
  });
});

describe("DuReader_robust 官方字符级指标", () => {
  test("去标点归一化与汉字/连续非汉字切分", () => {
    expect(dureaderNormalize("甲乙：丙丁！|“戊”")).toBe("甲乙丙丁戊");
    expect(dureaderTokensOf("甲=乙丙")).toStrictEqual(["甲", "=", "乙", "丙"]);
    expect(dureaderTokensOf("Hello 世界 world")).toStrictEqual(["hello ", "世", "界", " world"]);
  });

  test("多 gold EM 与 LCS F1", () => {
    expect(dureaderAnswerScoreOf("甲乙丙", ["甲乙丙"])).toStrictEqual({ em: 1, f1: 1 });
    const partial = dureaderAnswerScoreOf("甲丙", ["甲乙丙"]);
    expect(partial.em).toBe(0);
    expect(partial.f1).toBeCloseTo(0.8);
    expect(dureaderAnswerScoreOf("abc", ["x", "abc"])).toStrictEqual({ em: 1, f1: 1 });
    expect(dureaderAnswerScoreOf("anything", [])).toStrictEqual({ em: 0, f1: 0 });
    expect(dureaderAnswerScoreOf("", ["甲"])).toStrictEqual({ em: 0, f1: 0 });
  });
});

describe("MMLongBench-Doc 官方规则评分器", () => {
  test("ANLS 与字符串清洗", () => {
    expect(anlsOf("abc", "abc")).toBe(1);
    expect(anlsOf("abc", "abd")).toBeCloseTo(2 / 3);
    expect(anlsOf("abc", "xyz")).toBe(0);
    expect(anlsOf("abc", "axc", 0.9)).toBe(0);
    expect(anlsOf("", "")).toBe(1);
    expect(mmlongCleanString("  $12.5% (approx)  ")).toBe("12.5");
    expect(mmlongCleanString("'Quoted'")).toBe("quoted");
  });

  test("Int / Float 规则与百分比容差", () => {
    expect(mmlongScoreOf("2", "2", "Int")).toBe(1);
    expect(mmlongScoreOf("2.9", "2", "Int")).toBe(1);
    expect(mmlongScoreOf("abc", "2", "Int")).toBe(0);
    expect(mmlongScoreOf("29%", "29%", "Float")).toBe(1);
    expect(mmlongScoreOf("0.29", "29%", "Float")).toBe(1);
    expect(mmlongScoreOf("1.86", "1.85", "Float")).toBe(1);
    expect(mmlongScoreOf("1.95", "1.85", "Float")).toBe(0);
    expect(mmlongScoreOf("abc", "1.85", "Float")).toBe(0);
    expect(isFloatEqual(1.23, 1.23, false, false)).toBe(true);
    expect(isFloatEqual(1.234, 1.23, false, false)).toBe(true);
    expect(isFloatEqual(1.24, 1.23, false, false)).toBe(false);
    expect(isFloatEqual(Number.NaN, 1)).toBe(false);
  });

  test("Str 精确类型走字符串相等，其余走 ANLS", () => {
    expect(mmlongScoreOf("2020-01-02", "2020-01-02", "Str")).toBe(1);
    expect(mmlongScoreOf("2020/01/02", "2020-01-02", "Str")).toBe(0);
    expect(mmlongScoreOf("https://a.com", "https://b.com", "Str")).toBe(0);
    expect(mmlongScoreOf("abcdeg", "abcdef", "Str")).toBeCloseTo(5 / 6);
    expect(mmlongScoreOf("zzzzzz", "abcdef", "Str")).toBe(0);
  });

  test("List 排序、长度与逐项最低分", () => {
    expect(mmlongScoreOf("Bengio, Hinton, LeCun", ["LeCun", "Bengio", "Hinton"], "List")).toBe(1);
    expect(mmlongScoreOf("Bengio, Hinton", ["LeCun", "Bengio", "Hinton"], "List")).toBe(0);
    expect(mmlongScoreOf("3, 2", ["2", "3"], "List")).toBe(1);
    expect(mmlongScoreOf("3, 4", ["2", "3"], "List")).toBe(0);
    expect(mmlongScoreOf("['Alpha', 'Beta']", ["Beta", "Alpha"], "List")).toBe(1);
    expect(mmlongScoreOf("Alpha, Beto", ["Alpha", "Beta"], "List")).toBeCloseTo(0.75);
    expect(mmlongScoreOf("", [], "List")).toBe(0);
  });

  test("generalized accuracy / F1 对有答案与不可答分组", () => {
    expect(mmlongGeneralizedScoresOf([])).toStrictEqual({ accuracy: 0, f1: 0 });
    expect(
      mmlongGeneralizedScoresOf([
        { score: 1, answer: "x", pred: "x" },
        { score: 1, answer: "Not answerable", pred: "Not answerable" },
        { score: 0, answer: "z", pred: "z" },
      ]),
    ).toStrictEqual({ accuracy: 2 / 3, f1: 0.5 });
    expect(
      mmlongGeneralizedScoresOf([{ score: 1, answer: "Not answerable", pred: "Not answerable" }]),
    ).toStrictEqual({ accuracy: 1, f1: 0 });
  });
});

describe("standardScoresOf 按臂汇总", () => {
  test("Hotpot：抽取后 EM/F1、raw 对照与 citedIds supporting-fact 代理", () => {
    const questions = new Map([
      [
        "q1",
        {
          id: "q1",
          goldAnswers: ["Ada in Paris"],
          goldUnitIds: ["u1"],
        },
      ],
    ]);
    const turns = [
      {
        arm: "A",
        questionId: "q1",
        answer: "**Conclusion:** Ada in Paris [01MAH50Y7QFRHRADGK0FPMR072]",
        evidenceUnitIds: ["u1"],
        citedIds: ["u1", "u2"],
      },
      {
        arm: "A",
        questionId: "missing",
        answer: "whatever",
        evidenceUnitIds: [],
        citedIds: [],
      },
    ];
    const scores = standardScoresOf("hotpotqa", turns, questions);
    expect(scores).toHaveLength(1);
    expect(scores[0]?.turns).toBe(2);
    expect(scores[0]?.em).toBe(1);
    expect(scores[0]?.f1).toBe(1);
    expect(scores[0]?.rawEm).toBe(0);
    expect(scores[0]?.rawF1).toBeCloseTo(0.75);
    expect(scores[0]?.supportEm).toBe(0);
    expect(scores[0]?.supportF1).toBeCloseTo(2 / 3);
  });

  test("CMRC：走中文 LCS 口径，support 字段为 null", () => {
    const questions = new Map([
      ["q1", { id: "q1", goldAnswers: ["甲乙"], goldUnitIds: [] }],
      ["q2", { id: "q2", goldAnswers: ["丙丁"], goldUnitIds: [] }],
    ]);
    const turns = [
      {
        arm: "SAG-1",
        questionId: "q1",
        answer: "**结论：** 甲乙",
        evidenceUnitIds: [],
        citedIds: [],
      },
      { arm: "SAG-1", questionId: "q2", answer: "wrong", evidenceUnitIds: [], citedIds: [] },
    ];
    const score = standardScoresOf("cmrc2018", turns, questions)[0];
    expect(score?.em).toBeCloseTo(0.5);
    expect(score?.f1).toBeCloseTo(0.5);
    expect(score?.supportEm).toBeNull();
    expect(score?.supportF1).toBeNull();
  });

  test("MMLong：按 answerFormat 汇总 generalized accuracy/F1", () => {
    const questions = new Map([
      ["q1", { id: "q1", goldAnswers: ["2"], goldUnitIds: [], answerFormat: "Int" }],
      ["q2", { id: "q2", goldAnswers: ["29%"], goldUnitIds: [], answerFormat: "Float" }],
    ]);
    const turns = [
      { arm: "SAG-1", questionId: "q1", answer: "2", evidenceUnitIds: [], citedIds: [] },
      { arm: "SAG-1", questionId: "q2", answer: "0.29", evidenceUnitIds: [], citedIds: [] },
    ];
    const score = standardScoresOf("mmlongdoc", turns, questions)[0];
    expect(score?.em).toBe(1);
    expect(score?.f1).toBe(1);
    expect(score?.rawEm).toBe(1);
    expect(score?.rawF1).toBe(1);
    expect(score?.supportEm).toBeNull();
  });

  test("空 turns 返回空数组；DuReader 走字符级口径", () => {
    expect(standardScoresOf("dureader-robust", [], new Map())).toStrictEqual([]);
    const questions = new Map([["q1", { id: "q1", goldAnswers: ["甲乙丙"], goldUnitIds: [] }]]);
    const turns = [
      { arm: "B", questionId: "q1", answer: "甲丙", evidenceUnitIds: [], citedIds: [] },
    ];
    const score = standardScoresOf("dureader-robust", turns, questions)[0];
    expect(score?.em).toBe(0);
    expect(score?.f1).toBeCloseTo(0.8);
  });
});

describe("标准指标边界与分支断言", () => {
  test("extractShortAnswer 行清理、标题与分隔线分支", () => {
    expect(extractShortAnswer("  ### 依据\n正文")).toBe("正文");
    expect(extractShortAnswer("Stryker was here!")).toBe("Stryker was here!");
    expect(extractShortAnswer("a # b\nsecond")).toBe("a # b");
    expect(extractShortAnswer("###foo")).toBe("###foo");
    expect(extractShortAnswer("## The Answer: foo\nbody")).toBe("body");
    expect(extractShortAnswer("## Answered\nbody")).toBe("body");
    expect(extractShortAnswer("## Answer: Answer\nbody")).toBe("Answer");
    expect(extractShortAnswer("## Answer:foo")).toBe("foo");
    expect(extractShortAnswer("## Answer x")).toBe("Answer x");
    expect(extractShortAnswer("foo | bar")).toBe("foo | bar");
    expect(extractShortAnswer("---foo")).toBe("---foo");
    expect(extractShortAnswer("foo **")).toBe("foo");
    expect(extractShortAnswer("see Answer: foo")).toBe("see Answer: foo");
    expect(extractShortAnswer("AnswerXYZ: foo")).toBe("AnswerXYZ: foo");
    expect(extractShortAnswer("Answer:foo bar")).toBe("foo bar");
    expect(extractShortAnswer("Answer : foo")).toBe("foo");
    expect(extractShortAnswer("**\nreal")).toBe("real");
  });

  test("extractMmlongAnswer 只对 Int/Float 抽数字", () => {
    expect(extractMmlongAnswer("Foo 12 bar", "Str")).toBe("Foo 12 bar");
    expect(extractMmlongAnswer("a12 b", "Int")).toBe("12");
  });

  test("LCS 分支：子序列与含中文标点", () => {
    expect(cmrcAnswerScoreOf("甲乙", ["甲"]).f1).toBeCloseTo(2 / 3);
  });

  test("HotpotQA 归一化与特殊答案分支", () => {
    expect(hotpotNormalize("中a中")).toBe("中 中");
    expect(hotpotNormalize("Foo   Bar")).toBe("foo bar");
    expect(hotpotAnswerScoreOf("yes", "yes please")).toStrictEqual({ em: 0, f1: 0 });
    expect(hotpotAnswerScoreOf("no", "no Ada")).toStrictEqual({ em: 0, f1: 0 });
    expect(hotpotAnswerScoreOf("noanswer", "noanswer x")).toStrictEqual({ em: 0, f1: 0 });
  });

  test("CMRC 归一化大小写、trim 与中文切分缓冲", () => {
    expect(cmrcNormalizeForEm("  Ab  ")).toBe("ab");
    expect(cmrcSegment("  ABC  ")).toStrictEqual(["abc"]);
    expect(cmrcSegment("abc-def")).toStrictEqual(["abcdef"]);
    expect(cmrcSegment("abc甲")).toStrictEqual(["abc", "甲"]);
  });

  test("DuReader 扩展汉字区间边界与等号切分", () => {
    expect(dureaderTokensOf("一a")).toStrictEqual(["一", "a"]);
    expect(dureaderTokensOf("\u9fffa")).toStrictEqual(["\u9fff", "a"]);
    expect(dureaderTokensOf("\u{1F600}a")).toStrictEqual(["\u{1F600}a"]);
    expect(dureaderTokensOf("\u3400a")).toStrictEqual(["\u3400", "a"]);
    expect(dureaderTokensOf("\u{20000}a")).toStrictEqual(["\u{20000}", "a"]);
    expect(dureaderTokensOf("\u{2a700}a")).toStrictEqual(["\u{2a700}", "a"]);
    expect(dureaderTokensOf("\u{2b740}a")).toStrictEqual(["\u{2b740}", "a"]);
    expect(dureaderTokensOf("\u{2b820}a")).toStrictEqual(["\u{2b820}", "a"]);
    expect(dureaderTokensOf("\uf900a")).toStrictEqual(["\uf900", "a"]);
    expect(dureaderTokensOf("\u{2f800}a")).toStrictEqual(["\u{2f800}", "a"]);
    expect(dureaderTokensOf("\u4dbfa")).toStrictEqual(["\u4dbf", "a"]);
    expect(dureaderTokensOf("\u4dc0a")).toStrictEqual(["\u4dc0a"]);
    expect(dureaderTokensOf("\u{2a6df}a")).toStrictEqual(["\u{2a6df}", "a"]);
    expect(dureaderTokensOf("\u{2b73f}a")).toStrictEqual(["\u{2b73f}", "a"]);
    expect(dureaderTokensOf("\u{2b81f}a")).toStrictEqual(["\u{2b81f}", "a"]);
    expect(dureaderTokensOf("\u{2ceaf}a")).toStrictEqual(["\u{2ceaf}", "a"]);
    expect(dureaderTokensOf("\ufaffa")).toStrictEqual(["\ufaff", "a"]);
    expect(dureaderTokensOf("\u{2fa1f}a")).toStrictEqual(["\u{2fa1f}", "a"]);
    expect(dureaderTokensOf("\u{2fa20}a")).toStrictEqual(["\u{2fa20}a"]);
    expect(dureaderTokensOf("a=b")).toStrictEqual(["a", "=", "b"]);
  });

  test("ANLS 与编辑距离边界", () => {
    expect(anlsOf("ß", "x", 0.4)).toBe(0.5);
    expect(anlsOf("x", "ß", 0.4)).toBe(0.5);
    expect(anlsOf("abcd", "abc")).toBeCloseTo(0.75);
    expect(anlsOf("ab", "a")).toBe(0);
    expect(anlsOf("ab", "ba", 0.4)).toBe(0);
    expect(anlsOf("a", "b")).toBe(0);
    expect(anlsOf("ab", "c", 0.4)).toBe(0);
  });

  test("MMLong 清洗正则各分支与幂等", () => {
    expect(mmlongCleanString("abc(1)")).toBe("abc");
    expect(mmlongCleanString(" (x) 'abc' ")).toBe("abc");
    expect(mmlongCleanString("' $12'")).toBe("12");
    expect(mmlongCleanString("12 %")).toBe("12");
    expect(mmlongCleanString("a'b")).toBe("a'b");
    expect(mmlongCleanString("a$b")).toBe("a$b");
    expect(mmlongCleanString("$$12")).toBe("12");
    expect(mmlongCleanString("a%b")).toBe("a%b");
    expect(mmlongCleanString("12%%")).toBe("12");
  });

  test("MMLong 精确匹配类型各分支", () => {
    expect(mmlongScoreOf("a.px", "a.py", "Str")).toBe(0);
    expect(mmlongScoreOf(".pyfoX", ".pyfoo", "Str")).toBeCloseTo(5 / 6);
    expect(mmlongScoreOf("ipynbfoX", "ipynbfoo", "Str")).toBeCloseTo(7 / 8);
    expect(mmlongScoreOf("pageabX", "pageabc", "Str")).toBe(0);
    expect(mmlongScoreOf("abc12X", "abc123", "Str")).toBeCloseTo(5 / 6);
    expect(mmlongScoreOf("123abX", "123abc", "Str")).toBeCloseTo(5 / 6);
    expect(mmlongScoreOf("124", "123", "Str")).toBe(0);
    expect(mmlongScoreOf("1-24", "1-23", "Str")).toBe(0);
    expect(mmlongScoreOf("1-ac", "1-ab", "Str")).toBeCloseTo(3 / 4);
    expect(mmlongScoreOf("1a3", "1a2", "Str")).toBeCloseTo(2 / 3);
    expect(mmlongScoreOf("1 24", "1 23", "Str")).toBe(0);
    expect(mmlongScoreOf("1 ac", "1 ab", "Str")).toBeCloseTo(3 / 4);
    expect(mmlongScoreOf("a.m.Y", "a.m.", "Str")).toBe(0);
    expect(mmlongScoreOf("x2020-01-03", "x2020-01-02", "Str")).toBeCloseTo(10 / 11);
    expect(mmlongScoreOf("2020-01-03x", "2020-01-02x", "Str")).toBeCloseTo(10 / 11);
    expect(mmlongScoreOf("2020x01-03", "2020x01-02", "Str")).toBeCloseTo(9 / 10);
    expect(mmlongScoreOf("2020-01x03", "2020-01x02", "Str")).toBeCloseTo(9 / 10);
    expect(mmlongScoreOf("x2020-02", "x2020-01", "Str")).toBeCloseTo(7 / 8);
    expect(mmlongScoreOf("2020-02x", "2020-01x", "Str")).toBeCloseTo(7 / 8);
    expect(mmlongScoreOf("2020-02", "2020-01", "Str")).toBe(0);
    expect(mmlongScoreOf("2020x02", "2020x01", "Str")).toBeCloseTo(6 / 7);
    expect(mmlongScoreOf("abcd-02", "abcd-01", "Str")).toBeCloseTo(6 / 7);
    expect(mmlongScoreOf("2020-2", "2020-1", "Str")).toBe(0);
    expect(mmlongScoreOf("2020-ac", "2020-ab", "Str")).toBeCloseTo(6 / 7);
    expect(mmlongScoreOf("x a@b.cX", "x a@b.co", "Str")).toBeCloseTo(0.875);
    expect(mmlongScoreOf("a@b.co?", "a@b.co!", "Str")).toBeCloseTo(6 / 7);
    expect(mmlongScoreOf("ab@c.cX", "ab@c.co", "Str")).toBe(0);
    expect(mmlongScoreOf("a@bc.cX", "a@bc.co", "Str")).toBe(0);
    expect(mmlongScoreOf("!@b.cX", "!@b.co", "Str")).toBeCloseTo(5 / 6);
    expect(mmlongScoreOf("a@!.cX", "a@!.co", "Str")).toBeCloseTo(5 / 6);
    expect(mmlongScoreOf("a@b.X", "a@b.c", "Str")).toBeCloseTo(0.8);
    expect(mmlongScoreOf("a@b.13", "a@b.12", "Str")).toBeCloseTo(5 / 6);
  });

  test("MMLong Float 精度、百分比候选与默认参数", () => {
    expect(isFloatEqual(1.004, 1, false, false)).toBe(false);
    expect(isFloatEqual(1.23, 123)).toBe(false);
    expect(isFloatEqual(1.24, 1.23)).toBe(false);
    expect(isFloatEqual(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(false);
    expect(isFloatEqual(100, 101.005, false, true)).toBe(true);
    expect(isFloatEqual(100, 99, false, true)).toBe(true);
    expect(isFloatEqual(Number.POSITIVE_INFINITY, 5, false, true)).toBe(false);
    expect(isFloatEqual(5, Number.POSITIVE_INFINITY, false, true)).toBe(false);
    expect(isFloatEqual(1.234, 1.231, false, false)).toBe(false);
    expect(mmlongScoreOf("29", "0.29", "Float")).toBe(1);
    expect(mmlongScoreOf("1.5", ["1.5"], "Float")).toBe(1);
    expect(mmlongScoreOf(["1.5"], "1.5", "Float")).toBe(1);
  });

  test("MMLong Int 数组与空串/空白数字", () => {
    expect(mmlongScoreOf("12", "12", "Int")).toBe(1);
    expect(mmlongScoreOf("2", ["2"], "Int")).toBe(1);
    expect(mmlongScoreOf(["2"], "2", "Int")).toBe(1);
    expect(mmlongScoreOf("   ", "0", "Int")).toBe(0);
    expect(mmlongScoreOf("", "0", "Int")).toBe(0);
    expect(mmlongScoreOf("0", "abc", "Int")).toBe(0);
    expect(mmlongScoreOf("abc", "0", "Int")).toBe(0);
    expect(mmlongScoreOf("3", "2", "Int")).toBe(0);
  });

  test("MMLong List 解析与评分分支", () => {
    expect(mmlongScoreOf(" ['a','b']", ["a", "b"], "List")).toBe(1);
    expect(mmlongScoreOf("[x", ["[x"], "List")).toBe(1);
    expect(mmlongScoreOf("x]", ["x]"], "List")).toBe(1);
    expect(mmlongScoreOf("[a, b]", ["a", "b"], "List")).toBe(1);
    expect(mmlongScoreOf("['ab,cd']", ["ab,cd"], "List")).toBe(1);
    expect(mmlongScoreOf('["ab,cd"]', ["ab,cd"], "List")).toBe(1);
    expect(mmlongScoreOf("Stryker was here!", ["Stryker was here!"], "List")).toBe(1);
    expect(mmlongScoreOf("", ["Stryker was here"], "List")).toBe(0);
    expect(mmlongScoreOf("a,", ["a"], "List")).toBe(1);
    expect(mmlongScoreOf("a, ,b", ["a", "b"], "List")).toBe(1);
    expect(mmlongScoreOf("[   ]", [""], "List")).toBe(0);
    expect(mmlongScoreOf("[]", [""], "List")).toBe(0);
    expect(mmlongScoreOf("[]", ["Stryker was here"], "List")).toBe(0);
    expect(mmlongScoreOf("a, b", ["a"], "List")).toBe(0);
    expect(mmlongScoreOf("100, 201", ["100", "200"], "List")).toBe(0);
    expect(mmlongScoreOf("-51", ["-50"], "List")).toBe(0);
  });

  test("MMLong Str/None 与未知格式分支", () => {
    expect(mmlongScoreOf("a, b", "a,b", "Str")).toBeCloseTo(0.75);
    expect(mmlongScoreOf("a, b", "a,b", "None")).toBeCloseTo(0.75);
    expect(mmlongScoreOf("abc", ["abc"], "Str")).toBe(1);
    expect(mmlongScoreOf(["abc"], "abc", "Str")).toBe(1);
  });

  test("MMLong generalized 全零与只有预测非空", () => {
    expect(mmlongGeneralizedScoresOf([{ score: 0, answer: "x", pred: "x" }])).toStrictEqual({
      accuracy: 0,
      f1: 0,
    });
    expect(
      mmlongGeneralizedScoresOf([{ score: 1, answer: "x", pred: "Not answerable" }]),
    ).toStrictEqual({ accuracy: 1, f1: 0 });
  });

  test("standardScoresOf 多臂、缺 meta、raw 对照与 dureader/cmrc 分流", () => {
    const hotpotQuestions = new Map([
      ["q1", { id: "q1", goldAnswers: ["Ada"], goldUnitIds: [] }],
      ["q2", { id: "q2", goldAnswers: ["Bob"], goldUnitIds: [] }],
    ]);
    const armScores = standardScoresOf(
      "hotpotqa",
      [
        { arm: "A", questionId: "q1", answer: "Ada", evidenceUnitIds: [], citedIds: [] },
        { arm: "B", questionId: "q2", answer: "Bob", evidenceUnitIds: [], citedIds: [] },
      ],
      hotpotQuestions,
    );
    expect(armScores.find((score) => score.arm === "A")?.turns).toBe(1);
    expect(armScores.find((score) => score.arm === "B")?.turns).toBe(1);
    const single = standardScoresOf(
      "hotpotqa",
      [{ arm: "A", questionId: "q1", answer: "Ada", evidenceUnitIds: [], citedIds: [] }],
      new Map([["q1", { id: "q1", goldAnswers: ["Ada"], goldUnitIds: [] }]]),
    );
    expect(single[0]?.rawEm).toBe(1);
    expect(single[0]?.rawF1).toBe(1);
    expect(
      standardScoresOf(
        "hotpotqa",
        [
          {
            arm: "A",
            questionId: "missing",
            answer: "x",
            evidenceUnitIds: [],
            citedIds: [],
          },
        ],
        new Map(),
      ),
    ).toStrictEqual([
      {
        arm: "A",
        turns: 1,
        em: 0,
        f1: 0,
        rawEm: 0,
        rawF1: 0,
        supportEm: null,
        supportF1: null,
      },
    ]);
    const crossQuestions = new Map(
      ["q1"].map((id) => [id, { id, goldAnswers: ["a b"], goldUnitIds: [] }]),
    );
    const crossTurns = [
      { arm: "A", questionId: "q1", answer: "a", evidenceUnitIds: [], citedIds: [] },
    ];
    expect(standardScoresOf("dureader-robust", crossTurns, crossQuestions)[0]?.f1).toBe(0);
    expect(standardScoresOf("cmrc2018", crossTurns, crossQuestions)[0]?.f1).toBeCloseTo(2 / 3);
  });

  test("standardScoresOf MMLong List 与 Not answerable 分组", () => {
    const listQuestions = new Map([
      [
        "q1",
        {
          id: "q1",
          goldAnswers: ["Not answerable", "y"],
          goldUnitIds: [],
          answerFormat: "List",
        },
      ],
    ]);
    const listTurns = [
      {
        arm: "A",
        questionId: "q1",
        answer: "Not answerable, y",
        evidenceUnitIds: [],
        citedIds: [],
      },
    ];
    const listScore = standardScoresOf("mmlongdoc", listTurns, listQuestions)[0];
    expect(listScore?.em).toBe(1);
    expect(listScore?.f1).toBe(1);
    const strQuestions = new Map([
      [
        "q1",
        {
          id: "q1",
          goldAnswers: ["Not answerable", "y"],
          goldUnitIds: [],
          answerFormat: "Str",
        },
      ],
    ]);
    const strTurns = [
      {
        arm: "A",
        questionId: "q1",
        answer: "Not Answerable",
        evidenceUnitIds: [],
        citedIds: [],
      },
    ];
    const strScore = standardScoresOf("mmlongdoc", strTurns, strQuestions)[0];
    expect(strScore?.em).toBe(1);
    expect(strScore?.f1).toBe(0);
    expect(strScore?.rawF1).toBe(0);
    const unknownQuestions = new Map([
      [
        "q1",
        {
          id: "q1",
          goldAnswers: ["1", "2"],
          goldUnitIds: [],
          answerFormat: "Other",
        },
      ],
    ]);
    expect(
      standardScoresOf(
        "mmlongdoc",
        [
          {
            arm: "A",
            questionId: "q1",
            answer: "1, 2",
            evidenceUnitIds: [],
            citedIds: [],
          },
        ],
        unknownQuestions,
      )[0]?.em,
    ).toBe(0);
  });

  test("Hotpot 空 goldAnswers 与非 mmlong 兜底", () => {
    const score = standardScoresOf(
      "hotpotqa",
      [
        {
          arm: "A",
          questionId: "q1",
          answer: "Stryker was here!",
          evidenceUnitIds: [],
          citedIds: [],
        },
      ],
      new Map([["q1", { id: "q1", goldAnswers: [], goldUnitIds: [] }]]),
    )[0];
    expect(score?.em).toBe(0);
    expect(score?.rawEm).toBe(0);
  });

  test("MMLong 缺 answerFormat 走 Str，空 goldAnswers 按空串得分", () => {
    const noFormat = standardScoresOf(
      "mmlongdoc",
      [
        {
          arm: "A",
          questionId: "q1",
          answer: "a, b",
          evidenceUnitIds: [],
          citedIds: [],
        },
      ],
      new Map([["q1", { id: "q1", goldAnswers: ["a,b"], goldUnitIds: [] }]]),
    )[0];
    expect(noFormat?.em).toBeCloseTo(0.75);
    const emptyGold = standardScoresOf(
      "mmlongdoc",
      [
        {
          arm: "A",
          questionId: "q1",
          answer: "",
          evidenceUnitIds: [],
          citedIds: [],
        },
      ],
      new Map([["q1", { id: "q1", goldAnswers: [], goldUnitIds: [], answerFormat: "Str" }]]),
    )[0];
    expect(emptyGold?.em).toBe(1);
    expect(mmlongScoreOf("", [], "Str")).toBe(1);
    expect(mmlongScoreOf([], "", "Str")).toBe(1);
  });
});
