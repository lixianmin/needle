import { describe, expect, test } from "bun:test";

import {
  chunkOf,
  DEFAULT_CHUNK_CHARS,
  DEFAULT_OVERLAP_CHARS,
  MAX_CHUNK_CHARS,
  MIN_CHUNK_CHARS,
  overlapCharsOf,
} from "../src/agent-tools/sag/chunker.js";

/** 长段：同一句重复 n 遍，句子长度 23 字（远小于 400 的下限片长）。 */
function longText(repeat: number): string {
  return Array.from({ length: repeat }, () => "结构化切片按句子边界切，相邻片留重叠。").join("");
}

/** 一片正文的最后一整句：重叠必须整句取自前片末尾。 */
function lastSentenceOf(body: string): string {
  return body.split(/(?<=。)/).at(-1) ?? "";
}

describe("结构切块", () => {
  test("短文本一片：正文原样、heading 是传入的标题路径、位置是页码", () => {
    const chunks = chunkOf({ text: "短句一。短句二。", headingPath: "第 1 章", page: 7 });

    expect(chunks).toStrictEqual([
      { heading: "第 1 章", body: "短句一。短句二。", ord: 0, position: "7" },
    ]);
  });

  test("空文本 / 只有空白：一片都不切", () => {
    expect(chunkOf({ text: "" })).toStrictEqual([]);
    expect(chunkOf({ text: "  \n\n \t " })).toStrictEqual([]);
  });

  test("标题行强制切、不跨标题合并，heading 是完整路径（层级按 # 入栈）", () => {
    const text = [
      "# 第 1 章",
      "",
      "甲。",
      "",
      "## 1.1 观察空间",
      "",
      "乙。",
      "",
      "# 第 2 章",
      "",
      "丙。",
    ].join("\n");

    const chunks = chunkOf({ text, page: 3 });

    expect(chunks.map((chunk) => chunk.heading)).toStrictEqual([
      "第 1 章",
      "第 1 章 / 1.1 观察空间",
      "第 2 章",
    ]);
    expect(chunks.map((chunk) => chunk.body)).toStrictEqual(["甲。", "乙。", "丙。"]);
    expect(chunks.map((chunk) => chunk.ord)).toStrictEqual([0, 1, 2]);
  });

  test("传入的标题路径拼在最前：unit 已有的章标题 + 文本里的标题栈", () => {
    const chunks = chunkOf({
      text: "## 1.1.1 观察空间\n\n乙。",
      headingPath: "第 1 章 / 1.1 现代 Agent",
    });

    expect(chunks[0]?.heading).toBe("第 1 章 / 1.1 现代 Agent / 1.1.1 观察空间");
  });

  test("空行是段落切点：两段各成一片，不合并成超长片", () => {
    const first = "甲".repeat(200) + "。";
    const second = "乙".repeat(200) + "。";
    const chunks = chunkOf({ text: `${first}\n\n${second}`, chunkChars: 400 });

    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.body).toBe(first);
    // 第二片以整段乙收尾；开头是上一片末尾的整句（重叠）
    expect(chunks[1]?.body.endsWith(second)).toBe(true);
    expect(chunks[1]?.body.startsWith(first)).toBe(true);
  });
});

describe("按句子切与相邻重叠", () => {
  test("长段只在句子边界切：每片都以句号收尾，长度不超过 chunkChars", () => {
    const text = longText(40);
    const chunks = chunkOf({ text, chunkChars: 400 });

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.body.endsWith("。")).toBe(true);
      expect(Array.from(chunk.body).length).toBeLessThanOrEqual(400);
    }

    expect(text.startsWith(chunks[0]?.body ?? "")).toBe(true);
  });

  test("重叠来自前片末尾的完整句子，长度不超过 overlapChars", () => {
    const text = longText(40);
    const chunks = chunkOf({ text, chunkChars: 400 });
    const [first, second] = chunks;
    const tail = lastSentenceOf(first?.body ?? "");

    expect(second?.body.startsWith(tail)).toBe(true);
    expect(Array.from(tail).length).toBeLessThanOrEqual(DEFAULT_OVERLAP_CHARS);
    // 重叠是整句：去掉前缀剩下的部分仍从句子开头起
    expect(second?.body.slice(tail.length).startsWith("结构化")).toBe(true);
  });

  test("只在同一标题路径内重叠：换标题后的片不带上一节的尾巴", () => {
    const first = "甲".repeat(60) + "。";
    const second = "乙".repeat(10) + "。";
    const chunks = chunkOf({
      text: `# 第 1 章\n\n${first}\n\n# 第 2 章\n\n${second}`,
      chunkChars: 400,
    });

    expect(chunks.map((chunk) => chunk.body)).toStrictEqual([first, second]);
  });

  test("overlapChars 显式传更小的值：只留最后一句（整句优先于长度上限）", () => {
    const text = longText(40);
    const chunks = chunkOf({ text, chunkChars: 400, overlapChars: 10 });
    const tail = lastSentenceOf(chunks[0]?.body ?? "");

    expect(chunks[1]?.body.startsWith(tail)).toBe(true);
  });
});

describe("原子块", () => {
  test("代码围栏整块不切：超过 chunkChars 也留成一片", () => {
    const code = Array.from(
      { length: 60 },
      (_, index) => `const value${String(index)} = ${String(index)};`,
    ).join("\n");
    const fence = `\`\`\`ts\n${code}\n\`\`\``;
    const chunks = chunkOf({ text: `说明段。\n\n${fence}\n\n收尾段。`, chunkChars: 400 });

    expect(chunks).toHaveLength(3);
    expect(chunks[0]?.body).toBe("说明段。");
    // 围栏整块（含两端的标记与全部行）在一片里，没有按句子切开
    expect(chunks[1]?.body.endsWith(fence)).toBe(true);
    expect(chunks[2]?.body.endsWith("收尾段。")).toBe(true);
  });

  test("上片以围栏收尾：下片前缀等于上片尾部，分隔符不丢", () => {
    const fence = ["```ts", "const value = 1;", "```"].join("\n");
    const long = "甲".repeat(300) + "。";
    const chunks = chunkOf({ text: `说明。\n\n${fence}\n\n${long}`, chunkChars: 400 });
    const [first, second] = chunks;

    expect(first?.body).toBe(`说明。\n\n${fence}`);
    // 重叠前缀是上片的字面尾部（含块之间的空行），不是把围栏标记粘在句尾
    expect(second?.body.startsWith(`${first?.body ?? ""}\n\n`)).toBe(true);
    expect(second?.body.includes("。```")).toBe(false);
  });

  test("上片以表格收尾：下片不以表格之前的句子开头", () => {
    const before = "甲".repeat(200) + "。";
    const table = ["| 列一 | 列二 |", "| --- | --- |"].join("\n");
    const after = "乙".repeat(200) + "。";
    const chunks = chunkOf({ text: `${before}\n\n${table}\n\n${after}`, chunkChars: 400 });

    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.body).toBe(`${before}\n\n${table}`);
    // 表格之后的那片不从「表格之前的整段」起头：原子块收尾的片不参与重叠
    expect(chunks[1]?.body).toBe(after);
  });

  test("短围栏不单独成片：与相邻段落同片，块内容完整", () => {
    const fence = ["```ts", "const value = 1;", "```"].join("\n");
    const chunks = chunkOf({ text: `前段。\n\n${fence}\n\n后段。`, chunkChars: 400 });

    expect(chunks.map((chunk) => chunk.body)).toStrictEqual([`前段。\n\n${fence}\n\n后段。`]);
  });

  test("短表格不单独成片：与相邻段落同片，块内容完整", () => {
    const table = ["| 列一 | 列二 |", "| --- | --- |", "| 甲 | 乙 |"].join("\n");
    const chunks = chunkOf({ text: `前段。\n\n${table}\n\n后段。`, chunkChars: 400 });

    expect(chunks.map((chunk) => chunk.body)).toStrictEqual([`前段。\n\n${table}\n\n后段。`]);
  });

  test("超限表格整块独占一片：不按句子切、也不被切断", () => {
    const rows = Array.from(
      { length: 40 },
      (_, index) => `| 行 ${String(index)} | 值 ${String(index)} |`,
    );
    const table = ["| 列一 | 列二 |", "| --- | --- |", ...rows].join("\n");
    const chunks = chunkOf({ text: `前段。\n\n${table}\n\n后段。`, chunkChars: 400 });

    expect(chunks.map((chunk) => chunk.body)).toStrictEqual(["前段。", table, "后段。"]);
  });

  test("短公式与相邻段落同片：$$ 块不切", () => {
    const formula = ["$$", "f(x) = a x^2 + b x + c", "$$"].join("\n");
    const chunks = chunkOf({ text: `前段。\n\n${formula}\n\n后段。`, chunkChars: 400 });

    expect(chunks.map((chunk) => chunk.body)).toStrictEqual([`前段。\n\n${formula}\n\n后段。`]);
  });
});

describe("参数边界", () => {
  test("chunkChars 400 / 12000 合法，越界拒绝", () => {
    expect(chunkOf({ text: "甲。", chunkChars: MIN_CHUNK_CHARS })).toHaveLength(1);
    expect(chunkOf({ text: "甲。", chunkChars: MAX_CHUNK_CHARS })).toHaveLength(1);
    expect(() => chunkOf({ text: "甲。", chunkChars: MIN_CHUNK_CHARS - 1 })).toThrow();
    expect(() => chunkOf({ text: "甲。", chunkChars: MAX_CHUNK_CHARS + 1 })).toThrow();
    expect(() => chunkOf({ text: "甲。", chunkChars: 512.5 })).toThrow();
    expect(DEFAULT_CHUNK_CHARS).toBe(512);
  });

  test("chunkChars < 160 时重叠归零（上游规则，本仓 400 下限之外仍保留）", () => {
    expect(overlapCharsOf(120, DEFAULT_OVERLAP_CHARS)).toBe(0);
    expect(overlapCharsOf(DEFAULT_CHUNK_CHARS, DEFAULT_OVERLAP_CHARS)).toBe(DEFAULT_OVERLAP_CHARS);
  });

  test("overlapChars 不能为负、不能吃掉整片", () => {
    expect(() => overlapCharsOf(512, -1)).toThrow();
    expect(() => chunkOf({ text: "甲。", overlapChars: 512 })).toThrow();
  });
});
