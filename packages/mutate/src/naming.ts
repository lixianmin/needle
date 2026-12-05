/**
 * 任务标识与派生物（worktree 路径、分支名、session id）。
 *
 * 这里同时是**输入校验**的关口：change id 与 task ref 会拼进文件路径和 git 分支名，
 * 放过 `../` 或 `:` 就是路径逃逸与 ref 注入。派发前一律先过 `describeInvalid`。
 */
import { join } from "node:path";

/**
 * change id：`MM-DDTHH-MM-slug`，只允许 `[a-z0-9-]`。
 *
 * 形态固定成这一种（人类 2026-11-23 定）：**change id 就是 `docs/specs/` 下的目录名**，
 * 而目录名必须与 Paseo workspace 的标题一模一样，只差一个字符——标题里 `T` 后面是 `:`
 * （`11-23T19:45-doc-cleanup-b`），id 里换成 `-`（`11-23T19-45-doc-cleanup-b`），
 * 因为 git ref 禁止冒号，分支名要用同一个 id。
 *
 * 2026-11-21/22 用过的 `2026-11-12-orch-v2`（带年）与 `11-22-orch-v2`（只有日期）都不再收：
 * 它们的目录名只能靠派单时刻再补时间戳，补出来的名字与目录名永远对不上。
 *
 * 只允许小写 slug，是为了路径与 git ref 不会被 `../` 或大小写折叠绕过。
 */
const CHANGE_ID = /^\d{2}-\d{2}T\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/;

/** `2.1` / `3`：任务组号 + 序号，只允许数字与点。 */
const TASK_REF = /^\d+(?:\.\d+)*$/;

/**
 * change id 的形态判定（唯一一份规则）。`describeInvalid` 与要把它拼进路径的调用方
 * （`actions/handoff.ts`）读同一份，不各写一条正则。
 */
export function isChangeId(value: string): boolean {
  return CHANGE_ID.test(value);
}

function isTaskRef(value: string): boolean {
  return TASK_REF.test(value);
}

/**
 * 校验一组标识；合法返回 undefined，不合法返回一句可直接回给模型的原因。
 *
 * 不给"抛异常 + try/catch"两条路：调用方只有一个判定点，好测也好读。
 */
export function describeInvalid(changeId: string, taskRef: string): string | undefined {
  if (!isChangeId(changeId)) {
    return `change id 不合法：${JSON.stringify(changeId)}（要求 MM-DDTHH-MM-slug，例如 11-23T19-45-doc-cleanup-b；只允许小写字母、数字、连字符）`;
  }

  if (!isTaskRef(taskRef)) {
    return `task ref 不合法：${JSON.stringify(taskRef)}（要求数字与点，例如 2.1）`;
  }

  return undefined;
}

/**
 * 任务主键，同时也是 session id（pi 的 session id 只允许字母数字与 `.` `_` `-`）。
 *
 * **不校验**（2026-11-23 修）：校验只属于「新输入」那一道关（`actions/dispatch.ts` 的
 * `describeInvalid`，在任何副作用之前）。这个函数还要被用来**读存量记录**——记录是按当时的
 * 规则写下来的，规则一收紧，旧记录就成了「不合法」；在这里抛等于让 state.json 里躺着一条旧记录
 * 就把 `worker_status` / `worker_start` / `review` / `merge` / `worker_cancel` 全部打死
 * （实测：`2026-11-23-*` 形态的 12 条已合并记录让整张状态表抛 `change id 不合法`）。
 * 拼接本身不碰文件系统，不构成路径逃逸；要拼路径的调用方仍各自校验（见 `worktreeRelPath`）。
 */
export function dispatchKey(changeId: string, taskRef: string): string {
  return `${changeId}--${taskRef}`;
}

/** worktree 相对路径：`.worktree/<changeId>/<taskRef>`，与变异 scratch 目录并列不冲突。 */
export function worktreeRelPath(changeId: string, taskRef: string): string {
  // 拼进路径的东西必须过校验：这里是路径边界的唯一一道关（`dispatchKey` 已经不校验了）。
  const invalid = describeInvalid(changeId, taskRef);
  if (invalid !== undefined) {
    throw new Error(invalid);
  }

  return `.worktree/${changeId}/${taskRef}`;
}

/**
 * 任务的 worktree 绝对路径：**记录里有就用记录**。
 *
 * Paseo 托管的 worktree 落在 `~/.paseo/worktrees/<hash>/<随机名>`，与仓库位置无关，按约定推算不出来；
 * 记录里没有（升级前的旧记录）才退回 `.worktree/<changeId>/<taskRef>`，与旧行为一致。
 */
export function worktreePath(
  repoRoot: string,
  changeId: string,
  taskRef: string,
  recorded: string | null,
): string {
  return recorded ?? join(repoRoot, worktreeRelPath(changeId, taskRef));
}

/** 任务分支：`task/<changeId>/<taskRef>`。 */
export function branchName(changeId: string, taskRef: string): string {
  // 同上：拼进 git ref 的东西过校验（分支名是会真正被创建的 ref，不是只读的键）。
  const invalid = describeInvalid(changeId, taskRef);
  if (invalid !== undefined) {
    throw new Error(invalid);
  }

  return `task/${changeId}/${taskRef}`;
}

/**
 * 侧栏里显示的短名：`<月日T时:分>-<任务名>`，如 `11-23T19:45-doc-cleanup-b`。
 *
 * change id 与它**一一对应**（人类 2026-11-23 定）：id 里 `T` 后面用 `-`，标题里用 `:`，
 * 于是 `docs/specs/<changeId>` 的目录名与 workspace 标题只差这一个字符。
 * 标题不带 `--1` 这类 taskRef 后缀——时间前缀已足够区分，再加一段只是噪音。
 */
export function displayName(key: string): string {
  const bare = key.replace(/--\d+$/, "");

  return bare.replace(/^(\d{2}-\d{2})T(\d{2})-(\d{2})-/u, "$1T$2:$3-");
}
