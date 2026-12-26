<!-- change-id: 12-26T15-48-web-fetch-html-to-text created: 2026-12-26T15:48:00.000+08:00 -->

# web_fetch 的 HTML 转文本改用 html-to-text，删掉手写正则实现

## 出处

人类 2026-12-26 指令：引入 `html-to-text`，代替现在那些繁重的代码
（指 `packages/ai/agent-tools/src/lib/fetch-html.ts` 里手写的 `stripComments` / `decodeEntities` /
`htmlToText` 正则与实体表）。

## 现状（已核）

- `packages/ai/agent-tools/src/lib/fetch-html.ts` 手写：`ENTITIES` 只解 7 个实体、`stripComments` 循环、
  `htmlToText` 用三段正则去注释 / script / style / 标签；在畸形 HTML、嵌套标签、命名实体上有风险。
- `contentKind` / `truncate` / `shapeFetch` 是简单纯函数，保留。
- `htmlToText` 被 `lib/fetch-page.ts` 调用（`kind === "html"` 时），当前返回单行空白归一后的文本；
  测试 `packages/ai/agent-tools/test/fetch.test.ts` 里对 `htmlToText` 及 `fetchPage` 的 HTML 用例
  断言了单行输出与精确文案（换成库后输出会有段落换行，需同步改成语义断言）。
- npm 上 `html-to-text` 10.x 维护活跃（依赖 htmlparser2 / selderee，无 DOM 依赖，可在 Bun/Node 运行）。

## 范围

1. `packages/ai/agent-tools/package.json` 增加 `html-to-text` 依赖（`^10.0.1`），`bun install` 刷新根 `bun.lock`。
2. 重写 `src/lib/fetch-html.ts`：
   - 删除 `ENTITIES` / `decodeEntities` / `stripComments` 与手写正则；
   - `htmlToText(html)` 改用 `html-to-text` 的 `convert`（关闭自动换行，如 `wordwrap: false`），输出
     trim 后再返回；保持函数签名与导出不变；
   - 保留 `contentKind` / `truncate` / `shapeFetch` 及其行为不变。
3. 测试同步（`test/fetch.test.ts`、需要的其它测试）：
   - 把 `htmlToText` / `fetchPage` 的 HTML 断言改为语义断言：正文文字在、script/style/注释内容不在、
     实体解码正确（含命名实体与数字实体）、链接/块内容可读；
   - 保留 `contentKind` / `shapeFetch` / `truncate` 与截断、来源标记、重定向等既有断言；
   - 允许段落间有换行（库的默认块级分隔），不要求旧实现的单行空白归一。
4. 重建 `packages/ai/agent-tools/dist` 并提交。

## 不做

- 不引入 DOM / Readability / cheerio 等更重方案。
- 不改 `web_fetch` 的其它判定（URL 校验、重定向、2 MiB 上限、协议白名单等）。
- 不改其它包、不改 teacher、不改版本号（merge 写）。

## 验收

- `bun run gates` 全绿（含新包覆盖率 ≥90%、build-fresh 检查 dist 与源码一致）。
- `src/lib/fetch-html.ts` 不再包含手写正则去标签 / 实体表代码，`html-to-text` 出现在新包依赖与根 lock。
- `htmlToText` 对脚本/样式/注释/实体/正常段落的输出满足语义断言。
