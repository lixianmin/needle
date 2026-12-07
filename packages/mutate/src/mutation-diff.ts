/**
 * `mutate:diff` 车道的**纯判定**：改动集合与 `mutate` 范围的交集、回执的文本。
 *
 * 从 `scripts/mutate-diff.ts` 切进 `orch/core/`（台账 `t-m5hym13w`）：`scripts/**` 不在
 * `stryker.conf.json` 的 `mutate` 范围里，留在那里就永远没有分数。跑 git、拿锁、跑 stryker 现在在
 * 包内的 `src/run.ts` / `src/diff.ts`（装配与 IO 不进 `orch/core`），那份 `scripts/mutate-diff.ts`
 * 已随 `12-07T12-07-mutation-kick-wiring` A.4 删除。
 */

/**
 * 改动集合与 stryker `mutate` 范围的交集。
 *
 * 口径同 Stryker：命中任一包含项且不命中任何 `!` 排除项才算在范围内。
 */
export function selectScopedFiles(
  changed: readonly string[],
  patterns: readonly string[],
): string[] {
  const include = patterns
    .filter((pattern) => !pattern.startsWith("!"))
    .map((glob) => new Bun.Glob(glob));
  const exclude = patterns
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => new Bun.Glob(pattern.slice(1)));

  return changed.filter(
    (path) => include.some((glob) => glob.match(path)) && !exclude.some((glob) => glob.match(path)),
  );
}

/** 回执的输入：四个必答项（基线、交集、锁、报告）都在这里。 */
interface ScopedReceipt {
  readonly base: string;
  readonly files: readonly string[];
  readonly reportPath: string;
  readonly leaseUrl: string;
  readonly waitedMs: number;
}

/** 回执里必须出现的一句：别让人以为未提交的改动也被变异过。 */
export const NOT_COMMITTED_NOTE =
  "注意：未提交的工作区改动不覆盖（只认已提交的 <base>...HEAD 改动）";

/**
 * 秒数按 **1000 ms** 换算，与轮询间隔无关：回执说的是「等了多久」，不是「轮询了几次」。
 * 用 `LEASE_WAIT_INTERVAL_MS` 除会在间隔改小（例如 500ms）时报出两倍的时间，且不报错。
 */
const MS_PER_SECOND = 1_000;

/** 回执：先写清楚跑的是什么范围，再交给 stryker 的分数行。 */
export function diffReceipt(receipt: ScopedReceipt): string[] {
  const lock =
    receipt.waitedMs > 0
      ? `锁：等了 ${String(receipt.waitedMs / MS_PER_SECOND)} 秒后拿到（KV ${receipt.leaseUrl}）`
      : `锁：已拿到（KV ${receipt.leaseUrl}）`;

  return [
    "变异车道：diff（只认已提交的改动）",
    `基线：${receipt.base}`,
    `交集：${String(receipt.files.length)} 个文件`,
    ...receipt.files.map((path) => `  ${path}`),
    lock,
    `报告：${receipt.reportPath}`,
    NOT_COMMITTED_NOTE,
  ];
}
