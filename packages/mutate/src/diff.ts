/**
 * diff 车道：**只**变异 `<base>...HEAD` 改动过的文件。
 *
 * 口径：基线缺省 `main`，`git rev-parse --verify` 读不出来就拒绝并说明（不是「当没改动」）；
 * 改动集合取已提交的改动，与 `stryker.conf.json` 的 `mutate` 取交集；交集为空退出 0，不跑 stryker；
 * 锁与全量轮是同一把（KV 的 `mutation.lock`），拿不到就每秒轮询、不设超时；锁服务不可达退出 1。
 */
import { join } from "node:path";

import type { Host } from "./host.js";
import {
  type HeartbeatJob,
  heartbeatUrlsOf,
  leaseLogPath,
  leaseOwnerNow,
  type LeasePort,
  mutationLeaseUrl,
  releaseMutationLease,
  startLeaseHeartbeat,
  waitForMutationLease,
} from "./lock.js";
import { diffReceipt, NOT_COMMITTED_NOTE, selectScopedFiles } from "./mutation-diff.js";

/** 注入点：时钟、等待、输出、锁端口、心跳。用例靠它验证「等锁」与回执，不必真睡、真发 HTTP。 */
export interface ScopedEnv {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly write: (line: string) => void;
  readonly leasePort?: LeasePort;
  readonly heartbeat?: (job: HeartbeatJob) => () => Promise<void>;
}

/** 生产默认：真时钟、真阻塞等待、写 stdout。 */
const DEFAULT_ENV: ScopedEnv = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  write: (line) => process.stdout.write(`${line}\n`),
};

/** 基线读不出来就抛：静默当「没改动」会把一次拒绝念成一次通过。 */
function assertBase(host: Host, base: string): void {
  if (host.git.revParse(host.root, base) === "") {
    throw new Error(`基线不存在：${base}（git rev-parse --verify 读不出来）`);
  }
}

/** 一次 scoped 运行：`run` 是共用那一段（`runMutation`），这里只决定 `--mutate` 给什么。 */
export interface ScopedRun {
  readonly base: string;
  readonly reportDir: string;
  readonly patterns: readonly string[];
  readonly run: (options: {
    root: string;
    reportDir: string;
    lane: "diff";
    only: string;
  }) => number;
  readonly env?: ScopedEnv;
}

/**
 * 跑一次 scoped 变异；返回 stryker 那一段的退出码。
 *
 * 锁用 `waitForMutationLease`（每秒轮询、不设超时）；锁服务不可达时打印原因并退出 1（fail-closed）。
 */
export async function runScoped(host: Host, options: ScopedRun): Promise<number> {
  const env = options.env ?? DEFAULT_ENV;
  assertBase(host, options.base);

  const files = selectScopedFiles(
    host.git.changedFiles(host.root, options.base),
    options.patterns,
  );
  if (files.length === 0) {
    env.write(`基线：${options.base}`);
    env.write("没有落在变异范围内的改动");
    env.write(NOT_COMMITTED_NOTE);

    return 0;
  }

  const owner = leaseOwnerNow(process.pid, env.now());
  const waited = await waitForMutationLease(host, owner, {
    port: env.leasePort,
    sleep: env.sleep,
    note: env.write,
  });
  if (waited.kind === "unavailable") {
    env.write(`锁服务不可达（${waited.reason}）：不跑变异（fail-closed）`);

    return 1;
  }

  const reportPath = join(options.reportDir, "mutation.json");
  for (const line of diffReceipt({
    base: options.base,
    files,
    reportPath,
    leaseUrl: mutationLeaseUrl(host),
    waitedMs: waited.waitedMs,
  })) {
    env.write(line);
  }

  const stopHeartbeat = (env.heartbeat ?? startLeaseHeartbeat)({
    urls: heartbeatUrlsOf(host.kv),
    owner,
    logPath: leaseLogPath(host),
  });
  try {
    return options.run({
      root: host.root,
      reportDir: options.reportDir,
      lane: "diff",
      only: files.join(","),
    });
  } finally {
    await stopHeartbeat();
    env.write(await releaseMutationLease(host, owner, { port: env.leasePort }));
  }
}
