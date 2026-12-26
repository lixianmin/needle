import { describe, expect, test } from "bun:test";

import { Tokenizer } from "../src/agent-tools/sag/tokenizer.js";

describe("Tokenizer", () => {
  test("中文按词切，不产跨词二元组", () => {
    const tokens = new Tokenizer({ language: "zh" }).tokenize("书中把工具是怎么划分的");

    expect(tokens).toContain("工具");
    expect(tokens).toContain("划分");
    expect(tokens).not.toContain("把工");
    expect(tokens).not.toContain("具是");
    expect(tokens).not.toContain("么划");
  });

  test("中文长句切成词，不切单字", () => {
    const tokens = new Tokenizer({ language: "zh" }).tokenize(
      "感知工具是 Agent 主动获取信息的方式",
    );

    expect(tokens).toContain("感知");
    expect(tokens).toContain("工具");
    expect(tokens).toContain("获取");
    expect(tokens).toContain("信息");
    expect(tokens).not.toContain("感");
    expect(tokens).not.toContain("知");
    expect(tokens).not.toContain("信");
    expect(tokens).not.toContain("息");
  });

  test("jieba 单独切出的虚词被过滤", () => {
    const tokens = new Tokenizer({ language: "zh" }).tokenize(
      "每 个 些 有 会 不 并 能 要 着 过 吗 呢 吧 啊 哦",
    );

    expect(tokens).toStrictEqual([]);
  });

  test("英文复数与 -ed 归一一对一", () => {
    const tokenizer = new Tokenizer({ language: "en" });

    expect(tokenizer.tokenize("need needs")).toStrictEqual(["need", "need"]);
    expect(tokenizer.tokenize("policies policy")).toStrictEqual(["policy", "policie", "policy"]);
    expect(tokenizer.tokenize("classes boxes buzzes watches dishes")).toStrictEqual([
      "class",
      "box",
      "buzz",
      "watch",
      "dish",
    ]);
    expect(tokenizer.tokenize("divided")).toStrictEqual(["divid"]);
  });

  test("-ed 词干短于 4 不剥：used 不塌成 us", () => {
    const tokenizer = new Tokenizer({ language: "en" });

    expect(tokenizer.tokenize("used")).toStrictEqual(["used"]);
    expect(tokenizer.tokenize("us")).toStrictEqual(["us"]);
  });

  test("中英停用词被过滤，标点不产 token", () => {
    const tokenizer = new Tokenizer({ language: "en" });

    expect(tokenizer.tokenize("the and of ,.!?")).toStrictEqual([]);
    expect(new Tokenizer({ language: "zh" }).tokenize("的了把是，。！？")).toStrictEqual([]);
  });

  test("标点与空白不产 token", () => {
    const tokens = new Tokenizer({ language: "zh" }).tokenize("工具，分类。 \n\t ？");

    expect(tokens).toStrictEqual(["工具", "分类"]);
  });

  test("索引口径产子词、查询口径只留精确词：第八章", () => {
    const tokenizer = new Tokenizer({ language: "zh" });

    expect(tokenizer.tokenize("第八章")).toStrictEqual(["第八", "八章", "第八章"]);
    expect(tokenizer.tokenizeQuery("第八章")).toStrictEqual(["第八章"]);
  });

  test("查询口径丢单字 CJK，词典切出的长词照留", () => {
    const tokenizer = new Tokenizer({ language: "zh" });
    const query = "刚刚提到的那些方法中，有哪些是不能自动化完成的？";

    expect(tokenizer.tokenize(query)).toContain("中");
    expect(tokenizer.tokenizeQuery(query)).not.toContain("中");
    expect(tokenizer.tokenizeQuery("中位数")).toStrictEqual(["中位数"]);
    expect(tokenizer.tokenizeQuery("第八章的工具分类")).toStrictEqual(["第八章", "工具", "分类"]);
  });

  test("归一与停用词两个口径一致", () => {
    const tokenizer = new Tokenizer({ language: "en" });
    const text = "needs policies divided used the and of is";

    expect(tokenizer.tokenizeQuery(text)).toStrictEqual(tokenizer.tokenize(text));
    expect(tokenizer.tokenizeQuery(text)).toStrictEqual([
      "need",
      "policy",
      "policie",
      "divid",
      "used",
    ]);
  });

  test("语言标签只作记录：认不出的标签照常切词", () => {
    const tokenizer = new Tokenizer({ language: "!!" });

    expect(tokenizer.tokenize("Hello")).toStrictEqual(["hello"]);
  });

  test("language getter 返回构造时给的值，缺省 zh", () => {
    expect(new Tokenizer().language).toBe("zh");
    expect(new Tokenizer({ language: "en" }).language).toBe("en");
    expect(new Tokenizer({ language: "zh-Hans" }).language).toBe("zh-Hans");
  });

  test("实例上没有公开的 language 字段", () => {
    const tokenizer = new Tokenizer({ language: "en" });

    expect(Object.keys(tokenizer)).not.toContain("language");
    expect(Object.getOwnPropertyDescriptor(tokenizer, "language")).toBeUndefined();
  });
});
