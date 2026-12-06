/**
 * 一轮变异：跑 stryker、落盘、念分数、按 `thresholds.break` 定退出码。
 *
 * 与宿主无关：stryker 走 `bunx`，护栏脚本由宿主给（`host.guardScript`，没有就不套），
 * 锁走宿主的 KV 口子。
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { newestToPrune } from "./gate-log-files.js";
import type { Host } from "./host.js";
import {
  heartbeatUrlsOf,
  startLeaseHeartbeat,
  type HeartbeatJob,
  type LeasePort,
} from "./lock.js";
import {
  acquireMutationLease,
  leaseBusyLine,
  leaseLogPath,
  leaseOwnerNow,
  leaseRemedyLine,
  mutationLeaseUrl,
  releaseMutationLease,
} from "./lock.js";
import { parseArgs, reportStamp, strykerArgs } from "./mutate-args.js";
import {
  readDigest,
  unattributedFailureText,
  unattributedFailures,
} from "./mutation-log-digest.js";
import { runScoped } from "./diff.js";
import {
  type MutationReport,
  mutationScore,
  noCoverageFileNames,
  survivedCounts,
  survivedFileNames,
  survivedLines,
  survivedLocations,
  tallyMutants,
  verdictOf,
  verdictText,
} from "./mutation-report.js";
import {
  type MutantTally,
  type SurvivedCounts,
  type SurvivedLocations,
} from "./mutation-tally.js";
import { GUARD_DEFAULT_PLAN, guardArgv } from "./watchdog.js";

/**
 * `bunx stryker` 的 stdout/stderr 上限：64 MiB。全量车道一轮几十万条突变体，输出远超 Node 默认的 1 MiB；
 * 超限时 Node 杀掉子进程并抛 `ENOBUFS`，会把「跑完了」念成「没跑成」。
 */
const MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/** 报告与日志的根目录（仓库相对路径）。 */
export const REPORTS_DIR = "reports";

/** stryker 自己的输出（stdout + stderr）：失败的真因只在这里。 */
export const STRYKER_LOG_NAME = "stryker.log";

/** `stryker.conf.json` 里本脚本读的三项：判退出码的门槛、报告落点、diff 车道要的交集范围。 */
export interface StrykerConfig {
  readonly break: number | null;
  readonly reportFile: string;
  readonly mutate: readonly string[];
}

export function readStrykerConfig(root: string): StrykerConfig {
  const text = readFileSync(join(root, "stryker.conf.json"), "utf8");
  const parsed = JSON.parse(text) as {
    thresholds?: { break?: unknown };
    jsonReporter?: { fileName?: unknown };
    mutate?: unknown;
  };

  const breaking = parsed.thresholds?.break;
  const fileName = parsed.jsonReporter?.fileName;
  const mutate = parsed.mutate;

  if (
    !Array.isArray(mutate) ||
    mutate.length === 0 ||
    !mutate.every((item) => typeof item === "string")
  ) {
    // 空范围会把 diff 车道的空交集念成「没有改动」，与「配置读坏了」分不开。
    throw new Error("stryker.conf.json 的 mutate 必须是非空字符串数组");
  }

  return {
    break: typeof breaking === "number" ? breaking : null,
    reportFile: typeof fileName === "string" ? fileName : "reports/mutation/mutation.json",
    mutate: mutate as readonly string[],
  };
}

/** 一轮变异的结构化结论：kick 拿它渲染摘要，不再去读终端输出。 */
export interface MutationOutcome {
  readonly code: number;
  /** `null` = 没跑成（stryker 没有产出报告）。 */
  readonly tally: MutantTally | null;
  /** `null` = 没跑成；NaN = 没有有效突变体。 */
  readonly score: number | null;
  readonly survivedFiles: readonly string[];
  readonly survivedLocations: SurvivedLocations;
  readonly survivedCounts: SurvivedCounts;
  readonly noCoverageFiles: readonly string[];
  readonly reportPath: string;
  readonly logPath: string;
  readonly spawnError: string | null;
  readonly failureDigest?: string;
  readonly unattributedFailures?: number;
}

/** stryker 一次调用的输出。 */
interface StrykerRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly spawnError: string | null;
}

/** `spawnSync` 自身失败的一句话（没失败回 `null`）。 */
export function spawnFailure(spawned: {
  readonly error?: Error;
  readonly signal: string | null;
}): string | null {
  const code = (spawned.error as NodeJS.ErrnoException | undefined)?.code;
  const parts: string[] = [];

  if (spawned.error !== undefined) {
    parts.push(
      code === "ENOBUFS"
        ? `被输出上限杀掉（ENOBUFS）：${spawned.error.message}`
        : `spawnSync 失败：${spawned.error.message}`,
    );
  }

  if (spawned.signal !== null) {
    parts.push(`被信号杀掉：${spawned.signal}`);
  }

  return parts.length === 0 ? null : parts.join("；");
}

/** stryker 的调用口：用例注入假实现，生产走 `bunx`。 */
export type StrykerRunner = (root: string, args: readonly string[]) => StrykerRun;

/**
 * 生产实现：`bunx stryker …`，输出收进管道。
 *
 * 不能用 `stdio: "inherit"`：kick 是 detach 起的，那条管道没人读。输出落盘后再回显。
 * 套护栏脚本：**时间不设上限**（变异跑几小时是正常的），只按整棵树 RSS 杀（默认 8 GB）。
 */
export function runStryker(root: string, args: readonly string[], guardScript?: string): StrykerRun {
  const guard = guardScript ?? packagedGuard();
  const argv = guardArgv(
    guard,
    { ...GUARD_DEFAULT_PLAN, label: "stryker", timeoutMs: 0 },
    ["bunx", ...args],
  );
  const spawned = spawnSync("bun", argv, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER_BYTES,
  });

  return {
    status: spawned.status,
    stdout: spawned.stdout ?? "",
    stderr: spawned.stderr ?? "",
    spawnError: spawnFailure(spawned),
  };
}

/**
 * 包自带护栏脚本的路径：编译后是 `dist/guard.js`，源码态是 `src/guard.ts`。
 *
 * 为什么按存在性选：包在 needle 仓里跑测试时走 `.ts`，被 teacher / foreman 通过 `link:` 消费时走 `dist`。
 */
export function packagedGuard(): string {
  const compiled = fileURLToPath(new URL("./guard.js", import.meta.url));
  if (existsSync(compiled)) {
    return compiled;
  }

  return fileURLToPath(new URL("./guard.ts", import.meta.url));
}

/** stryker 日志的落点：与报告同一个 `reports/<时刻>/`。 */
export function strykerLogPath(reportDir: string): string {
  return join(reportDir, STRYKER_LOG_NAME);
}

/**
 * 清掉旧的 stryker 日志（只清成功轮次）：成功留最近 5 份，失败全留。
 *
 * 目录名是东八区时刻，字典序就是时间序；`keepDir` 是本轮那个目录，永不进删除清单。
 */
export function pruneStrykerLogs(reportsDir: string, keepDir: string): void {
  let names: string[];
  try {
    names = readdirSync(reportsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    // 还没有 `reports/`：第一次跑，没有要清的。
    return;
  }

  const succeeded = names.filter((name) => existsSync(join(reportsDir, name, "mutation.json")));
  for (const name of newestToPrune(succeeded, { keepFile: keepDir })) {
    rmSync(join(reportsDir, name, STRYKER_LOG_NAME), { force: true });
  }
}

/** 一次运行的落点：报告跑在 `reportFile`，跑完复制进 `reportDir`。 */
export interface MutationRun {
  readonly root: string;
  readonly reportDir: string;
  /** `diff` 车道开 `--ignoreStatic`；全量车道不开。 */
  readonly lane?: "diff";
  readonly only?: string;
  readonly stryker?: StrykerRunner;
}

/** 把报告与分数打出来，返回退出码（低于 break 即 1）。 */
export function summarize(tally: MutantTally, breaking: number | null, reportPath: string): number {
  const score = mutationScore(tally);
  const printed = Number.isNaN(score) ? "n/a" : score.toFixed(2);
  const verdict = verdictText(score, breaking);

  process.stdout.write(
    [
      `变异分数：${printed}%（killed ${String(tally.killed)} / timeout ${String(tally.timeout)} / ` +
        `survived ${String(tally.survived)} / no coverage ${String(tally.noCoverage)} / ` +
        `error ${String(tally.runtimeError + tally.compileError)}）`,
      `门槛 break：${breaking === null ? "未设" : String(breaking)} → ${verdict}`,
      `报告：${reportPath}`,
      "",
    ].join("\n"),
  );

  return verdictOf(tally, breaking);
}

/** 跑一轮变异并返回结构化结论（kick 用它渲染摘要）；没有报告时 `tally = null`。 */
export function runMutationOutcome(
  run: MutationRun,
  guardScript?: string,
): MutationOutcome {
  const config = readStrykerConfig(run.root);
  const reportFile = resolve(run.root, config.reportFile);
  const reportDir = resolve(run.root, run.reportDir);
  const reportPath = join(reportDir, "mutation.json");
  const logPath = strykerLogPath(reportDir);

  // 上一轮的报告必须删掉：否则这一轮 stryker 起不来时，会把旧分数当成新结论念出来。
  rmSync(reportFile, { force: true });

  const spawned = (run.stryker ?? ((root, args) => runStryker(root, args, guardScript)))(
    run.root,
    strykerArgs(run),
  );

  mkdirSync(reportDir, { recursive: true });
  const spawnTail = spawned.spawnError === null ? "" : `\n${spawned.spawnError}\n`;
  writeFileSync(logPath, `${spawned.stdout}${spawned.stderr}${spawnTail}`);
  process.stdout.write(spawned.stdout);
  process.stderr.write(spawned.stderr);

  if (spawned.spawnError !== null) {
    process.stderr.write(`✗ ${spawned.spawnError}：日志 ${logPath}\n`);
  }

  if (!existsSync(reportFile)) {
    const failureDigest = readDigest(logPath);
    const digestHead = failureDigest?.split("\n")[0];

    if (spawned.spawnError === null) {
      process.stderr.write(
        `✗ stryker 没有产出报告（退出码 ${String(spawned.status)}）：日志 ${logPath}\n`,
      );
      if (digestHead !== undefined) {
        process.stderr.write(`  ${digestHead}\n`);
      }
    }

    return {
      code: 1,
      tally: null,
      score: null,
      survivedFiles: [],
      survivedLocations: {},
      survivedCounts: {},
      noCoverageFiles: [],
      reportPath,
      logPath,
      spawnError: spawned.spawnError,
      failureDigest,
    };
  }

  const report = JSON.parse(readFileSync(reportFile, "utf8")) as MutationReport;
  const tally = tallyMutants(report);
  for (const line of survivedLines(report)) {
    process.stdout.write(`  存活：${line}\n`);
  }

  const unattributed = unattributedFailures(`${spawned.stdout}${spawned.stderr}`);
  if (unattributed !== undefined) {
    process.stderr.write(`⚠ ${unattributedFailureText(unattributed)}\n`);
  }

  if (reportDir !== dirname(reportFile)) {
    copyFileSync(reportFile, reportPath);
    // `reports/mutation/mutation.json` 只是 stryker 的临时落点：复制进 `reports/<时刻>/` 之后删掉。
    rmSync(reportFile, { force: true });
  }

  // 成功才清：失败那一轮刚写的日志是现场，一份都不删。
  pruneStrykerLogs(dirname(reportDir), basename(reportDir));

  return {
    code: summarize(tally, config.break, reportPath),
    tally,
    score: mutationScore(tally),
    survivedFiles: survivedFileNames(report),
    survivedLocations: survivedLocations(report),
    survivedCounts: survivedCounts(report),
    noCoverageFiles: noCoverageFileNames(report),
    reportPath,
    logPath,
    spawnError: spawned.spawnError,
    ...(unattributed === undefined ? {} : { unattributedFailures: unattributed }),
  };
}

/** 跑一轮变异并打印结论；返回退出码。 */
export function runMutation(run: MutationRun, guardScript?: string): number {
  return runMutationOutcome(run, guardScript).code;
}

/** `mutate` 入口的注入面：用例只换要看的那几项。 */
export interface MutateDeps {
  readonly argv?: readonly string[];
  readonly now?: () => number;
  readonly run?: (run: MutationRun) => number;
  readonly write?: (line: string) => void;
  readonly leasePort?: LeasePort;
  readonly heartbeat?: (job: HeartbeatJob) => () => Promise<void>;
}

/**
 * `mutate` 入口。
 *
 * 全量轮也拿单槽锁：同时跑会抢同一份 `reports/mutation/`，CPU 也翻倍。
 * 拿不到就按「已有作业在跑」退出 0；**锁服务不可达退出 1**（fail-closed）。
 * `--only` 是单文件短跑，不拿锁：否则会被一把全量轮占住几十分钟。
 */
export async function mutateMain(host: Host, deps: MutateDeps = {}): Promise<number> {
  const root = host.root;
  const now = deps.now ?? Date.now;
  const write = deps.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const run = deps.run ?? ((options: MutationRun) => runMutation(options, host.guardScript));

  try {
    const args = parseArgs(deps.argv ?? process.argv.slice(2));
    const reportDir = args.reportDir ?? join(REPORTS_DIR, reportStamp(now()));

    if (args.diff !== undefined) {
      const { mutate } = readStrykerConfig(root);

      return runScoped(host, { base: args.diff.base, patterns: mutate, reportDir, run });
    }

    if (args.only !== undefined) {
      return run({ root, reportDir, only: args.only });
    }

    const owner = leaseOwnerNow(process.pid, now());
    const lock = await acquireMutationLease(host, owner, { port: deps.leasePort });
    if (lock.kind === "busy") {
      write(`${leaseBusyLine(lock.owner, leaseRemedyLine(host))}：本次不启动，立刻退出`);

      return 0;
    }

    if (lock.kind === "unavailable") {
      write(
        `锁服务不可达（${lock.reason}）：本次不启动（fail-closed），变异停一轮；锁在 KV ${mutationLeaseUrl(host)}`,
      );

      return 1;
    }

    const stopHeartbeat = (deps.heartbeat ?? startLeaseHeartbeat)({
      urls: heartbeatUrlsOf(host.kv),
      owner,
      logPath: leaseLogPath(host),
    });
    try {
      return run({ root, reportDir });
    } finally {
      await stopHeartbeat();
      write(await releaseMutationLease(host, owner, { port: deps.leasePort }));
    }
  } catch (error) {
    process.stderr.write(`✗ ${error instanceof Error ? error.message : String(error)}\n`);

    return 1;
  }
}
