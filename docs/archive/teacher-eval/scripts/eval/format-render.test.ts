/** 浏览器渲染模块的纯函数单测（spec 12-18T11-50 任务 1.1 / 1.4）：文档装配、结构摘要、可见字数。 */
import { describe, expect, test } from "bun:test";

import {
  EMPTY_STRUCTURE,
  renderDocumentHtmlOf,
  renderIframeTargetIdOf,
  structureSummaryTextOf,
  visibleCharsOf,
} from "./format-render.ts";

describe("format-render 纯函数", () => {
  test("结构摘要文本固定字段顺序；空结构全 0", () => {
    expect(structureSummaryTextOf(EMPTY_STRUCTURE)).toBe(
      "标题 0 · 列表 0 · 表格 0 · 图 0 · 交互控件 0 · 可见字数 0",
    );
    expect(
      structureSummaryTextOf({
        headings: 2,
        lists: 1,
        tables: 3,
        figures: 4,
        interactiveControls: 5,
        visibleChars: 6,
      }),
    ).toBe("标题 2 · 列表 1 · 表格 3 · 图 4 · 交互控件 5 · 可见字数 6");
  });

  test("可见字数：空白压成一个空格并 trim，按码点计", () => {
    expect(visibleCharsOf("  甲\n\n乙  丙 ")).toBe(5);
    expect(visibleCharsOf("")).toBe(0);
    expect(visibleCharsOf("😀 A")).toBe(3);
  });

  test("iframe target 只认父 frame 匹配的 sandbox iframe；缺父 id 时限定 about:srcdoc", () => {
    expect(
      renderIframeTargetIdOf(
        [
          { targetId: "other", type: "page", parentId: "main", url: "about:blank" },
          { targetId: "child", type: "iframe", parentId: "main", url: "about:srcdoc" },
          { targetId: "stranger", type: "iframe", parentId: "other", url: "about:srcdoc" },
        ],
        "main",
      ),
    ).toBe("child");
    expect(
      renderIframeTargetIdOf([{ targetId: "child", type: "iframe", parentId: "other" }], "main"),
    ).toBeNull();
    expect(
      renderIframeTargetIdOf(
        [
          { targetId: "blank", type: "iframe", url: "about:blank" },
          { targetId: "srcdoc", type: "iframe", url: "about:srcdoc" },
        ],
        "main",
      ),
    ).toBe("srcdoc");
    expect(renderIframeTargetIdOf([], "main")).toBeNull();
  });

  test("current 走 Markdown 预渲染；html 走 sandbox iframe srcdoc 且转义内容", () => {
    const current = renderDocumentHtmlOf({
      format: "current",
      answer: "结论。\n\n:::steps\n1 | 检索 | 先找原文\n:::",
    });
    expect(current).toContain('class="md-steps"');
    expect(current).not.toContain("<iframe");
    expect(current).toContain("<style>");

    const html = renderDocumentHtmlOf({
      format: "html",
      answer: '<p onclick="x()">结论</p><script>alert("[u-1]")</script>',
    });
    expect(html).toContain(
      '<iframe id="answer-frame" sandbox="allow-scripts" srcdoc="&lt;p onclick=&quot;x()&quot;&gt;结论&lt;/p&gt;',
    );
    expect(html).not.toContain("allow-same-origin");
    expect(html).toContain("#answer-frame { display: block;");
  });
});
