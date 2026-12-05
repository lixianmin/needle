/**
 * 变异没跑成时的**处置纪律**（唯一真源，spec `11-25T21-20-mutation-dryrun-tickets` 需求 3）。
 *
 * 两个消费方都从这里取：开单文案（`orch/core/mutation-ticket.ts` 的台账正文）与合并回执
 * （`orch/jobs/merge/land.ts`）。放在 `orch/core/` 而不是 `scripts/`：回执（orch）不许反向依赖
 * 脚本层（spec `11-25T23-03-mutation-scope-closeout` 需求 3）；同时 `orch/core/**` 在 `mutate`
 * 范围里，这句话有一份可被判分的断言。
 *
 * 「没跑成」不是「未过」：没有分数、没有存活清单，唯一的产物就是根因。直接 cancel 等于把根因
 * 连同日志一起丢掉（实测 24 小时内 3 条这样没了），所以两类走两条处置路径。
 */
export const DRYRUN_DISCIPLINE =
  "没跑成的条目不许直接 cancel：要么给根因并修，要么并入同根因的既有条目，关闭理由里写清并入哪一条";
