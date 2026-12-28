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

import { runScoped } from "./diff.js";
import { newestToPrune } from "./gate-log-files.js";
import type { GuardPlanOverride, Host } from "./host.js";
import {
  type HeartbeatJob,
  heartbeatUrlsOf,
  type LeasePort,
  startLeaseHeartbeat,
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
import { selectScopedFiles } from "./mutation-diff.js";
import {
  readDigest,
  unattributedFailures,
  unattributedFailureText,
} from "./mutation-log-digest.js";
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
import {
  GUARD_DEFAULT_PLAN,
  GUARD_STALL_EXIT,
  guardArgv,
  stallMsOf,
  stallReasonText,
} from "./watchdog.js";

/**
 * `bunx stryker` 的 stdout/stderr 上限：64 MiB。全量车道一轮几十万条突变体，输出远超 Node 默认的 1 MiB；
 * 超限时 Node 杀掉子进程并抛 `ENOBUFS`，会把「跑完了」念成「没跑成」。
 */
const MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/** 报告与日志的根目录（仓库相对路径）。 */
export const REPORTS_DIR = "reports";

/** stryker 自己的输出（stdout + stderr）：失败的真因只在这里。 */
export const STRYKER_LOG_NAME = "stryker.log";

/** `stryker.conf.json` 里本脚本读的几项：判退出码的门槛、报告落点、diff 车道要的交集范围、以及两条只给 stryker 的参数开关。 */
export interface StrykerConfig {
  /** 文件名（仓库相对），多配置时用来区分报告与日志。 */
  readonly file: string;
  readonly break: number | null;
  readonly reportFile: string;
  readonly mutate: readonly string[];
  /** `inPlace`：TS 7 下必须为 `true`，否则沙盒改写 tsconfig 直接抛。 */
  readonly inPlace: boolean;
  /** 增量缓存文件；`incremental` 为 `false` 时是 `null`。 */
  readonly incrementalFile: string | null;
}

/** 缺省配置文件名：`--only` 短跑与非多配置场景仍以它为准。 */
export const DEFAULT_CONFIG_FILE = "stryker.conf.json";

/** 根目录下认作 stryker 配置的文件名形状。 */
const CONFIG_FILE_PATTERN = /^stryker.*\.conf\.json$/u;

/** 读一份配置。`file` 缺省是 `stryker.conf.json`（多配置时由 {@link readStrykerConfigs} 逐个给）。 */
export function readStrykerConfig(root: string, file: string = DEFAULT_CONFIG_FILE): StrykerConfig {
  const text = readFileSync(join(root, file), "utf8");
  const parsed = JSON.parse(text) as {
    thresholds?: { break?: unknown };
    jsonReporter?: { fileName?: unknown };
    mutate?: unknown;
    inPlace?: unknown;
    incremental?: unknown;
    incrementalFile?: unknown;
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
    throw new Error(`${file} 的 mutate 必须是非空字符串数组`);
  }

  const incrementalFile =
    typeof parsed.incrementalFile === "string" ? parsed.incrementalFile : null;

  if (parsed.incremental === true && incrementalFile === null) {
    // 多份配置共用 stryker 的缺省增量文件，缓存会互相覆盖；silent 命中错缓存比不增量更糟。
    throw new Error(`${file}：incremental 为 true 时必须写 incrementalFile`);
  }

  return {
    file,
    break: typeof breaking === "number" ? breaking : null,
    reportFile: typeof fileName === "string" ? fileName : "reports/mutation/mutation.json",
    mutate: mutate as readonly string[],
    inPlace: parsed.inPlace === true,
    incrementalFile,
  };
}

/** 根目录的配置文件清单（字典序，`stryker.conf.json` 排在前面）。一份都没有就抛。 */
export function strykerConfigFiles(root: string): string[] {
  const files = readdirSync(root)
    .filter((name) => CONFIG_FILE_PATTERN.test(name))
    .sort();

  if (files.length === 0) {
    throw new Error(`根目录没有 stryker*.conf.json：${root}`);
  }

  return files;
}

/**
 * 读根目录的全部配置：多配置逐个跑（spec `12-07T12-07-mutation-kick-wiring` A.2）。
 *
 * 两份配置指向同一个 `incrementalFile` 时抛错：那是静默串缓存的唯一来源，读到就该当场拒。
 */
export function readStrykerConfigs(root: string): StrykerConfig[] {
  const configs = strykerConfigFiles(root).map((file) => readStrykerConfig(root, file));
  const owners = new Map<string, string>();

  for (const config of configs) {
    if (config.incrementalFile === null) {
      continue;
    }

    // 按解析后的绝对路径比：`./reports/inc.json` 与 `reports/inc.json` 是同一个文件，
    // 按原文比会放过它，等于把「静默串缓存」留给 stryker 的缺省增量文件之外的第二条路。
    const key = resolve(root, config.incrementalFile);
    const other = owners.get(key);
    if (other !== undefined) {
      throw new Error(
        `incrementalFile 撞车：${other} 与 ${config.file} 都写 ${config.incrementalFile}`,
      );
    }

    owners.set(key, config.file);
  }

  return configs;
}

/**
 * 多配置合并出的范围：`mutate` 取并集，`break` 只在单配置时给出。
 *
 * 多配置时合并分是各配置分桶相加，与任何一份配置的门槛都不可比：honox 93.7 / logo 85.5
 * 这种「一份过一份不过」正是反例，印「93% 对门槛 85.5」会让读者把真单当工具故障关掉。
 * 判定看每份配置自己的退出码，摘要与开单逐份印（{@link ScopeScore}）。
 */
export function mergedScope(configs: readonly StrykerConfig[]): {
  readonly break: number | null;
  readonly mutate: readonly string[];
} {
  const only = configs.length === 1 ? configs[0] : undefined;

  return {
    break: only === undefined ? null : only.break,
    mutate: [...new Set(configs.flatMap((config) => config.mutate))],
  };
}

/** 配置名中间那段：`stryker.conf.json` → `""`，`stryker.logo.conf.json` → `"logo"`。 */
function configSuffix(file: string): string {
  return file.replace(/^stryker/u, "").replace(/\.conf\.json$/u, "").replace(/^\./u, "");
}

/**
 * 该配置的报告落点名：主配置仍是 `mutation.json`（kick 的 `reports/<时刻>/mutation.json` 不变），
 * 其余配置带后缀，多份报告在同一目录里互不覆盖。
 */
export function reportNameOf(file: string): string {
  const suffix = configSuffix(file);

  return suffix === "" ? "mutation.json" : `mutation.${suffix}.json`;
}

/** 该配置的 stryker 日志名：与报告同一套后缀，多配置的现场各留一份。 */
export function strykerLogNameOf(file: string): string {
  const suffix = configSuffix(file);

  return suffix === "" ? STRYKER_LOG_NAME : `stryker.${suffix}.log`;
}

/**
 * 一份配置自己的分数 / 门槛 / 退出码。
 *
 * 多配置时合并分是分桶相加，只能跟「每份配置自己的门槛」分开看：摘要与开单按这里逐份印。
 */
export interface ScopeScore {
  readonly file: string;
  readonly score: number | null;
  readonly breaking: number | null;
  readonly code: number;
}

/** 一轮变异的结构化结论：kick 拿它渲染摘要，不再去读终端输出。 */
export interface MutationOutcome {
  readonly code: number;
  /** 每份配置自己的结论（单配置就一条）；多配置时合并 `code` 取最差，这里留全量。 */
  readonly scopes: readonly ScopeScore[];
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
 * 变异作业那一份看护计划：**总时长不设上限**（跑几小时是正常的），只靠 RSS 与无进展两条判据。
 *
 * 提成常量而不是就地拼两份：交给看护的 `--stall-ms` 与事后写进 `kick.log` 的放弃原因是同一个值，
 * 否则日志会报一个从没生效过的秒数。
 */
export const STRYKER_GUARD_PLAN = { ...GUARD_DEFAULT_PLAN, label: "stryker", timeoutMs: 0 };

/** 覆盖值的校验：只收正整数。0 / 负数 / 小数 / NaN 一律抛，静默回落等于骗人。 */
function positiveInt(field: string, value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    // 用 `String` 而不是 `JSON.stringify`：宿主把环境变量写坏时 `Number("abc")` 是 NaN，
    // `JSON.stringify(NaN)` 会印成 `null`，读者会以为是别处传了 null，看不出自己设了什么。
    throw new Error(`guardPlan.${field} 需要正整数，收到 ${String(value)}`);
  }

  return value;
}

/**
 * 本次真正交给看护的计划：缺省 {@link STRYKER_GUARD_PLAN}，宿主给了覆盖就只换对应的那两个值。
 *
 * 校验放在拼 argv 之前：非法值当场抛，不能带着一个「看着像真的」的阈值跑几小时。
 */
export function strykerGuardPlan(override?: GuardPlanOverride) {
  return {
    ...STRYKER_GUARD_PLAN,
    ...(override?.rssMb === undefined
      ? {}
      : { rssMb: positiveInt("rssMb", override.rssMb) }),
    ...(override?.stallMs === undefined
      ? {}
      : { stallMs: positiveInt("stallMs", override.stallMs) }),
  };
}

/**
 * 生产实现：`bunx stryker …`，输出收进管道。
 *
 * 不能用 `stdio: "inherit"`：kick 是 detach 起的，那条管道没人读。输出落盘后再回显。
 * 套护栏脚本：**总时长不设上限**（变异跑几小时是正常的），按整棵树 RSS 与「多久没有新输出」杀。
 * 门限可由宿主覆盖（`host.guardPlan`）；不给就是 8 GB / 20 分钟。
 */
export function runStryker(
  root: string,
  args: readonly string[],
  guardScript?: string,
  guardPlan?: GuardPlanOverride,
): StrykerRun {
  const plan = strykerGuardPlan(guardPlan);
  let guard: string | null = guardScript ?? null;
  let missingReason: string | null = null;
  if (guardScript === undefined) {
    const choice = packagedGuard();
    guard = choice.path;
    missingReason = choice.reason;
  }

  if (guard !== null && !existsSync(resolve(root, guard))) {
    missingReason = `护栏脚本不存在：${guard}`;
    guard = null;
  }

  if (guard === null) {
    return {
      status: null,
      stdout: "",
      stderr: "",
      spawnError: missingReason ?? "护栏脚本不存在",
    };
  }

  const argv = guardArgv(guard, plan, ["bunx", ...args]);
  const spawned = spawnSync("bun", argv, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER_BYTES,
  });

  return {
    status: spawned.status,
    stdout: spawned.stdout ?? "",
    stderr: spawned.stderr ?? "",
    // 看护按「无进展超时」杀树时以专用码退出：翻成人话，`kick.log` 的「本轮没跑成」才有根因可留；
    // 不翻的话只剩「stryker 没有产出报告（退出码 76）」，读者还得自己去 `watchdog.log` 里挖。
    spawnError:
      spawned.status === GUARD_STALL_EXIT
        ? stallReasonText(stallMsOf(plan))
        : spawnFailure(spawned),
  };
}

/** 护栏脚本候选（相对 run 模块 URL）：编译产物、源码态、dist 态回退到源文件。 */
const GUARD_CANDIDATES = ["./guard.js", "./guard.ts", "../src/guard.ts"] as const;

/** 护栏脚本的解析结果：找到给路径，找不到给原因。 */
export interface GuardChoice {
  readonly path: string | null;
  readonly reason: string | null;
}

/**
 * 包自带护栏脚本的路径解析：按候选顺序找 `./guard.js`、`./guard.ts`、`../src/guard.ts`。
 *
 * 为什么带 `../src/guard.ts`：`dist/run.js` 正在重建的窗口里 `dist/guard.js` 可能暂时不存在，
 * 退回 `./guard.ts` 会指向同样不存在的 `dist/guard.ts`。
 */
export function packagedGuard(moduleUrl: string = import.meta.url): GuardChoice {
  const tried = GUARD_CANDIDATES.map((candidate) =>
    fileURLToPath(new URL(candidate, moduleUrl)),
  );
  const found = tried.find((path) => existsSync(path));
  if (found !== undefined) {
    return { path: found, reason: null };
  }

  return { path: null, reason: `护栏脚本不存在：${tried.join("、")}` };
}

/** stryker 日志的落点：与报告同一个 `reports/<时刻>/`。 */
export function strykerLogPath(reportDir: string, name: string = STRYKER_LOG_NAME): string {
  return join(reportDir, name);
}

/** 旧轮次的 stryker 日志（`stryker.log` 与多配置的 `stryker.<后缀>.log`）。 */
const LOG_FILE_PATTERN = /^stryker.*\.log$/u;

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
    for (const file of strykerLogsIn(join(reportsDir, name))) {
      rmSync(join(reportsDir, name, file), { force: true });
    }
  }
}

/** 一个轮次目录里的 stryker 日志清单；目录读不出来就当没有。 */
function strykerLogsIn(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => LOG_FILE_PATTERN.test(name));
  } catch {
    return [];
  }
}

/** 一次运行的落点：报告跑在 `reportFile`，跑完复制进 `reportDir`。 */
export interface MutationRun {
  readonly root: string;
  readonly reportDir: string;
  /**
   * `diff` 车道的标记（看护者的收窄轮）。
   *
   * 不再影响 stryker 的参数：`--ignoreStatic` 与 command runner + `coverageAnalysis: "off"`
   * 冲突，Stryker 的 options-validator 会直接抛 `ConfigError`（AGENTS.md §11.2.8 的车道差异作废）。
   */
  readonly lane?: "diff";
  readonly only?: string;
  /** 不读增量缓存（stryker 的 `--force`）。 */
  readonly force?: boolean;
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

/** 一份配置的一次跑：配置本身，加上分给它的 `--mutate` 范围（`undefined` = 跑配置里的全范围）。 */
interface ConfigTarget {
  readonly config: StrykerConfig;
  readonly only?: string;
}

/** 该配置要吃下的文件：`only` 逗号列表按本配置的 `mutate` 范围过滤。 */
export function scopedFilesOf(config: StrykerConfig, only: string): string[] {
  return only
    .split(",")
    .filter((file) => file !== "" && selectScopedFiles([file], config.mutate).length > 0);
}

/**
 * 这一轮要跑的配置：多配置逐个跑；给了 `only` 就只留给命中自己范围的那几份。
 *
 * `only` 一份配置都不命中就抛：静默当「跑完了」会把一次拼错的路径念成一次通过。
 */
export function configTargetsOf(run: MutationRun): ConfigTarget[] {
  const only = run.only;
  const configs = readStrykerConfigs(run.root);
  if (only === undefined) {
    return configs.map((config) => ({ config }));
  }

  const targets = configs.flatMap((config) => {
    const files = scopedFilesOf(config, only);

    return files.length === 0 ? [] : [{ config, only: files.join(",") }];
  });
  if (targets.length === 0) {
    throw new Error(`--only 的文件不在任何 stryker 配置的 mutate 范围里：${only}`);
  }

  return targets;
}

/** 多份配置的分数筒相加：分的口径不变，一个文件只会落在一份配置里。 */
function sumTally(tallies: readonly MutantTally[]): MutantTally {
  return tallies.reduce<MutantTally>(
    (sum, tally) => ({
      killed: sum.killed + tally.killed,
      timeout: sum.timeout + tally.timeout,
      survived: sum.survived + tally.survived,
      noCoverage: sum.noCoverage + tally.noCoverage,
      runtimeError: sum.runtimeError + tally.runtimeError,
      compileError: sum.compileError + tally.compileError,
    }),
    { killed: 0, timeout: 0, survived: 0, noCoverage: 0, runtimeError: 0, compileError: 0 },
  );
}

/**
 * 多配置的结论合并成一份：退出码取最差的，桶相加，存活清单取并集。
 *
 * 合并分是分桶相加，与任何一份配置的门槛都不可比：`scopes` 留着每份自己的分数与门槛，
 * 判定的真源是各配置自己的退出码。任一份没跑成（`tally = null`）时合并后也是 `null`。
 */
function mergeOutcomes(outcomes: readonly MutationOutcome[]): MutationOutcome {
  const [primary, ...rest] = outcomes;
  if (primary === undefined) {
    throw new Error("没有要跑的 stryker 配置");
  }

  if (rest.length === 0) {
    return primary;
  }

  const all = outcomes;
  const ran = all.filter((outcome) => outcome.tally !== null);
  const tallies = ran.flatMap((outcome) => (outcome.tally === null ? [] : [outcome.tally]));
  const tally = ran.length === all.length ? sumTally(tallies) : null;
  const survivedLocations: Record<string, number> = Object.assign(
    {},
    ...ran.map((outcome) => outcome.survivedLocations),
  );
  const survivedCounts: Record<string, number> = {};
  for (const outcome of ran) {
    for (const [file, count] of Object.entries(outcome.survivedCounts)) {
      survivedCounts[file] = (survivedCounts[file] ?? 0) + count;
    }
  }

  const spawnErrors = [
    ...new Set(all.flatMap((outcome) => (outcome.spawnError === null ? [] : [outcome.spawnError]))),
  ];
  const digest = all.find((outcome) => outcome.failureDigest !== undefined)?.failureDigest;
  const unattributed = all.reduce((sum, outcome) => sum + (outcome.unattributedFailures ?? 0), 0);

  return {
    code: Math.max(...all.map((outcome) => outcome.code)),
    scopes: all.flatMap((outcome) => outcome.scopes),
    tally,
    score: tally === null ? null : mutationScore(tally),
    survivedFiles: [...new Set(ran.flatMap((outcome) => outcome.survivedFiles))],
    survivedLocations,
    survivedCounts,
    noCoverageFiles: [...new Set(ran.flatMap((outcome) => outcome.noCoverageFiles))],
    reportPath: primary.reportPath,
    logPath: primary.logPath,
    spawnError: spawnErrors.length === 0 ? null : spawnErrors.join("；"),
    ...(digest === undefined ? {} : { failureDigest: digest }),
    ...(unattributed === 0 ? {} : { unattributedFailures: unattributed }),
  };
}

/** 跑一轮变异（多配置逐个跑）并返回结构化结论；没有报告的那份配置会让 `tally = null`。 */
export function runMutationOutcome(
  run: MutationRun,
  guardScript?: string,
  guardPlan?: GuardPlanOverride,
): MutationOutcome {
  return mergeOutcomes(
    configTargetsOf(run).map((target) => runConfig(run, target, guardScript, guardPlan)),
  );
}

/** 跑一份配置：报告按配置名落盘，日志同理，多份之间互不覆盖。 */
function runConfig(
  run: MutationRun,
  target: ConfigTarget,
  guardScript?: string,
  guardPlan?: GuardPlanOverride,
): MutationOutcome {
  const { config } = target;
  const reportFile = resolve(run.root, config.reportFile);
  const reportDir = resolve(run.root, run.reportDir);
  const reportPath = join(reportDir, reportNameOf(config.file));
  const logPath = strykerLogPath(reportDir, strykerLogNameOf(config.file));

  // 上一轮的报告必须删掉：否则这一轮 stryker 起不来时，会把旧分数当成新结论念出来。
  rmSync(reportFile, { force: true });

  const spawned = (run.stryker ??
    ((root, args) => runStryker(root, args, guardScript, guardPlan)))(
    run.root,
    strykerArgs({
      configFile: config.file,
      inPlace: config.inPlace,
      ...(run.force === true ? { force: true } : {}),
      ...(target.only === undefined ? {} : { only: target.only }),
    }),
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
        `✗ ${config.file} 没有产出报告（退出码 ${String(spawned.status)}）：日志 ${logPath}\n`,
      );
      if (digestHead !== undefined) {
        process.stderr.write(`  ${digestHead}\n`);
      }
    }

    return {
      code: 1,
      scopes: [{ file: config.file, score: null, breaking: config.break, code: 1 }],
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

  const code = summarize(tally, config.break, reportPath);
  const score = mutationScore(tally);

  return {
    code,
    scopes: [{ file: config.file, score, breaking: config.break, code }],
    tally,
    score,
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
export function runMutation(
  run: MutationRun,
  guardScript?: string,
  guardPlan?: GuardPlanOverride,
): number {
  return runMutationOutcome(run, guardScript, guardPlan).code;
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
  const run =
    deps.run ??
    ((options: MutationRun) => runMutation(options, host.guardScript, host.guardPlan));

  try {
    const args = parseArgs(deps.argv ?? process.argv.slice(2));
    const reportDir = args.reportDir ?? join(REPORTS_DIR, reportStamp(now()));

    // 多配置循环前的准备（示例 app 的依赖，见 host.prepareTree）：装不上就当场失败。
    host.prepareTree?.(root);

    if (args.diff !== undefined) {
      // 多配置：范围取所有配置的并集（spec A.3），具体哪份配置吃哪些文件由 `configTargetsOf` 分。
      const { mutate } = mergedScope(readStrykerConfigs(root));

      return runScoped(host, { base: args.diff.base, patterns: mutate, reportDir, run });
    }

    if (args.only !== undefined) {
      // `--force` 必须跟着走：丢掉它的话 `--only x.ts --force` 照旧命中增量缓存，
      // 只改测试文件时吐回上一轮的分数（正是这个开关存在的理由）。
      return run({
        root,
        reportDir,
        only: args.only,
        ...(args.force === true ? { force: true } : {}),
      });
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
      return run({
        root,
        reportDir,
        ...(args.force === true ? { force: true } : {}),
      });
    } finally {
      await stopHeartbeat();
      write(await releaseMutationLease(host, owner, { port: deps.leasePort }));
    }
  } catch (error) {
    process.stderr.write(`✗ ${error instanceof Error ? error.message : String(error)}\n`);

    return 1;
  }
}
