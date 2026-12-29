/**
 * 排版对照的客观代理与格式硬计数（spec 12-16T11-45 验收 4）：按臂走各自解析器硬数。
 */
import { describe, expect, test } from "bun:test";

import { answerMetricsOf, sentenceTextOf, TEXT_SHARE_GOAL } from "./format-metrics.ts";
import { hardCheckOf } from "./quality-blind.ts";

describe("sentenceTextOf（句子硬闸去标记）", () => {
  test("current 只去 ::: 标记行与 | 分隔符并保留容器正文；HTML 去标签保留正文", () => {
    const current =
      "结论 [u-1]。\n\n:::steps\n1 | 检索 | 先找原文\n:::\n\n收尾句。\n\n:::tiers\nhigh | 高 | 标题 | 说明\n:::";
    const stripped = sentenceTextOf(current, "current");
    expect(stripped).toContain("结论 [u-1]。");
    expect(stripped).toContain("检索");
    expect(stripped).toContain("high");
    expect(stripped).toContain("收尾句。");
    expect(stripped).not.toContain(":::");
    expect(stripped).not.toContain("|");

    const html =
      '<section class="card"><p>结论 [u-1]。</p><p>收尾句。</p><table><tr><td>格</td></tr></table></section>';
    expect(sentenceTextOf(html, "html").replace(/\s+/gu, " ").trim()).toBe(
      "结论 [u-1]。 收尾句。 格",
    );
  });

  test("HTML 先剥 <style>/<script> 与注释，样式和脚本里的句子/引用不污染统计", () => {
    const html =
      '<style>.x::after{content:"[u-404] 样式句。"}</style><!-- <p>[u-404] 注释句</p> --><script>const a="[u-404] 脚本句。";</script><section><p>结论 [u-1]。</p></section>';
    const text = sentenceTextOf(html, "html");

    expect(text).toContain("结论 [u-1]。");
    expect(text).not.toContain("样式句");
    expect(text).not.toContain("注释句");
    expect(text).not.toContain("脚本句");
    expect(text).not.toContain("u-404");

    const check = hardCheckOf(text, ["u-1"]);
    expect(check.citedUnitIds).toStrictEqual(["u-1"]);
    expect(check.hallucinated).toStrictEqual([]);
    expect(check.sentences).toBe(1);
    expect(check.uncitedSentences).toBe(0);
  });

  test("两臂等价排版输入得到相同句子数与 uncitedSentences", () => {
    const current = "结论 [u-1]。\n\n:::steps\n1 | 检索 | 先找原文\n2 | 组织 | 再写回答\n:::";
    const html =
      '<section class="card"><p>结论 [u-1]。</p><ol class="steps"><li class="step">1 检索 先找原文</li><li class="step">2 组织 再写回答</li></ol></section>';
    const currentCheck = hardCheckOf(sentenceTextOf(current, "current"), ["u-1"]);
    const htmlCheck = hardCheckOf(sentenceTextOf(html, "html"), ["u-1"]);

    expect({
      sentences: currentCheck.sentences,
      uncited: currentCheck.uncitedSentences,
    }).toStrictEqual({ sentences: htmlCheck.sentences, uncited: htmlCheck.uncitedSentences });
    expect(currentCheck.sentences).toBe(3);
    expect(currentCheck.uncitedSentences).toBe(2);
  });

  test("current 识别带缩进的容器标记行；把 | 换成空格而不是删掉", () => {
    const text = "  甲  \n  :::steps  \n  | a | b |\n  :::  \n乙";
    const stripped = sentenceTextOf(text, "current");

    expect(stripped).not.toContain(":::");
    expect(stripped).toContain("    a   b  ");
    expect(sentenceTextOf("甲|乙", "current")).toBe("甲 乙");
  });
});

describe("answerMetricsOf current", () => {
  const answer = [
    "结论是窗口决定检索量。",
    "",
    ":::tiers",
    "high | 高 | 标题 | 说明",
    ":::",
    "",
    ":::steps",
    "1 | 检索 | 先找原文",
    ":::",
    "",
    "| 项 | 值 |",
    "| --- | --- |",
    "| 一 | 二 |",
    "",
    ":::diagram",
    '{"kind":"flow","title":"两步","items":{"nodes":[{"id":"a","label":"检索","detail":"先找"},{"id":"b","label":"回答","detail":"再写"}],"edges":[{"from":"a","to":"b","label":"然后"}]},"unitIds":["u-1"]}',
    ":::",
  ].join("\n");

  test("visualBlocks 数容器 + 表格；首句短结论判 true；格式合法", () => {
    const metrics = answerMetricsOf(answer, "current");

    expect(metrics.visualBlocks).toBe(4);
    expect(metrics.conclusionFirst).toBe(true);
    expect(metrics.formatValid).toBe(true);
    expect(metrics.paragraphCount).toBe(1);
    expect(metrics.avgParagraphChars).toBe(11);
    expect(metrics.totalChars).toBe(40);
  });

  test("第一块是表格 / 超 200 字首段：conclusionFirst = false", () => {
    expect(
      answerMetricsOf("| 项 | 值 |\n| --- | --- |\n| 一 | 二 |", "current").conclusionFirst,
    ).toBe(false);
    const long = `${"长".repeat(201)}。`;
    expect(answerMetricsOf(long, "current").conclusionFirst).toBe(false);
  });

  test("容器解析失败（raw 降级 / 开头容器没解析出块）格式不合法", () => {
    expect(answerMetricsOf(":::diagram\n{坏 JSON}\n尾段。", "current").formatValid).toBe(false);
    expect(answerMetricsOf(":::tiers\n:::", "current").formatValid).toBe(false);
  });

  test("畸形 tiers / steps 行：不产生 raw 但容器未解析出，格式判非法", () => {
    expect(answerMetricsOf(":::tiers\nurgent | 高 | 标题 | 说明\n:::", "current").formatValid).toBe(
      false,
    );
    expect(answerMetricsOf(":::steps\n非数字 | 标题 | 说明\n:::", "current").formatValid).toBe(
      false,
    );
  });

  test("字数按码点：空白压成一个空格并 trim；多 span 无分隔拼接", () => {
    const spaced = answerMetricsOf("  甲  乙  ", "current");

    expect(spaced.paragraphCount).toBe(1);
    expect(spaced.avgParagraphChars).toBe(3);
    expect(spaced.totalChars).toBe(3);

    const spans = answerMetricsOf("**粗**体", "current");

    expect(spans.avgParagraphChars).toBe(2);
    expect(spans.totalChars).toBe(2);
  });

  test("visualBlocks 只数容器，不把普通段落当 steps；三种容器各一块都判合法", () => {
    expect(answerMetricsOf("段一\n\n段二", "current").visualBlocks).toBe(0);
    const diagram =
      '{"kind":"flow","title":"两步","items":{"nodes":[{"id":"a","label":"检索","detail":"先找"},{"id":"b","label":"回答","detail":"再写"}],"edges":[{"from":"a","to":"b","label":"然后"}]},"unitIds":["u-1"]}';
    const containers = [
      ":::tiers\nhigh | 高 | 标题 | 说明\n:::",
      ":::steps\n1 | 检索 | 先找原文\n:::",
      `:::diagram\n${diagram}\n:::`,
    ].join("\n\n");
    const metrics = answerMetricsOf(containers, "current");

    expect(metrics.visualBlocks).toBe(3);
    expect(metrics.formatValid).toBe(true);
  });

  test("首段恰 200 字仍算结论在前；多段平均用除法；空段落回 0", () => {
    expect(answerMetricsOf("甲".repeat(200), "current").conclusionFirst).toBe(true);
    expect(answerMetricsOf("甲".repeat(201), "current").conclusionFirst).toBe(false);
    expect(answerMetricsOf("甲乙\n\n丙丁戊", "current").avgParagraphChars).toBe(2.5);
    const noParagraphs = answerMetricsOf(":::tiers\nhigh | 高 | 标题 | 说明\n:::", "current");

    expect(noParagraphs.paragraphCount).toBe(0);
    expect(noParagraphs.avgParagraphChars).toBe(0);
  });
});

describe("answerMetricsOf html", () => {
  test("白名单 HTML：数 section / table / figure / ul / ol；p 算段落", () => {
    const answer = [
      '<section class="card"><p>结论是窗口决定检索量。</p>',
      '<ul class="steps"><li class="step">检索</li></ul>',
      "<table><thead><tr><th>项</th></tr></thead><tbody><tr><td>值</td></tr></tbody></table>",
      '<figure><svg viewBox="0 0 10 10"><rect width="2" height="2"></rect></svg><figcaption>关系</figcaption></figure>',
      "</section>",
    ].join("");
    const metrics = answerMetricsOf(answer, "html");

    expect(metrics.visualBlocks).toBe(4);
    expect(metrics.conclusionFirst).toBe(true);
    expect(metrics.paragraphCount).toBe(1);
    expect(metrics.avgParagraphChars).toBe(11);
    expect(metrics.formatValid).toBe(true);
  });

  test("富媒体 HTML：style / script / svg / 动画 / 点击交互均判格式合法", () => {
    const rich = [
      "<style>@keyframes pop{from{opacity:0}to{opacity:1}} .card{animation:pop 1s} .grid{display:grid}</style>",
      '<div class="card grid" onclick="this.classList.toggle(\'open\')">',
      '<h2 style="color:#333">标题</h2><p>结论</p>',
      '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="3"></circle></svg>',
      "<button>点我</button>",
      '<script>document.querySelector("button").addEventListener("click",()=>{document.body.classList.toggle("on")});</script>',
      "</div>",
    ].join("");

    expect(answerMetricsOf(rich, "html").formatValid).toBe(true);
    expect(answerMetricsOf("<p>ok</p><script>alert(1)</script>", "html").formatValid).toBe(true);
    expect(answerMetricsOf('<p onclick="x()">ok</p>', "html").formatValid).toBe(true);
    expect(answerMetricsOf("纯文本没有 HTML 标签", "html").formatValid).toBe(false);
    expect(answerMetricsOf("   ", "html").formatValid).toBe(false);
  });

  test("B 臂含外链 URL / 外网请求判非法", () => {
    for (const answer of [
      '<p>ok</p><img src="https://evil.example/a.png">',
      '<link rel="stylesheet" href="https://cdn.example/a.css"><p>ok</p>',
      "<p>见 https://example.com</p>",
      '<script>fetch("https://api.example/x")</script><p>ok</p>',
      '<script>new WebSocket("wss://example.com")</script><p>ok</p>',
      '<style>@import url("https://cdn.example/a.css");</style><p>ok</p>',
    ]) {
      expect({ answer, valid: answerMetricsOf(answer, "html").formatValid }).toStrictEqual({
        answer,
        valid: false,
      });
    }
  });

  test("无害的未知属性 / 未知样式属性 / 未知 class 会被安全丢弃，但不判格式非法", () => {
    const answer =
      '<p class="foo">段</p><table><tr><th scope="col" colspan="2" style="font-size: 14px">标</th></tr></table><svg xmlns="http://www.w3.org/2000/svg"><rect width="2" height="2"></rect></svg>';
    expect(answerMetricsOf(answer, "html").formatValid).toBe(true);
  });

  test("非 p 开头：conclusionFirst = false", () => {
    const noParagraphs = answerMetricsOf(
      '<section class="card"><table><tr><td>一</td></tr></table></section>',
      "html",
    );

    expect(noParagraphs.conclusionFirst).toBe(false);
    expect(noParagraphs.paragraphCount).toBe(0);
    expect(noParagraphs.avgParagraphChars).toBe(0);
  });

  test("HTML 首块跳过空白文本；普通文本或非 p 元素不改判", () => {
    expect(answerMetricsOf("  \n<p>短结论</p>", "html").conclusionFirst).toBe(true);
    expect(answerMetricsOf("前言<p>短结论</p>", "html").conclusionFirst).toBe(false);
    expect(answerMetricsOf("<figure><p>短结论</p></figure>", "html").conclusionFirst).toBe(false);
  });

  test("HTML 恰 200 字段落算结论在前；多段平均值；textOfNodes 拼多个节点", () => {
    expect(answerMetricsOf(`<p>${"甲".repeat(200)}</p>`, "html").conclusionFirst).toBe(true);
    expect(answerMetricsOf("<p>甲乙</p><p>丙丁戊</p>", "html").avgParagraphChars).toBe(2.5);
    const nested = answerMetricsOf("<section><p>甲<b>乙</b>丙</p><p>丁</p></section>", "html");

    expect(nested.totalChars).toBe(4);
    expect(nested.avgParagraphChars).toBe(2);
  });

  test("javascript: 属性值与内联事件不再判格式非法（采样期安全未收紧）", () => {
    expect(answerMetricsOf('<p foo="javascript:alert(1)">文</p>', "html").formatValid).toBe(true);
  });
});

describe("图文交互指标（spec 12-17T20-33）", () => {
  test("文字占比达标线常量固定为 0.5（50%）", () => {
    expect(TEXT_SHARE_GOAL).toBe(0.5);
  });

  test("current 无脚本能力：interactiveCount / animationCount 记 0，textShare 按视觉块估重", () => {
    const containers = [
      "结论是窗口决定检索量。",
      "",
      ":::tiers",
      "high | 高 | 标题 | 说明",
      ":::",
      "",
      ":::steps",
      "1 | 检索 | 先找原文",
      ":::",
      "",
      "| 项 | 值 |",
      "| --- | --- |",
      "| 一 | 二 |",
      "",
      ":::diagram",
      '{"kind":"flow","title":"两步","items":{"nodes":[{"id":"a","label":"检索","detail":"先找"},{"id":"b","label":"回答","detail":"再写"}],"edges":[{"from":"a","to":"b","label":"然后"}]},"unitIds":["u-1"]}',
      ":::",
    ].join("\n");
    const metrics = answerMetricsOf(containers, "current");

    expect(metrics.visualBlocks).toBe(4);
    expect(metrics.totalChars).toBe(40);
    expect(metrics.interactiveCount).toBe(0);
    expect(metrics.animationCount).toBe(0);
    expect(metrics.textShare).toBeCloseTo(40 / 440, 10);
  });

  test("current 纯文字回答 textShare 为 1；无块且无文字记 0", () => {
    expect(answerMetricsOf("甲", "current").textShare).toBe(1);
    expect(answerMetricsOf("", "current").textShare).toBe(0);
  });

  test("html 正例：button / input / select / 内联 onclick / addEventListener 与动画声明都计数", () => {
    const rich = [
      '<section class="card" onclick="go()"><p>结论甲乙</p>',
      '<button>点我</button><input type="range"><select></select>',
      "<style>@keyframes pop{from{opacity:0}to{opacity:1}} .x{animation:pop 1s;transition:opacity .2s}</style>",
      '<script>document.addEventListener("click",()=>{});</script></section>',
    ].join("");
    const metrics = answerMetricsOf(rich, "html");

    expect(metrics.visualBlocks).toBe(1);
    expect(metrics.totalChars).toBe(4);
    // 3 个交互元素 + 1 个内联 onclick + 1 个 addEventListener
    expect(metrics.interactiveCount).toBe(5);
    // @keyframes + animation: + transition:
    expect(metrics.animationCount).toBe(3);
    expect(metrics.textShare).toBeCloseTo(4 / (4 + 100 * 6), 10);
  });

  test("html 反例：纯文字无交互无动画，textShare 为 1；空回答记 0", () => {
    const plain = answerMetricsOf("<p>一整段文字</p>", "html");

    expect(plain.interactiveCount).toBe(0);
    expect(plain.animationCount).toBe(0);
    expect(plain.textShare).toBe(1);

    const empty = answerMetricsOf("   ", "html");

    expect(empty.interactiveCount).toBe(0);
    expect(empty.animationCount).toBe(0);
    expect(empty.textShare).toBe(0);
  });

  test("动画计数含带前缀的 keyframes 与 animation-* / transition-* 子属性", () => {
    const answer =
      "<style>@keyframes a{}@-webkit-keyframes b{}.x{animation:a 1s;animation-name:z;transition:opacity .2s;transition-duration:1s}</style><p>ok</p>";
    const metrics = answerMetricsOf(answer, "html");

    expect(metrics.animationCount).toBe(6);
  });
});
