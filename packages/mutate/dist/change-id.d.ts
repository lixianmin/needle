/**
 * changeId 的时段戳：由工具读时钟铸，不由调用方手写（spec `11-24T09-44-change-stamp`）。
 *
 * 三样东西都由 changeId 派生——`docs/specs/<id>/`、任务分支、Paseo workspace 标题——一处编错三处
 * 跟着错；而这串数字是「这一刀什么时候开的」的唯一记录。所以铸 id 只在一处
 * （`orch/core/change-new.ts`，脚本与 `change_new` 工具共用），派单只认那个标记：`worker_start`
 * 在全新派发前拿 {@link markedIdOf} 比对，对不上直接拒。
 *
 * 这里全是**纯函数**（文件读写留给调用方）：形状由用例钉住。
 */
/** 东八区当前时间 + slug → changeId（`MM-DDTHH-MM-slug`）。 */
export declare function changeIdOf(now: number, slug: string): string;
/** 首行标记行本身。 */
export declare function markerOf(id: string, now: number): string;
/** 解析首行标记里的 id；不是标记行就返回 `null`（老目录没有标记）。 */
export declare function markedIdOf(specText: string): string | null;
