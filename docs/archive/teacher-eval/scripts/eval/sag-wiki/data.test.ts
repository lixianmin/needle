import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import {
  corpusPathOf,
  datasetFromObjects,
  datasetUrlOf,
  downloadSag2Dataset,
  loadSag2Dataset,
  meanMetrics,
  parseCorpus,
  parseQuestions,
  rawPathOf,
  readJson,
  recallOf,
  SAG2_DATA_ROOT,
  SAG2_HIPPORAG_BASE,
} from "./data.ts";

const hotpotCorpus = [
  { idx: 0, title: "Alpha", text: "Alpha is a place." },
  { idx: 1, title: "Beta", text: "Beta is a thing." },
];

const hotpotSamples = [
  {
    _id: "q1",
    question: "What is Alpha and Beta?",
    supporting_facts: [
      ["Alpha", 0],
      ["Beta", 0],
    ],
    context: [
      ["Alpha", ["Alpha is a place."]],
      ["Beta", ["Beta is a thing."]],
    ],
  },
];

describe("SAG2 数据集加载", () => {
  test("parseCorpus 按 title\\ntext 去重，保留 docKey 与原文", () => {
    const docs = parseCorpus(
      [
        { title: " Alpha ", text: "same" },
        { title: "Alpha", text: "same" },
        { title: "Beta", text: "other" },
      ],
      "hotpotqa",
    );

    expect(docs).toHaveLength(2);
    expect(docs[0]?.fullDoc).toBe("Alpha\nsame");
    expect(docs[1]?.docKey).toBe("hotpotqa-2");
  });

  test("parseCorpus 拒绝非数组与空 title/text", () => {
    expect(() => parseCorpus({}, "hotpotqa")).toThrow(/不是数组/u);
    expect(() => parseCorpus([{ title: "", text: "x" }], "hotpotqa")).toThrow(/缺 title/u);
    expect(() => parseCorpus([{ title: "A", text: "  " }], "hotpotqa")).toThrow(/缺 title/u);
  });

  test("parseCorpus 跳过非对象行并按原位置编号", () => {
    const docs = parseCorpus(
      [null, 7, "x", [], { title: " A ", text: " body " }, { title: "B", text: "b" }],
      "musique",
    );

    expect(docs).toStrictEqual([
      { docKey: "musique-4", title: "A", text: " body ", fullDoc: "A\n body " },
      { docKey: "musique-5", title: "B", text: "b", fullDoc: "B\nb" },
    ]);
  });

  test("路径与下载 URL 由 name / kind / root 拼出", () => {
    expect(rawPathOf("hotpotqa")).toBe(`${SAG2_DATA_ROOT}/hotpotqa.json`);
    expect(rawPathOf("musique", "/tmp/root")).toBe("/tmp/root/musique.json");
    expect(corpusPathOf("2wikimultihopqa")).toBe(`${SAG2_DATA_ROOT}/2wikimultihopqa_corpus.json`);
    expect(corpusPathOf("hotpotqa", "/x")).toBe("/x/hotpotqa_corpus.json");
    expect(datasetUrlOf("hotpotqa", "questions")).toBe(`${SAG2_HIPPORAG_BASE}/hotpotqa.json`);
    expect(datasetUrlOf("musique", "corpus")).toBe(`${SAG2_HIPPORAG_BASE}/musique_corpus.json`);
  });

  test("HotpotQA gold 用无分隔符连接句子，2Wiki 用空格", () => {
    const hotpot = parseQuestions(hotpotSamples, "hotpotqa");
    expect(hotpot).toStrictEqual([
      {
        id: "q1",
        question: "What is Alpha and Beta?",
        goldDocs: ["Alpha\nAlpha is a place.", "Beta\nBeta is a thing."],
      },
    ]);
    const wiki = parseQuestions(
      [
        {
          _id: "q2",
          question: "q",
          supporting_facts: [["Alpha", 0]],
          context: [["Alpha", ["a.", "b."]]],
        },
      ],
      "2wikimultihopqa",
    );
    expect(wiki[0]?.goldDocs).toStrictEqual(["Alpha\na. b."]);
  });

  test("gold 侧 title 同步 trim：fact/context 标题带空格也能对上语料的 trim 后标题", () => {
    const questions = parseQuestions(
      [
        {
          _id: "q3",
          question: "q",
          supporting_facts: [["Alpha ", 0]],
          context: [[" Alpha ", ["Alpha is a place."]]],
        },
      ],
      "hotpotqa",
    );

    expect(questions[0]?.goldDocs).toStrictEqual(["Alpha\nAlpha is a place."]);
  });

  test("MuSiQue gold 只取 is_supporting 段落并去重", () => {
    const questions = parseQuestions(
      [
        {
          id: "m1",
          question: "q",
          paragraphs: [
            { title: "A", paragraph_text: "one", is_supporting: false },
            { title: "B", paragraph_text: "two", is_supporting: true },
            { title: "B", paragraph_text: "two", is_supporting: true },
          ],
        },
      ],
      "musique",
    );

    expect(questions[0]?.goldDocs).toStrictEqual(["B\ntwo"]);
  });

  test("HotpotQA gold：跳过非数组条目与非 gold 标题，sentences 非数组按空处理", () => {
    const questions = parseQuestions(
      [
        {
          _id: "h1",
          question: "q",
          supporting_facts: [["Alpha ", 0], "bad", [42, 1]],
          context: [
            [" Alpha ", ["a.", 42, "b."]],
            ["Beta", ["x"]],
            "Alpha",
            [42, ["y"]],
            ["Alpha", "notarray"],
          ],
        },
      ],
      "hotpotqa",
    );

    expect(questions[0]?.goldDocs).toStrictEqual(["Alpha\na.b.", "Alpha\n"]);
  });

  test("HotpotQA / 2Wiki：facts 或 context 非数组时按空处理并报缺 gold", () => {
    for (const name of ["hotpotqa", "2wikimultihopqa"] as const) {
      expect(() =>
        parseQuestions([{ _id: "x", question: "q", supporting_facts: null, context: null }], name),
      ).toThrow(/缺 id \/ question \/ gold_docs/u);
    }
  });

  test("parseQuestions 拒绝非数组并跳过非对象题目", () => {
    expect(() => parseQuestions({}, "hotpotqa")).toThrow(/题集不是数组/u);

    const questions = parseQuestions(
      [
        null,
        42,
        "x",
        [],
        {
          _id: "ok",
          question: "q",
          supporting_facts: [["Alpha", 0]],
          context: [["Alpha", ["t"]]],
        },
      ],
      "hotpotqa",
    );

    expect(questions).toHaveLength(1);
    expect(questions[0]?.id).toBe("ok");
  });

  test("2Wiki gold：facts 只收字符串头的数组项、context 逐项过滤，标题同步 trim", () => {
    const questions = parseQuestions(
      [
        {
          _id: "w1",
          question: "q",
          supporting_facts: [["Alpha ", 0], "A", [42, 1]],
          context: [
            [" Alpha ", ["a.", 42, "b."]],
            ["Alpha", "notarray"],
            ["Beta", ["c."]],
            ["A", ["z."]],
            "Alpha",
            [42, ["x"]],
          ],
        },
      ],
      "2wikimultihopqa",
    );

    // 非 facts 标题（Beta/A）不进 gold；非数组 entry（"Alpha"）与数字头 entry（42）被跳过；
    // 句子列表里的非字符串项被过滤，2Wiki 用空格连接。
    expect(questions[0]?.goldDocs).toStrictEqual(["Alpha\na. b.", "Alpha\n"]);
  });

  test("MuSiQue gold：只收 is_supporting 段，title/text 非字符串与空值都排除，text 取 fallback", () => {
    const questions = parseQuestions(
      [
        {
          id: "m1",
          question: "q",
          paragraphs: [
            { title: " B ", paragraph_text: "bt", is_supporting: true },
            { title: "", paragraph_text: "x", is_supporting: true },
            { title: "C", paragraph_text: "", text: "fallback", is_supporting: true },
            { title: "D", paragraph_text: "dt", is_supporting: false },
            { title: "F", paragraph_text: "", is_supporting: true },
            { title: 123, paragraph_text: "t1", is_supporting: true },
            { title: "E", paragraph_text: 42, text: "real", is_supporting: true },
          ],
        },
      ],
      "musique",
    );

    expect(questions[0]?.goldDocs).toStrictEqual(["B\nbt", "C\nfallback", "E\nreal"]);
  });

  test("缺 id/question/gold 直接抛", () => {
    expect(() => parseQuestions([{ id: "x", question: "q" }], "musique")).toThrow(
      /缺 id \/ question \/ gold_docs/u,
    );
  });

  test("datasetFromObjects 组合语料与题集", () => {
    const dataset = datasetFromObjects("hotpotqa", hotpotSamples, hotpotCorpus);

    expect(dataset.name).toBe("hotpotqa");
    expect(dataset.docs).toHaveLength(2);
    expect(dataset.questions).toHaveLength(1);
  });

  test("readJson / loadSag2Dataset 读本地文件，缺文件报错带路径", async () => {
    const root = await mkdtemp(join(tmpdir(), "sag2-data-"));
    try {
      await Bun.write(join(root, "hotpotqa.json"), JSON.stringify(hotpotSamples));
      await Bun.write(join(root, "hotpotqa_corpus.json"), JSON.stringify(hotpotCorpus));

      expect(await readJson(join(root, "hotpotqa.json"))).toStrictEqual(hotpotSamples);
      const dataset = await loadSag2Dataset("hotpotqa", root);
      expect(dataset.name).toBe("hotpotqa");
      expect(dataset.docs).toHaveLength(2);
      expect(dataset.questions).toHaveLength(1);

      const missing = join(root, "missing");
      await expect(loadSag2Dataset("musique", missing)).rejects.toThrow(
        /缺数据文件 .*musique\.json：先跑 --download 下载/u,
      );
      await Bun.write(join(missing, "musique.json"), "[]");
      await expect(loadSag2Dataset("musique", missing)).rejects.toThrow(
        /缺数据文件 .*musique_corpus\.json/u,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("downloadSag2Dataset 跳过已有文件，下载缺失文件并落盘；HTTP 失败抛错", async () => {
    const root = await mkdtemp(join(tmpdir(), "sag2-dl-"));
    const originalFetch = globalThis.fetch;
    try {
      await Bun.write(join(root, "hotpotqa.json"), "[]");
      const calls: string[] = [];
      globalThis.fetch = (async (input: string | URL | Request) => {
        calls.push(String(input));
        return new Response(JSON.stringify(hotpotCorpus), { status: 200 });
      }) as unknown as typeof fetch;

      const downloaded = await downloadSag2Dataset("hotpotqa", root);
      expect(downloaded).toStrictEqual([join(root, "hotpotqa_corpus.json")]);
      expect(calls).toStrictEqual([datasetUrlOf("hotpotqa", "corpus")]);
      expect(await Bun.file(join(root, "hotpotqa_corpus.json")).text()).toBe(
        JSON.stringify(hotpotCorpus),
      );

      expect(await downloadSag2Dataset("hotpotqa", root)).toStrictEqual([]);

      globalThis.fetch = (async () =>
        new Response("busy", { status: 503 })) as unknown as typeof fetch;
      await expect(downloadSag2Dataset("musique", root)).rejects.toThrow(
        /下载 questions 失败 .*：HTTP 503/u,
      );
      await Bun.write(join(root, "musique.json"), "[]");
      await expect(downloadSag2Dataset("musique", root)).rejects.toThrow(
        /下载 corpus 失败 .*：HTTP 503/u,
      );
    } finally {
      globalThis.fetch = originalFetch;
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("SAG2 指标", () => {
  test("Recall@k 按题算 gold 占比，列表先去重", () => {
    const row = recallOf(["a", "b"], ["a", "a", "b", "c"], [1, 2, 5]);

    expect(row["Recall@1"]).toBeCloseTo(0.5);
    expect(row["Recall@2"]).toBe(1);
    expect(row["AllEvidence@1"]).toBe(0);
    expect(row["AllEvidence@2"]).toBe(1);
    expect(row["AllEvidence@5"]).toBe(1);
  });

  test("空 gold 不崩；meanMetrics 逐键宏平均", () => {
    expect(recallOf([], ["a"], [1])).toStrictEqual({
      "Recall@1": 0,
      "AllEvidence@1": 0,
    });
    expect(
      meanMetrics([
        { "Recall@1": 0, "AllEvidence@1": 1 },
        { "Recall@1": 1, "AllEvidence@1": 0 },
      ]),
    ).toStrictEqual({ "Recall@1": 0.5, "AllEvidence@1": 0.5 });
    expect(meanMetrics([])).toStrictEqual({});
  });
});
