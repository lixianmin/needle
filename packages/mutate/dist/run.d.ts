import type { Host } from "./host.js";
import { type HeartbeatJob, type LeasePort } from "./lock.js";
import { type MutantTally, type SurvivedCounts, type SurvivedLocations } from "./mutation-tally.js";
/** 报告与日志的根目录（仓库相对路径）。 */
export declare const REPORTS_DIR = "reports";
/** stryker 自己的输出（stdout + stderr）：失败的真因只在这里。 */
export declare const STRYKER_LOG_NAME = "stryker.log";
/** `stryker.conf.json` 里本脚本读的三项：判退出码的门槛、报告落点、diff 车道要的交集范围。 */
export interface StrykerConfig {
    readonly break: number | null;
    readonly reportFile: string;
    readonly mutate: readonly string[];
}
export declare function readStrykerConfig(root: string): StrykerConfig;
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
export declare function spawnFailure(spawned: {
    readonly error?: Error;
    readonly signal: string | null;
}): string | null;
/** stryker 的调用口：用例注入假实现，生产走 `bunx`。 */
export type StrykerRunner = (root: string, args: readonly string[]) => StrykerRun;
/**
 * 生产实现：`bunx stryker …`，输出收进管道。
 *
 * 不能用 `stdio: "inherit"`：kick 是 detach 起的，那条管道没人读。输出落盘后再回显。
 * 套护栏脚本：**时间不设上限**（变异跑几小时是正常的），只按整棵树 RSS 杀（默认 8 GB）。
 */
export declare function runStryker(root: string, args: readonly string[], guardScript?: string): StrykerRun;
/**
 * 包自带护栏脚本的路径：编译后是 `dist/guard.js`，源码态是 `src/guard.ts`。
 *
 * 为什么按存在性选：包在 needle 仓里跑测试时走 `.ts`，被 teacher / foreman 通过 `link:` 消费时走 `dist`。
 */
export declare function packagedGuard(): string;
/** stryker 日志的落点：与报告同一个 `reports/<时刻>/`。 */
export declare function strykerLogPath(reportDir: string): string;
/**
 * 清掉旧的 stryker 日志（只清成功轮次）：成功留最近 5 份，失败全留。
 *
 * 目录名是东八区时刻，字典序就是时间序；`keepDir` 是本轮那个目录，永不进删除清单。
 */
export declare function pruneStrykerLogs(reportsDir: string, keepDir: string): void;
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
export declare function summarize(tally: MutantTally, breaking: number | null, reportPath: string): number;
/** 跑一轮变异并返回结构化结论（kick 用它渲染摘要）；没有报告时 `tally = null`。 */
export declare function runMutationOutcome(run: MutationRun, guardScript?: string): MutationOutcome;
/** 跑一轮变异并打印结论；返回退出码。 */
export declare function runMutation(run: MutationRun, guardScript?: string): number;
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
export declare function mutateMain(host: Host, deps?: MutateDeps): Promise<number>;
export {};
