/**
 * `@needle/mutate` 的对外面：变异看护的判定、文案与 CLI 流程，加三个宿主口子。
 *
 * 包里没有传输层：KV / git / 台账都由宿主按 {@link Host} 注入，两个仓共用同一份判定。
 */

export * from "./host.js";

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

export {
  type HeartbeatJob,
  leaseLogPath,
  leaseOwnerNow,
  mutateCacheDir,
  mutationLeaseUrl,
  startLeaseHeartbeat,
} from "./lock.js";
export { cli, hostPathOf, loadHost } from "./cli.js";
export { diffReceipt, selectScopedFiles, NOT_COMMITTED_NOTE } from "./mutation-diff.js";
export { DRYRUN_DISCIPLINE } from "./mutation-discipline.js";
export {
  abnormalTicketFacts,
  dedupeKeyOf,
  notifyPromptOf,
  roundLineOf,
  specTextOf,
  tasksTextOf,
  TICKET_TASK_REF,
  ticketBodyOf,
  ticketFactsOf,
  ticketPriorityOf,
  ticketSlugOf,
  ticketTagsOf,
  ticketTitleOf,
  type TicketFacts,
} from "./mutation-ticket.js";
export { kickMain, runKick, runRound, type RoundOutcome, type WatchDeps } from "./kick.js";
export { openTicket, ticketPorts, type TicketPorts, type TicketResult } from "./tickets.js";
export {
  mutateMain,
  readStrykerConfig,
  runMutation,
  runMutationOutcome,
  type MutationOutcome,
  type StrykerConfig,
} from "./run.js";
export { baseDegradeReason, passedWithoutRun, scopeDegradeReason } from "./mutation-kick.js";
export { renderRoundSummary, type RoundFacts, type RoundVerdict } from "./mutation-summary.js";
export { unattributedFailureText, unattributedFailures } from "./mutation-log-digest.js";
export { mutationScore, tallyMutants } from "./mutation-report.js";
export { parseArgs, reportStamp } from "./mutate-args.js";
export {
  GUARD_DEFAULT_PLAN,
  GUARD_KILL_EXIT,
  GUARD_RSS_KILL_EXIT,
  GUARD_TIMEOUT_EXIT,
  guardArgv,
  MUTATE_TIMEOUT_MS,
} from "./watchdog.js";
