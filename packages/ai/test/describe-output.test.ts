import { arr, bool, int, lit, obj, opt, str, union } from "@earendil-works/pi-schema";
import { describe, expect, test } from "bun:test";

import { describeOutput } from "../src/agent-tools/lib/describe-output.js";

describe("describeOutput", () => {
  test("标量、必选/可选与缺 description", () => {
    const schema = obj({
      query: str({ description: "搜索词" }),
      count: opt(int({ description: "返回条数" })),
      flag: bool(),
    });

    expect(describeOutput(schema)).toBe(
      "query（string，必选）：搜索词；count（integer，可选）：返回条数；flag（boolean，必选）",
    );
  });

  test("数组展开一层元素字段", () => {
    const schema = obj({
      results: arr(
        obj({
          title: str({ description: "结果标题" }),
          url: str(),
        }),
        { description: "前几条结果" },
      ),
    });

    expect(describeOutput(schema)).toBe(
      "results（array，必选）：前几条结果；results[].title（string，必选）：结果标题；results[].url（string，必选）",
    );
  });

  test("嵌套对象展开一层字段", () => {
    const schema = obj({
      meta: obj(
        {
          pages: int({ description: "页数" }),
          note: opt(str()),
        },
        { description: "元信息" },
      ),
    });

    expect(describeOutput(schema)).toBe(
      "meta（object，必选）：元信息；meta.pages（integer，必选）：页数；meta.note（string，可选）",
    );
  });

  test("深度上限 2：第 3 层只写类型不展开", () => {
    const schema = obj({
      a: obj(
        {
          b: obj({ c: str({ description: "太深的字段" }) }, { description: "第二层对象" }),
        },
        { description: "第一层对象" },
      ),
    });

    const text = describeOutput(schema);

    expect(text).toContain("a（object，必选）：第一层对象");
    expect(text).toContain("a.b（object，必选）：第二层对象");
    expect(text).not.toContain("a.b.c");
  });

  test("字面量 union 按 const 推断类型", () => {
    const schema = obj({
      rounds: union([lit(1), lit(2)]),
    });

    expect(describeOutput(schema)).toBe("rounds（integer，必选）");
  });

  test("标量数组带元素 description，类型写成 元素类型[]", () => {
    const schema = obj({
      queries: arr(str({ description: "一条检索查询" })),
      tags: arr(str({ description: "元素说明" }), { description: "整体说明" }),
    });

    expect(describeOutput(schema)).toBe(
      "queries（string[]，必选）：一条检索查询；tags（string[]，必选）：整体说明",
    );
  });

  test("type 数组、null 与非整数 number 的 const", () => {
    const schema = obj({
      maybe: { type: ["string", "null"], description: "可空" },
      empty: lit(null),
      ratio: lit(1.5),
      name: lit("x"),
    });

    expect(describeOutput(schema)).toBe(
      "maybe（string | null，必选）：可空；empty（null，必选）；ratio（number，必选）；name（string，必选）",
    );
  });
});
