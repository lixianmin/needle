/**
 * `@needle/mutate` 的对外面：变异看护的判定、文案与 CLI 流程，加三个宿主口子。
 *
 * 包里没有传输层：KV / git / 台账都由宿主按 {@link Host} 注入，两个仓共用同一份判定。
 */

export { cli, hostPathOf, loadHost } from "./cli.js";
export * from "./host.js";
export { kickMain, type RoundOutcome, runKick, runRound } from "./kick.js";
export {
  type HeartbeatJob,
  leaseLogPath,
  leaseOwnerNow,
  mutateCacheDir,
  mutationLeaseUrl,
  startLeaseHeartbeat,
} from "./lock.js";
export { parseArgs, reportStamp } from "./mutate-args.js";
export {
  acquireLease,
  type AcquireResult,
  judgeLease,
  LEASE_HEARTBEAT_INTERVAL_MS,
  LEASE_KEY,
  LEASE_TTL_SECONDS,
  LEASE_WAIT_INTERVAL_MS,
  leaseBusyLine,
  type LeaseOwner,
  leaseOwnerLine,
  type LeasePort,
  type LeaseWaitResult,
  parseLeaseOwner,
  releaseLease,
  type ReleaseResult,
  renewLease,
  sameLeaseOwner,
  serializeLeaseOwner,
  waitForLease,
} from "./mutate-lease.js";
export { diffReceipt, NOT_COMMITTED_NOTE, selectScopedFiles } from "./mutation-diff.js";
export { DRYRUN_DISCIPLINE } from "./mutation-discipline.js";
export { baseDegradeReason, passedWithoutRun, scopeDegradeReason } from "./mutation-kick.js";
export { unattributedFailures, unattributedFailureText } from "./mutation-log-digest.js";
export { mutationScore, tallyMutants } from "./mutation-report.js";
export { renderRoundSummary, type RoundFacts, type RoundVerdict } from "./mutation-summary.js";
export {
  abnormalTicketFacts,
  dedupeKeyOf,
  notifyPromptOf,
  roundLineOf,
  specTextOf,
  tasksTextOf,
  TICKET_TASK_REF,
  ticketBodyOf,
  type TicketFacts,
  ticketFactsOf,
  ticketPriorityOf,
  ticketSlugOf,
  ticketTagsOf,
  ticketTitleOf,
} from "./mutation-ticket.js";
export { PENDING_KEY, PENDING_MAX, pendingKeyOf } from "./pending.js";
export {
  mutateMain,
  type MutationOutcome,
  readStrykerConfig,
  runMutation,
  runMutationOutcome,
  type StrykerConfig,
} from "./run.js";
export {
  idempotencyKeyOf,
  openTicket,
  type TicketPorts,
  ticketPorts,
  type TicketResult,
} from "./tickets.js";
// watchdog.js 全量转出：foreman 的 orch/host/{gates,guard-main}.ts 要用到这里的
// 判定、表解析与文案（13 个符号），逐个列容易漏；它不导出任何宿主专属的东西。
export * from "./watchdog.js";
