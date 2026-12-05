/**
 * changeId 的时段戳：由工具读时钟铸，不由调用方手写（spec `11-24T09-44-change-stamp`）。
 *
 * 三样东西都由 changeId 派生——`docs/specs/<id>/`、任务分支、Paseo workspace 标题——一处编错三处
 * 跟着错；而这串数字是「这一刀什么时候开的」的唯一记录。所以铸 id 只在一处
 * （`orch/core/change-new.ts`，脚本与 `change_new` 工具共用），派单只认那个标记：`worker_start`
 * 在全新派发前拿 {@link markedIdOf} 比对，对不上直接拒。
 *
 * 这里全是**纯函数**（文件读写留给调用方）：形状由用例钉住，闸的文案也只有一个来源。
 */

import { isoIn8Timezone, shortStampIn8 } from "./time.js";

/** slug 只收小写字母、数字、连字符：它会进目录名与 git ref，`../` 与大小写折叠都不留口子。 */
const SLUG = /^[a-z0-9-]+$/;

/** 首行标记：`<!-- change-id: <id> created: <ISO+08:00> -->`。`created` 只为人看，闸只比对 id。 */
const MARKER = /^<!--\s*change-id:\s*([^\s]+)\s+created:\s*\S+\s+-->$/;

/** changeId 的时段前缀（`MM-DDTHH-MM-`）：去掉它就是 slug，闸的拒因要靠它重算正确 id。 */
const STAMP_PREFIX = /^\d{2}-\d{2}T\d{2}-\d{2}-/;

/** slug 判定；合法返回 undefined，不合法返回一句可直接回给模型的原因。 */
export function describeInvalidSlug(slug: string): string | undefined {
  if (SLUG.test(slug)) {
    return undefined;
  }

  return `slug 不合法：${JSON.stringify(slug)}（只允许小写字母、数字、连字符，例如 change-stamp）`;
}

/** 东八区当前时间 + slug → changeId（`MM-DDTHH-MM-slug`）。 */
export function changeIdOf(now: number, slug: string): string {
  return `${shortStampIn8(now)}-${slug}`;
}

/** changeId 里的 slug 段。拒因要按当前时间重算正确 id，slug 只能从原 id 里取。 */
export function slugOf(changeId: string): string {
  return changeId.replace(STAMP_PREFIX, "");
}

/** 首行标记行本身。 */
export function markerOf(id: string, now: number): string {
  return `<!-- change-id: ${id} created: ${isoIn8Timezone(now)} -->`;
}

/**
 * 起单入口的教法：契约给了命令就教那条命令，没给（内置实现）就教 `change_new` 工具。
 *
 * **别无条件写本仓的 `bun run change:new`**（`11-25T08-29-fm-global-install` P3.2）：别的工程
 * 没有那个脚本，照抄一条不存在的命令比没有提示更坏。
 */
function changeNewHint(changeNew: string | null, slug: string): string {
  return changeNew === null
    ? `先用 \`change_new\` 工具，slug 填「${slug}」`
    : `先跑 \`${changeNew} ${slug}\``;
}

/** 解析首行标记里的 id；不是标记行就返回 `null`（老目录没有标记）。 */
export function markedIdOf(specText: string): string | null {
  const [first = ""] = specText.split("\n");
  const match = MARKER.exec(first.trim());

  return match?.[1] ?? null;
}

/** 新建 `spec.md` 的内容：首行标记 + 空行 + 一级标题占位（标题由人写）。
 *
 * 标记与标题之间的空行不可省：prettier 要求标题前有空行，缺了每张新单的 `format:check` 都会红。
 * `markedIdOf` 只读首行，空行落在第二行不影响解析。
 */
export function specTemplate(id: string, now: number): string {
  return `${markerOf(id, now)}\n\n# ${id}\n`;
}

/** 新建 `tasks.md` 的内容：两段空模板，条目由编排者填、勾选由 `merge` 落。 */
export function tasksTemplate(): string {
  return "## 任务组 1\n\n## 交付前\n";
}

/** 成功那一路回执里的一行：changeId 与 spec 路径（人一眼核对，不必自己拼）。
 *
 * 路径由调用方从契约拼好传进来（`specPathOf`）：回执里那一行不能写死 `docs/specs`。
 */
export function specReceiptLine(changeId: string, specPath: string): string {
  return `${changeId} 的 spec：${specPath}`;
}

/** 全新派发缺 `spec.md` 的拒因：给出起单入口与按当前时间算出的正确 id。 */
export function missingSpecMessage(
  changeId: string,
  now: number,
  changeNew: string | null,
  specPath: string,
): string {
  const slug = slugOf(changeId);

  return `${changeId} 没有 spec（${specPath} 不在）：派单的唯一入口是这张 spec，${changeNewHint(changeNew, slug)}（按当前时间应铸出 ${changeIdOf(now, slug)}），写完 spec 再派`;
}

/** 全新派发的标记不符拒因：给出读到的标记与按当前时间算出的正确 id。 */
export function markerMismatchMessage(
  changeId: string,
  marked: string | null,
  now: number,
  changeNew: string | null,
): string {
  const slug = slugOf(changeId);
  const seen = marked === null ? "首行没有标记" : `首行标记是 ${marked}`;

  return `${changeId} 的 spec 首行标记对不上（${seen}）：changeId 必须是工具按当前时间铸的那个；按当前时间应为 ${changeIdOf(now, slug)}，${changeNewHint(changeNew, slug)} 重建这一稿`;
}
