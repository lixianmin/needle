/**
 * 公开集适配器与补充指标的离线单测：只读 fixtures，不联网、不依赖数据库。
 */
import { readFileSync } from "node:fs";

import { describe, expect, test } from "bun:test";

import {
  answersOf,
  hotpotToSamples,
  mmlongDocToSamples,
  multiHopRagToSamples,
  musiqueToSamples,
  parseCmrcRows,
  parseDuReaderRobust,
  parseEvidencePages,
  parseHotpotRows,
  parseMmlongDocRows,
  parseMusiqueRows,
  resolveEvidenceUnitId,
  splitZhSentences,
  zhQaToSamples,
} from "./adapters.ts";
import {
  answerScoreOf,
  evidenceRecallAtKOf,
  goldCitedRateOf,
  hotpotRecallScoresOf,
  normalizeAnswer,
  normalizeSentenceText,
  pageScoreOf,
  scoreTurnsOf,
  sentenceRecallAtKOf,
  tokensOf,
} from "./metrics.ts";

function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(`scripts/eval/datasets/public/fixtures/${name}`, "utf8"),
  ) as unknown;
}

describe("HotpotQA 适配器", () => {
  test("只保留至少两个支持段落的题，路径与 gold 对齐", () => {
    const rows = parseHotpotRows(fixture("hotpot-rows.json"));
    expect(rows).toHaveLength(3);
    const samples = hotpotToSamples(rows, 10, 1);
    expect(samples.map((sample) => sample.id).sort()).toStrictEqual([
      "hotpot-fixture-1",
      "hotpot-fixture-3",
    ]);
    const first = samples.find((sample) => sample.id === "hotpot-fixture-1");
    expect(first?.goldPaths).toHaveLength(2);
    expect(first?.context).toHaveLength(3);
    for (const path of first?.goldPaths ?? []) {
      expect(first?.context.some((doc) => doc.path === path)).toBe(true);
    }

    expect(first?.sourceRef).toBe("hotpotqa#fixture-1");
  });

  test("不合法响应直接报错", () => {
    expect(() => parseHotpotRows({})).toThrow(/缺 rows/u);
  });
});

describe("MuSiQue 适配器", () => {
  test("解析行数组、过滤不足两个支持段的题并映射段落路径", () => {
    const rows = parseMusiqueRows(fixture("musique-rows.json"));
    expect(rows).toHaveLength(3);
    const samples = musiqueToSamples(rows, 10, 1);
    expect(samples.map((sample) => sample.id).sort()).toStrictEqual([
      "musique-2hop__fixture_1",
      "musique-3hop__fixture_3",
    ]);
    const first = samples.find((sample) => sample.id === "musique-2hop__fixture_1");
    expect(first?.context).toHaveLength(3);
    expect(first?.goldPaths).toStrictEqual(["p01-beta.md", "p02-gamma.md"]);
    expect(first?.sourceRef).toBe("musique#2hop__fixture_1");
    expect(first?.kind).toBe("multi-hop");
    for (const path of first?.goldPaths ?? []) {
      expect(first?.context.some((doc) => doc.path === path)).toBe(true);
    }

    const limited = musiqueToSamples(rows, 1, 1);
    expect(limited).toHaveLength(1);
  });

  test("跳过坏行与坏段落，不合法 payload 报错", () => {
    expect(parseMusiqueRows([null, 7, { id: "x" }])).toStrictEqual([]);
    expect(() => parseMusiqueRows({})).toThrow(/MuSiQue 题集不是数组/u);
    const rows = parseMusiqueRows([
      {
        id: "ok",
        question: "Q?",
        answer: "A",
        paragraphs: [
          null,
          { title: "", paragraph_text: "", is_supporting: true },
          { title: "One", paragraph_text: "First.", is_supporting: true },
          { title: "Two", paragraph_text: "Second.", is_supporting: true },
        ],
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.paragraphs).toStrictEqual([
      { title: "One", text: "First.", supporting: true },
      { title: "Two", text: "Second.", supporting: true },
    ]);
    expect(
      parseMusiqueRows([{ id: "bad", question: "Q", answer: "A", paragraphs: "x" }]),
    ).toStrictEqual([]);
  });
});

describe("MultiHop-RAG 适配器", () => {
  test("整份 corpus 建路径，证据句按 url 映射到文档", () => {
    const dataset = multiHopRagToSamples(
      fixture("multihoprag-queries.json"),
      fixture("multihoprag-corpus.json"),
      10,
      1,
    );
    expect(dataset.corpus).toHaveLength(3);
    expect(dataset.samples).toHaveLength(1);
    const sample = dataset.samples[0];
    expect(sample?.evidence).toHaveLength(2);
    expect(sample?.evidence.map((item) => item.docPath)).toStrictEqual([
      "doc-000.md",
      "doc-001.md",
    ]);
  });

  test("证据句尽量命中包含原文的 unit，找不到时退到重叠最高的", () => {
    const units = [
      { id: "u-0", text: "First paragraph about Alpha company." },
      { id: "u-1", text: "Second paragraph says Beta shipped 40 units." },
    ];
    expect(resolveEvidenceUnitId("Second paragraph says Beta shipped 40 units.", units)).toBe(
      "u-1",
    );
    expect(resolveEvidenceUnitId("Beta shipped 40 units", units)).toBe("u-1");
    expect(resolveEvidenceUnitId("completely unrelated words", units)).toBe("u-0");
    expect(resolveEvidenceUnitId("anything", [])).toBeNull();
  });
});

describe("MMLongBench-Doc 适配器", () => {
  test("解析证据页与列表答案；过滤不可答题", () => {
    expect(parseEvidencePages("[19, 20]")).toStrictEqual([19, 20]);
    expect(parseEvidencePages("[]")).toStrictEqual([]);
    expect(parseEvidencePages("bad")).toStrictEqual([]);
    expect(parseEvidencePages("[0]")).toStrictEqual([]);

    const rows = parseMmlongDocRows(fixture("mmlongdoc-rows.json"));
    expect(rows).toHaveLength(3);
    const listRow = rows.find((row) => row.docId === "doc-b.pdf");
    expect(listRow && answersOf(listRow)).toStrictEqual(["White", "10%"]);

    const samples = mmlongDocToSamples(rows, { limit: 10, seed: 1 });
    expect(samples.map((sample) => sample.id)).toStrictEqual(["mmlong-0001", "mmlong-0003"]);
    expect(samples[0]?.kind).toBe("multi-hop");
    expect(samples[1]?.kind).toBe("fact");

    const restricted = mmlongDocToSamples(rows, {
      limit: 10,
      seed: 1,
      allowedDocIds: new Set(["doc-b.pdf"]),
    });
    expect(restricted.map((sample) => sample.id)).toStrictEqual(["mmlong-0003"]);
  });
});

describe("中文抽取式 QA 适配器（CMRC2018 / DuReader_robust）", () => {
  const context = "爬行垫根据材质分为XPE垫与EPE垫。其中XPE垫品质较好。售价较高。";
  const rows = [
    {
      id: "q1",
      context,
      question: "哪种爬行垫品质较好？",
      answers: ["XPE垫"],
      answerStarts: [context.indexOf("XPE垫")],
    },
    {
      id: "q2",
      context,
      question: "答案不在原文里？",
      answers: ["不存在的答案"],
      answerStarts: [-1],
    },
  ];

  test("断句保留原文区间，答案 span 映射到证据句", () => {
    expect(splitZhSentences(context).map((item) => item.text)).toStrictEqual([
      "爬行垫根据材质分为XPE垫与EPE垫。",
      "其中XPE垫品质较好。",
      "售价较高。",
    ]);
    const samples = zhQaToSamples(rows, 10, 1, "cmrc2018");
    expect(samples).toHaveLength(1);
    expect(samples[0]?.goldPaths).toStrictEqual(["s00.md"]);
    expect(samples[0]?.context).toHaveLength(3);
    expect(samples[0]?.sourceRef).toBe("cmrc2018#q1");
  });

  test("解析 CMRC 行与 DuReader JSON", () => {
    const cmrc = parseCmrcRows({
      rows: [
        {
          row: {
            id: "x",
            context,
            question: "问",
            answers: { text: ["XPE垫"], answer_start: [9] },
          },
        },
      ],
    });
    expect(cmrc).toHaveLength(1);
    const dureader = parseDuReaderRobust({
      data: [
        {
          title: "t",
          paragraphs: [
            {
              context,
              qas: [{ id: "d1", question: "问", answers: [{ text: "XPE垫", answer_start: -1 }] }],
            },
          ],
        },
      ],
    });
    expect(dureader).toHaveLength(1);
    const samples = zhQaToSamples(dureader, 10, 1, "dureader-robust");
    expect(samples[0]?.goldPaths).toStrictEqual(["s00.md"]);
  });
});

describe("补充指标", () => {
  test("归一化与 EM/F1", () => {
    expect(normalizeAnswer("  The  White, 10%! ")).toBe("white 10");
    expect(answerScoreOf("Ada in Paris", ["Ada in Paris"])).toStrictEqual({
      em: 1,
      f1: 1,
      contains: 1,
    });
    expect(answerScoreOf("The Ada, in Paris!", ["Ada in Paris"])).toStrictEqual({
      em: 1,
      f1: 1,
      contains: 1,
    });
    expect(answerScoreOf("Ada, Paris.", ["Ada in Paris"]).f1).toBeCloseTo(0.8);
    expect(answerScoreOf("", ["Ada"])).toStrictEqual({ em: 0, f1: 0, contains: 0 });
    expect(answerScoreOf("White, 10%", ["White", "10%"])).toStrictEqual({
      em: 1,
      f1: 1,
      contains: 1,
    });
    expect(answerScoreOf("White and 10%", ["White", "10%"])).toStrictEqual({
      em: 1,
      f1: 0.8,
      contains: 1,
    });
    expect(answerScoreOf("Something else", ["Ada"])).toStrictEqual({
      em: 0,
      f1: 0,
      contains: 0,
    });
    expect(answerScoreOf("The XPE垫", ["XPE垫"])).toMatchObject({ em: 1, contains: 1 });
    expect(answerScoreOf("XPE垫", ["XPE垫"]).f1).toBeCloseTo(1);
    expect(answerScoreOf("答案是 XPE垫。", ["XPE垫"])).toMatchObject({
      em: 0,
      contains: 1,
    });
  });

  test("页级证据召回/精准与 gold 引用命中", () => {
    const pageByUnitId = new Map([
      ["u1", 3],
      ["u2", 4],
      ["u3", 5],
    ]);
    const score = pageScoreOf(["u1", "u2", "u3"], pageByUnitId, [3, 5]);
    expect(score).toStrictEqual({ recall: 1, precision: 2 / 3 });
    expect(pageScoreOf(["u9"], pageByUnitId, [3])).toStrictEqual({ recall: 0, precision: 0 });
    expect(pageScoreOf([], pageByUnitId, [])).toStrictEqual({ recall: null, precision: null });
    expect(goldCitedRateOf(["u1", "u2"], ["u1", "u3"])).toBe(0.5);
    expect(goldCitedRateOf([], [])).toBeNull();
  });

  test("scoreTurnsOf 按臂汇总", () => {
    const turns = [
      {
        arm: "SAG-1",
        questionId: "q1",
        answer: "Ada in Paris",
        evidenceUnitIds: ["u1"],
        citedIds: ["u1"],
      },
      {
        arm: "Bitter-3",
        questionId: "q1",
        answer: "wrong",
        evidenceUnitIds: [],
        citedIds: [],
      },
    ];
    const questions = new Map([
      [
        "q1",
        {
          id: "q1",
          goldAnswers: ["Ada in Paris"],
          goldPages: [3],
          goldUnitIds: ["u1"],
        },
      ],
    ]);
    const pageByUnitId = new Map([["u1", 3]]);
    const scores = scoreTurnsOf(turns, questions, pageByUnitId);
    expect(scores.find((score) => score.arm === "SAG-1")).toStrictEqual({
      arm: "SAG-1",
      turns: 1,
      em: 1,
      f1: 1,
      contains: 1,
      pageRecall: 1,
      pagePrecision: 1,
      goldCited: 1,
    });
    expect(scores.find((score) => score.arm === "Bitter-3")?.em).toBe(0);
  });
});

describe("补充指标边界", () => {
  test("归一化用空格隔开标点并剥冠词", () => {
    expect(normalizeAnswer("foo-bar")).toBe("foo bar");
    expect(normalizeAnswer("The (Quick) Fox")).toBe("quick fox");
    expect(normalizeAnswer("中a中")).toBe("中 中");
  });

  test("tokensOf 空串、中文与中英混排切分", () => {
    expect(tokensOf("")).toStrictEqual([]);
    expect(tokensOf("   ")).toStrictEqual([]);
    expect(tokensOf("Ada in Paris")).toStrictEqual(["ada", "in", "paris"]);
    expect(tokensOf("中文abc123")).toStrictEqual(["中", "文", "abc123"]);
    expect(tokensOf("你好 世界")).toStrictEqual(["你", "好", "世", "界"]);
  });

  test("answerScoreOf 空 gold、空归一化项与部分命中", () => {
    expect(answerScoreOf("", [])).toStrictEqual({ em: 0, f1: 0, contains: 0 });
    expect(answerScoreOf("Ada", [])).toStrictEqual({ em: 0, f1: 0, contains: 0 });
    expect(answerScoreOf("anything", ["", " "])).toStrictEqual({
      em: 0,
      f1: 0,
      contains: 0,
    });
    const partial = answerScoreOf("white", ["White", "10%"]);
    expect(partial.em).toBe(0);
    expect(partial.contains).toBe(0);
    expect(partial.f1).toBeCloseTo(2 / 3);
    expect(answerScoreOf("", [""])).toStrictEqual({ em: 0, f1: 1, contains: 0 });
    expect(answerScoreOf("anything", [""])).toStrictEqual({ em: 0, f1: 0, contains: 0 });
    expect(answerScoreOf("Ada", [""])).toStrictEqual({ em: 0, f1: 0, contains: 0 });
  });

  test("pageScoreOf 只看 top-8，缺页映射不占精准分母", () => {
    const pageByUnitId = new Map<string, number>();
    for (let index = 0; index < 9; index += 1) {
      pageByUnitId.set(`u${index}`, index === 0 ? 10 : index === 8 ? 18 : 20 + index);
    }

    const ids = Array.from({ length: 9 }, (_, index) => `u${index}`);
    expect(pageScoreOf(ids, pageByUnitId, [10, 18])).toStrictEqual({
      recall: 0.5,
      precision: 1 / 8,
    });
    expect(pageScoreOf(["u0", "missing"], pageByUnitId, [10])).toStrictEqual({
      recall: 1,
      precision: 1,
    });
  });

  test("scoreTurnsOf 缺问题跳过、缺 goldPages/goldUnitIds 按 null 过滤均值", () => {
    const turns = [
      {
        arm: "A",
        questionId: "q1",
        answer: "Ada",
        evidenceUnitIds: ["u1"],
        citedIds: ["u1"],
      },
      { arm: "A", questionId: "q2", answer: "wrong", evidenceUnitIds: [], citedIds: [] },
      {
        arm: "A",
        questionId: "missing",
        answer: "whatever",
        evidenceUnitIds: [],
        citedIds: [],
      },
    ];
    const questions = new Map([
      ["q1", { id: "q1", goldAnswers: ["Ada"], goldPages: [3], goldUnitIds: ["u1"] }],
      ["q2", { id: "q2", goldAnswers: ["Ada"], goldUnitIds: [] }],
    ]);
    const pageByUnitId = new Map([["u1", 3]]);
    const score = scoreTurnsOf(turns, questions, pageByUnitId).find((item) => item.arm === "A");

    expect(score?.turns).toBe(3);
    expect(score?.em).toBeCloseTo(0.5);
    expect(score?.f1).toBeCloseTo(0.5);
    expect(score?.contains).toBeCloseTo(0.5);
    expect(score?.pageRecall).toBe(1);
    expect(score?.pagePrecision).toBe(1);
    expect(score?.goldCited).toBe(1);

    const onlyNull = scoreTurnsOf(
      [{ arm: "B", questionId: "q3", answer: "x", evidenceUnitIds: [], citedIds: [] }],
      new Map([["q3", { id: "q3", goldAnswers: ["y"], goldPages: [], goldUnitIds: [] }]]),
    ).find((item) => item.arm === "B");
    expect(onlyNull?.goldCited).toBeNull();
    expect(onlyNull?.pageRecall).toBeNull();
    expect(onlyNull?.pagePrecision).toBeNull();
    expect(onlyNull?.em).toBe(0);
  });
});

describe("适配器坏输入与边界", () => {
  test("非记录形状（函数、null、数组、原始值）不作为记录处理", () => {
    const disguised = Object.assign(function disguised() {}, {
      id: "h1",
      question: "Q?",
      answer: "A",
      supporting_facts: { title: ["T1", "T2"] },
      context: { title: ["T1", "T2"], sentences: [["s1"], ["s2"]] },
    });
    expect(parseHotpotRows({ rows: [{ row: disguised }] })).toStrictEqual([]);
    expect(parseHotpotRows({ rows: [{ row: null }, { row: [] }, { row: 7 }] })).toStrictEqual([]);
    expect(multiHopRagToSamples([], [null], 10, 1)).toStrictEqual({ corpus: [], samples: [] });

    const mixed = parseHotpotRows({
      rows: [
        { row: ["not-record"] },
        {
          row: {
            id: "h2",
            question: "Q?",
            answer: "A",
            supporting_facts: { title: ["Alpha", 123, null, "Paris"] },
            context: {
              title: ["Alpha", "Paris"],
              sentences: [["Alpha sentence.", 42], ["Paris sentence."]],
            },
          },
        },
      ],
    });
    expect(mixed).toStrictEqual([
      {
        id: "h2",
        question: "Q?",
        answer: "A",
        supportingTitles: ["Alpha", "Paris"],
        context: [
          { title: "Alpha", text: "Alpha sentence." },
          { title: "Paris", text: "Paris sentence." },
        ],
      },
    ]);
  });

  test("parseHotpotRows 丢掉缺字段的行并保留说明文本", () => {
    const good = {
      id: "ok",
      question: "Q?",
      answer: "A",
      supporting_facts: { title: ["Alpha", "Paris"] },
      context: { title: ["Alpha", "Paris"], sentences: [["Alpha text."], ["Paris text."]] },
    };
    const rows = parseHotpotRows({
      rows: [
        null,
        {},
        { row: null },
        { row: { ...good, id: "" } },
        { row: { ...good, id: 123 } },
        { row: { ...good, question: 42 } },
        { row: { ...good, answer: [] } },
        { row: { ...good, question: "" } },
        { row: { ...good, answer: "" } },
        { row: { ...good, supporting_facts: { title: [] } } },
        { row: { ...good, context: { title: [], sentences: [] } } },
        { row: good },
      ],
    });
    expect(rows).toStrictEqual([
      {
        id: "ok",
        question: "Q?",
        answer: "A",
        supportingTitles: ["Alpha", "Paris"],
        context: [
          { title: "Alpha", text: "Alpha text." },
          { title: "Paris", text: "Paris text." },
        ],
      },
    ]);
    const fixtureRows = parseHotpotRows(fixture("hotpot-rows.json"));
    expect(fixtureRows[0]?.context[0]?.text).toBe(
      "Alpha was founded by Ada in 2010. It builds tools.",
    );
  });

  test("hotpotToSamples 路径、文本、抽样顺序与跳题规则", () => {
    const row = (id: string, titles: readonly string[], supportingTitles: readonly string[]) => ({
      id,
      question: `Q ${id}?`,
      answer: `A ${id}`,
      supportingTitles,
      context: titles.map((title, index) => ({ title, text: `body ${index}` })),
    });
    const long = "a".repeat(60);
    const shaped = hotpotToSamples(
      [row("shape", ["Alpha  Beta!", "!!!", long], ["Alpha  Beta!", "!!!", long])],
      10,
      1,
    );
    expect(shaped[0]?.context.map((doc) => doc.path)).toStrictEqual([
      "p00-alpha-beta.md",
      "p01-doc.md",
      `p02-${"a".repeat(48)}.md`,
    ]);
    expect(shaped[0]?.context[0]).toStrictEqual({
      path: "p00-alpha-beta.md",
      title: "Alpha  Beta!",
      text: "Alpha  Beta!\nbody 0",
    });
    expect(shaped[0]?.goldPaths).toStrictEqual([
      "p00-alpha-beta.md",
      "p01-doc.md",
      `p02-${"a".repeat(48)}.md`,
    ]);

    const six = Array.from({ length: 6 }, (_, index) =>
      row(String(index), ["Alpha", "Beta"], ["Alpha", "Beta"]),
    );
    expect(hotpotToSamples(six, 2, 1).map((sample) => sample.id)).toStrictEqual([
      "hotpot-4",
      "hotpot-1",
    ]);
    expect(
      hotpotToSamples([row("dup", ["Alpha", "Beta"], ["Alpha", "Missing"])], 10, 1),
    ).toStrictEqual([]);
  });

  test("MultiHop-RAG 坏 corpus / 题集 / 证据过滤与字段保留", () => {
    expect(() => multiHopRagToSamples([], {}, 10, 1)).toThrow("MultiHop-RAG corpus 不是数组");
    expect(() => multiHopRagToSamples({}, [], 10, 1)).toThrow("MultiHop-RAG 题集不是数组");
    expect(multiHopRagToSamples([null], [], 10, 1)).toStrictEqual({ corpus: [], samples: [] });
    expect(
      multiHopRagToSamples(
        [{ query: "q", answer: "a", question_type: "x", evidence_list: [null] }],
        [],
        10,
        1,
      ).samples,
    ).toStrictEqual([]);

    const corpus = [
      { url: "u1", title: "T1", body: "B1" },
      { url: "u2", title: "T2", body: "B2" },
      { url: "", title: "T3", body: "B3" },
      { url: "u4", title: "", body: "B4" },
      { url: "u5", title: "T5", body: "" },
      null,
    ];
    const validEvidence = [
      { url: "u1", title: "T1", fact: "F1" },
      { url: "u2", title: "T2", fact: "F2" },
    ];
    const queries = [
      {
        query: "Q good",
        answer: "A good",
        question_type: "comparison_query",
        evidence_list: [
          ...validEvidence,
          { url: "", title: "bad", fact: "bad" },
          { url: "u1", title: "bad", fact: "" },
          null,
        ],
      },
      { query: "", answer: "A", question_type: "x", evidence_list: validEvidence },
      { query: "Q", answer: "", question_type: "x", evidence_list: validEvidence },
      { query: "Q", answer: "A", question_type: "null_query", evidence_list: validEvidence },
      { query: "Q one", answer: "A", question_type: "x", evidence_list: [validEvidence[0]] },
      {
        query: "Q missing",
        answer: "A",
        question_type: "x",
        evidence_list: [validEvidence[0], { url: "u9", title: "no", fact: "F" }],
      },
      {
        query: "Q mismatch",
        answer: "A",
        question_type: "x",
        evidence_list: [...validEvidence, { url: "u9", title: "no", fact: "F" }],
      },
    ];
    const dataset = multiHopRagToSamples(queries, corpus, 10, 1);
    expect(dataset.corpus).toStrictEqual([
      { path: "doc-000.md", title: "T1", url: "u1", text: "# T1\n\nB1" },
      { path: "doc-001.md", title: "T2", url: "u2", text: "# T2\n\nB2" },
    ]);
    expect(dataset.samples).toHaveLength(1);
    expect(dataset.samples[0]).toStrictEqual({
      id: "mhrag-0001",
      question: "Q good",
      answer: "A good",
      kind: "multi-hop",
      evidence: [
        { docPath: "doc-000.md", title: "T1", url: "u1", fact: "F1" },
        { docPath: "doc-001.md", title: "T2", url: "u2", fact: "F2" },
      ],
      sourceRef: "multihoprag#1",
    });
  });

  test("parseEvidencePages 括号、空白、逗号与整数下界", () => {
    expect(parseEvidencePages(" [5] ")).toStrictEqual([5]);
    expect(parseEvidencePages("[1]")).toStrictEqual([1]);
    expect(parseEvidencePages(" (5)")).toStrictEqual([]);
    expect(parseEvidencePages("[5, 6")).toStrictEqual([]);
    expect(parseEvidencePages("(5]")).toStrictEqual([]);
    expect(parseEvidencePages("[5)")).toStrictEqual([]);
    expect(parseEvidencePages("[5, 6]")).toStrictEqual([5, 6]);
    expect(parseEvidencePages("[0]")).toStrictEqual([]);
  });

  test("parseMmlongDocRows 坏输入、字段保留与来源解析", () => {
    expect(() => parseMmlongDocRows(null)).toThrow("MMLongBench-Doc 响应缺 rows");
    expect(() => parseMmlongDocRows({})).toThrow("MMLongBench-Doc 响应缺 rows");
    const good = {
      doc_id: "d1",
      doc_type: "Paper",
      question: "Q?",
      answer: "A",
      evidence_pages: "[1]",
      evidence_sources: "['Chart']",
      answer_format: "Float",
    };
    const rows = parseMmlongDocRows({
      rows: [
        null,
        {},
        { row: null },
        { row: { ...good, doc_id: "" } },
        { row: { ...good, question: "" } },
        { row: { ...good, answer: "" } },
        { row: good },
      ],
    });
    expect(rows).toStrictEqual([
      {
        docId: "d1",
        docType: "Paper",
        question: "Q?",
        answer: "A",
        evidencePages: [1],
        evidenceSources: ["Chart"],
        answerFormat: "Float",
      },
    ]);
    const sourceRow = (evidenceSources: string) =>
      parseMmlongDocRows({
        rows: [{ row: { ...good, evidence_sources: evidenceSources } }],
      })[0]?.evidenceSources;
    expect(sourceRow("x 'a'")).toStrictEqual([]);
    expect(sourceRow("['a'")).toStrictEqual([]);
    expect(sourceRow("( 'a']")).toStrictEqual([]);
    expect(sourceRow("['a')")).toStrictEqual([]);
    expect(sourceRow("('a']")).toStrictEqual([]);
    expect(sourceRow("['a']")).toStrictEqual(["a"]);
    expect(sourceRow("['A', 'B']")).toStrictEqual(["A", "B"]);
    const fixtureRows = parseMmlongDocRows(fixture("mmlongdoc-rows.json"));
    expect(fixtureRows.map((row) => row.evidenceSources)).toStrictEqual([
      ["Pure-text (Plain-text)"],
      [],
      ["Chart"],
    ]);
  });

  test("answersOf 列表答案与非列表/无引号答案", () => {
    const row = {
      docId: "d",
      docType: "t",
      question: "q",
      answer: "['White', '10%']",
      evidencePages: [1],
      evidenceSources: [],
      answerFormat: "List",
    };
    expect(answersOf(row)).toStrictEqual(["White", "10%"]);
    expect(answersOf({ ...row, answer: "['A', 'B']", answerFormat: "None" })).toStrictEqual([
      "['A', 'B']",
    ]);
    expect(answersOf({ ...row, answer: "prefix 'A']", answerFormat: "List" })).toStrictEqual([
      "prefix 'A']",
    ]);
    expect(answersOf({ ...row, answer: "['A' suffix", answerFormat: "List" })).toStrictEqual([
      "['A' suffix",
    ]);
    expect(answersOf({ ...row, answer: "[]" })).toStrictEqual(["[]"]);
    expect(answersOf({ ...row, answer: "18.29%", answerFormat: "Float" })).toStrictEqual([
      "18.29%",
    ]);
  });

  test("mmlongDocToSamples 过滤空白/not answerable/无页并保留 id 与 sourceRef", () => {
    const base = {
      docId: "doc-a.pdf",
      docType: "t",
      question: "q",
      answer: "A",
      evidencePages: [1],
      evidenceSources: [],
      answerFormat: "Float",
    };
    const rows = [
      base,
      { ...base, answer: "", docId: "empty" },
      { ...base, answer: "   ", docId: "ws" },
      { ...base, answer: " Not answerable ", docId: "na" },
      { ...base, answer: "Not Answerable", docId: "NA" },
      { ...base, evidencePages: [], docId: "nopages" },
    ];
    const samples = mmlongDocToSamples(rows, { limit: 10, seed: 1 });
    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({
      id: "mmlong-0001",
      sourceRef: "mmlongdoc#1",
      kind: "fact",
      answers: ["A"],
    });
    const fixtureSamples = mmlongDocToSamples(parseMmlongDocRows(fixture("mmlongdoc-rows.json")), {
      limit: 10,
      seed: 1,
    });
    expect(fixtureSamples.map((sample) => sample.sourceRef)).toStrictEqual([
      "mmlongdoc#1",
      "mmlongdoc#3",
    ]);
  });

  test("resolveEvidenceUnitId 先子串再 4-gram，含标点与无重叠", () => {
    expect(
      resolveEvidenceUnitId("alpha", [
        { id: "u-first", text: "zzz" },
        { id: "u-second", text: "alpha" },
      ]),
    ).toBe("u-second");
    expect(
      resolveEvidenceUnitId("alpha beta gamma delta.", [
        { id: "u-B", text: "x beta gamma delta!" },
        { id: "u-A", text: "alpha beta gamma delta omega" },
      ]),
    ).toBe("u-A");
    expect(
      resolveEvidenceUnitId("ab c d e.", [
        { id: "u-wrong", text: "a bc d e" },
        { id: "u-right", text: "ab c d e f" },
      ]),
    ).toBe("u-right");
  });

  test("splitZhSentences 保留区间与 trim，末尾无标点也成句", () => {
    expect(splitZhSentences("第一句。尾巴").map((item) => item.text)).toStrictEqual([
      "第一句。",
      "尾巴",
    ]);
    expect(splitZhSentences("   \n第二句。")).toStrictEqual([
      { start: 4, end: 8, text: "第二句。" },
    ]);
    expect(splitZhSentences("  第二句。  ")).toStrictEqual([
      { start: 0, end: 6, text: "第二句。" },
    ]);
  });

  test("parseCmrcRows 坏输入、过滤非法字段与数字 answer_start", () => {
    expect(() => parseCmrcRows(null)).toThrow("CMRC2018 响应缺 rows");
    expect(() => parseCmrcRows({})).toThrow("CMRC2018 响应缺 rows");
    const good = {
      id: "x",
      context: "ctx",
      question: "问",
      answers: { text: ["X", 7], answer_start: [9, "bad", null] },
    };
    const rows = parseCmrcRows({
      rows: [
        null,
        {},
        { row: null },
        { row: { ...good, id: "" } },
        { row: { ...good, context: "" } },
        { row: { ...good, question: "" } },
        { row: { ...good, answers: { text: [] } } },
        { row: good },
      ],
    });
    expect(rows).toStrictEqual([
      { id: "x", context: "ctx", question: "问", answers: ["X"], answerStarts: [9] },
    ]);
    expect(
      parseCmrcRows({
        rows: [
          {
            row: {
              ...good,
              id: "y",
              answers: { text: ["Y"], answer_start: "bad" },
            },
          },
        ],
      }),
    ).toStrictEqual([
      { id: "y", context: "ctx", question: "问", answers: ["Y"], answerStarts: [] },
    ]);
  });

  test("parseDuReaderRobust 坏输入与坏 qa 行过滤", () => {
    expect(() => parseDuReaderRobust(null)).toThrow("DuReader_robust JSON 缺 data");
    expect(() => parseDuReaderRobust({})).toThrow("DuReader_robust JSON 缺 data");
    const qa = {
      id: "d1",
      question: "问",
      answers: [null, { text: "", answer_start: 0 }, { text: "X", answer_start: 5 }, { text: "Y" }],
    };
    const rows = parseDuReaderRobust({
      data: [
        null,
        {},
        { paragraphs: null },
        {
          paragraphs: [
            null,
            {},
            { context: "", qas: [qa] },
            {
              context: "ctx",
              qas: [
                null,
                { id: "", question: "q", answers: [{ text: "A" }] },
                { id: "q", question: "", answers: [{ text: "A" }] },
                { id: "q", question: "q", answers: [] },
                qa,
              ],
            },
          ],
        },
      ],
    });
    expect(rows).toStrictEqual([
      { id: "d1", context: "ctx", question: "问", answers: ["X", "Y"], answerStarts: [5, -1] },
    ]);
  });

  test("空答案即使 answer_start 落在文内也不进入样本", () => {
    const rows = parseCmrcRows({
      rows: [
        {
          row: {
            id: "empty-answer",
            context: "甲乙丙丁。",
            question: "问？",
            answers: { text: [""], answer_start: [3] },
          },
        },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.answers).toStrictEqual([""]);
    expect(rows[0]?.answerStarts).toStrictEqual([3]);
    expect(zhQaToSamples(rows, 10, 1, "cmrc2018")).toStrictEqual([]);
  });

  test("zhQaToSamples span 定位、gold 句边界与样例字段", () => {
    const row = (context: string, answers: string[], answerStarts: number[]) => ({
      id: "q",
      context,
      question: "问？",
      answers,
      answerStarts,
    });
    const base = zhQaToSamples(
      [row("爬行垫根据材质分为XPE垫与EPE垫。其中XPE垫品质较好。", ["XPE垫"], [9])],
      10,
      1,
      "cmrc2018",
    );
    expect(base).toHaveLength(1);
    expect(base[0]).toStrictEqual({
      id: "cmrc2018-0001",
      question: "问？",
      answer: "XPE垫",
      kind: "fact",
      context: [
        { path: "s00.md", title: "cmrc2018 sentence 1", text: "爬行垫根据材质分为XPE垫与EPE垫。" },
        { path: "s01.md", title: "cmrc2018 sentence 2", text: "其中XPE垫品质较好。" },
      ],
      goldPaths: ["s00.md"],
      sourceRef: "cmrc2018#q",
    });

    // 后面的合法 answer_start 与前面同形答案：优先用 answer_start 定位。
    expect(
      zhQaToSamples([row("X 甲。乙 X。", ["X"], [6])], 10, 1, "cmrc2018")[0]?.goldPaths,
    ).toStrictEqual(["s01.md"]);
    // answer_start 指向片 mismatch 时退回 indexOf，仍命中后一句。
    expect(
      zhQaToSamples([row("乙。X。", ["X"], [0])], 10, 1, "cmrc2018")[0]?.goldPaths,
    ).toStrictEqual(["s01.md"]);
    // 负的 answer_start 不当有效位置：即便切片碰巧相等也退回 indexOf。
    expect(
      zhQaToSamples([row("b。xb", ["x"], [-2])], 10, 1, "cmrc2018")[0]?.goldPaths,
    ).toStrictEqual(["s01.md"]);
    // 仅 answer_start 为 0 也照常定位。
    expect(
      zhQaToSamples([row("X 甲。乙 X。", ["X"], [0])], 10, 1, "cmrc2018")[0]?.goldPaths,
    ).toStrictEqual(["s00.md"]);
    // 退到 indexOf 的 end 必须按加长度算。
    expect(
      zhQaToSamples([row("甲乙丙。", ["乙丙"], [-1])], 10, 1, "cmrc2018")[0]?.goldPaths,
    ).toStrictEqual(["s00.md"]);
    // 无重叠句（答案落在换行里）不出样。
    expect(zhQaToSamples([row("甲\n\n乙", ["\n"], [2])], 10, 1, "cmrc2018")).toStrictEqual([]);
    // 纯标点上下文与标点答案断句为空，早退返回空样本。
    expect(zhQaToSamples([row("。。", ["。"], [0])], 10, 1, "cmrc2018")).toStrictEqual([]);
    // 句边界：重叠判定是严格小于 / 大于。
    expect(
      zhQaToSamples([row("甲乙。丙丁。", ["乙。"], [1])], 10, 1, "cmrc2018")[0]?.goldPaths,
    ).toStrictEqual(["s00.md"]);
    expect(
      zhQaToSamples([row("甲乙。丙丁。", ["丙"], [3])], 10, 1, "cmrc2018")[0]?.goldPaths,
    ).toStrictEqual(["s01.md"]);
    expect(
      zhQaToSamples([row("甲乙。丙丁。", ["丙丁"], [3])], 10, 1, "cmrc2018")[0]?.goldPaths,
    ).toStrictEqual(["s01.md"]);
  });
});

describe("HotpotQA Recall@8 段级与句级指标", () => {
  test("段级 Recall@8 只看 top-8，无 gold 记满分", () => {
    const evidence = Array.from({ length: 9 }, (_, index) => `u${index}`);
    expect(evidenceRecallAtKOf(evidence, ["u0", "u7"])).toBe(1);
    expect(evidenceRecallAtKOf(evidence, ["u0", "u8"])).toBe(0.5);
    expect(evidenceRecallAtKOf(evidence, ["u8"])).toBe(0);
    expect(evidenceRecallAtKOf(evidence, ["missing", "u0", "u0"])).toBe(0.5);
    expect(evidenceRecallAtKOf([], [])).toBe(1);
    expect(evidenceRecallAtKOf(evidence, ["u0"], 1)).toBe(1);
    expect(evidenceRecallAtKOf(evidence, ["u1"], 1)).toBe(0);
  });

  test("句级匹配去标点空白并只认对应标题段落", () => {
    expect(normalizeSentenceText("  The (Quick) Fox — jumps!  ")).toBe("the quick fox jumps");
    const evidence = [
      { title: "Alpha", text: "Alpha! The quick, brown fox jumps." },
      { title: "Beta", text: "The quick, brown fox jumps." },
    ];
    const gold = [
      { title: "Alpha", text: "The quick brown fox jumps." },
      { title: "Alpha", text: "The lazy dog sleeps." },
    ];
    expect(sentenceRecallAtKOf(evidence, gold)).toBe(0.5);
    expect(sentenceRecallAtKOf(evidence, [{ title: "Beta", text: "quick brown fox" }])).toBe(1);
    expect(sentenceRecallAtKOf(evidence, [{ title: "Beta", text: "lazy dog" }])).toBe(0);
    expect(sentenceRecallAtKOf(evidence, [])).toBe(1);
    expect(sentenceRecallAtKOf(evidence, [{ title: "Alpha", text: "  " }])).toBe(0);
    expect(sentenceRecallAtKOf(evidence, [{ title: "Alpha", text: "quick brown" }], 0)).toBe(0);
  });

  test("hotpotRecallScoresOf 按臂宏平均并列出漏段漏句", () => {
    const questions = new Map([
      [
        "q1",
        {
          id: "q1",
          goldUnitIds: ["u1", "u2"],
          goldSentences: [
            { title: "Alpha", sentId: 0, text: "Alpha sentence one." },
            { title: "Alpha", sentId: 2, text: "Alpha sentence two." },
            { title: "Beta", sentId: 0, text: "Beta sentence." },
          ],
        },
      ],
      [
        "q2",
        {
          id: "q2",
          goldUnitIds: [],
          goldSentences: [],
        },
      ],
    ]);
    const evidence = new Map([
      ["u1", { title: "Alpha", text: "Alpha sentence one. Alpha sentence two." }],
      ["u2", { title: "Beta", text: "Beta sentence." }],
      ["u3", { title: "Other", text: "Beta sentence." }],
      ["u4", { title: "Extra", text: "noise" }],
    ]);
    const turns = [
      { arm: "SAG-1", questionId: "q1", evidenceUnitIds: ["u1", "u2"] },
      { arm: "SAG-1", questionId: "q2", evidenceUnitIds: [] },
      { arm: "Bitter-3", questionId: "q1", evidenceUnitIds: ["u1", "u3"] },
      { arm: "Bitter-3", questionId: "q2", evidenceUnitIds: ["u1"] },
      { arm: "Bitter-3", questionId: "missing", evidenceUnitIds: [] },
    ];
    const scores = hotpotRecallScoresOf(turns, questions, evidence);
    const sag = scores.find((item) => item.arm === "SAG-1");
    expect(sag).toStrictEqual({
      arm: "SAG-1",
      turns: 2,
      paragraphRecallAt8: 1,
      sentenceRecallAt8: 1,
      misses: [],
    });
    const bitter = scores.find((item) => item.arm === "Bitter-3");
    expect(bitter?.turns).toBe(3);
    expect(bitter?.paragraphRecallAt8).toBe(0.75);
    expect(bitter?.sentenceRecallAt8).toBeCloseTo(5 / 6);
    expect(bitter?.misses).toStrictEqual([
      {
        questionId: "q1",
        missingUnits: [{ unitId: "u2", title: "Beta" }],
        missingSentences: [{ title: "Beta", sentId: 0, text: "Beta sentence." }],
      },
    ]);

    const noMeta = hotpotRecallScoresOf(
      [{ arm: "A", questionId: "missing", evidenceUnitIds: ["u1"] }],
      questions,
      evidence,
    );
    expect(noMeta).toStrictEqual([
      { arm: "A", turns: 1, paragraphRecallAt8: 0, sentenceRecallAt8: 0, misses: [] },
    ]);
  });

  test("hotpotRecallScoresOf 截断 top-k、忽略缺证据 unit 并记录单边缺失", () => {
    const questions = new Map([
      ["q-trunc", { id: "q-trunc", goldUnitIds: ["u9"], goldSentences: [] }],
      [
        "q-sentence",
        {
          id: "q-sentence",
          goldUnitIds: ["u1"],
          goldSentences: [{ title: "One", sentId: 0, text: "Absent sentence." }],
        },
      ],
    ]);
    const evidence = new Map([["u1", { title: "One", text: "Present sentence." }]]);
    const turns = [
      {
        arm: "A",
        questionId: "q-trunc",
        evidenceUnitIds: ["u1", "u2", "u3", "u4", "u5", "u6", "u7", "u8", "u9"],
      },
      { arm: "A", questionId: "q-sentence", evidenceUnitIds: ["u1"] },
    ];
    expect(hotpotRecallScoresOf(turns, questions, evidence)).toStrictEqual([
      {
        arm: "A",
        turns: 2,
        paragraphRecallAt8: 0.5,
        sentenceRecallAt8: 0.5,
        misses: [
          {
            questionId: "q-trunc",
            missingUnits: [{ unitId: "u9", title: "" }],
            missingSentences: [],
          },
          {
            questionId: "q-sentence",
            missingUnits: [],
            missingSentences: [{ title: "One", sentId: 0, text: "Absent sentence." }],
          },
        ],
      },
    ]);
  });
});

describe("非数组字段与空答案兜底", () => {
  test("字符串数组字段不是数组时按空数组处理", () => {
    const base = {
      id: "h",
      question: "Q?",
      answer: "A",
      supporting_facts: { title: ["Alpha", "Beta"] },
      context: { title: ["Alpha", "Beta"], sentences: [["a"], ["b"]] },
    };
    expect(
      parseHotpotRows({ rows: [{ row: { ...base, supporting_facts: { title: "oops" } } }] }),
    ).toStrictEqual([]);
    expect(
      parseHotpotRows({ rows: [{ row: { ...base, context: { title: "oops", sentences: [] } } }] }),
    ).toStrictEqual([]);
    expect(
      parseHotpotRows({
        rows: [
          {
            row: {
              ...base,
              context: { title: ["Alpha", "Beta"], sentences: "oops" },
            },
          },
        ],
      }),
    ).toStrictEqual([
      {
        id: "h",
        question: "Q?",
        answer: "A",
        supportingTitles: ["Alpha", "Beta"],
        context: [
          { title: "Alpha", text: "" },
          { title: "Beta", text: "" },
        ],
      },
    ]);
    expect(
      parseHotpotRows({
        rows: [
          {
            row: {
              ...base,
              context: { title: ["Alpha", "Beta"], sentences: ["oops", "also"] },
            },
          },
        ],
      }),
    ).toStrictEqual([
      {
        id: "h",
        question: "Q?",
        answer: "A",
        supportingTitles: ["Alpha", "Beta"],
        context: [
          { title: "Alpha", text: "" },
          { title: "Beta", text: "" },
        ],
      },
    ]);
  });

  test("MultiHop 缺 evidence_list 与 DuReader 缺 answers 时跳过", () => {
    const dataset = multiHopRagToSamples(
      [{ query: "Q", answer: "A", question_type: "bridge" }],
      [{ url: "u", title: "T", body: "B" }],
      10,
      1,
    );
    expect(dataset.samples).toStrictEqual([]);
    expect(
      parseDuReaderRobust({
        data: [
          {
            title: "t",
            paragraphs: [
              {
                context: "甲。",
                qas: [{ id: "d1", question: "问？", answers: "oops" }],
              },
            ],
          },
        ],
      }),
    ).toStrictEqual([]);
  });

  test("答案为空的 zhQa 行不进入样本", () => {
    expect(
      zhQaToSamples(
        [
          {
            id: "q",
            context: "Stryker was here!",
            question: "问？",
            answers: [],
            answerStarts: [],
          },
        ],
        10,
        1,
        "cmrc2018",
      ),
    ).toStrictEqual([]);
  });
});
