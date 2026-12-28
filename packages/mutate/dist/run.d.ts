import type { GuardPlanOverride, Host } from "./host.js";
import { type HeartbeatJob, type LeasePort } from "./lock.js";
import { type MutantTally, type SurvivedCounts, type SurvivedLocations } from "./mutation-tally.js";
/** 报告与日志的根目录（仓库相对路径）。 */
export declare const REPORTS_DIR = "reports";
/** stryker 自己的输出（stdout + stderr）：失败的真因只在这里。 */
export declare const STRYKER_LOG_NAME = "stryker.log";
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
export declare const DEFAULT_CONFIG_FILE = "stryker.conf.json";
/** 读一份配置。`file` 缺省是 `stryker.conf.json`（多配置时由 {@link readStrykerConfigs} 逐个给）。 */
export declare function readStrykerConfig(root: string, file?: string): StrykerConfig;
/** 根目录的配置文件清单（字典序，`stryker.conf.json` 排在前面）。一份都没有就抛。 */
export declare function strykerConfigFiles(root: string): string[];
/**
 * 读根目录的全部配置：多配置逐个跑（spec `12-07T12-07-mutation-kick-wiring` A.2）。
 *
 * 两份配置指向同一个 `incrementalFile` 时抛错：那是静默串缓存的唯一来源，读到就该当场拒。
 */
export declare function readStrykerConfigs(root: string): StrykerConfig[];
/**
 * 多配置合并出的范围：`mutate` 取并集，`break` 只在单配置时给出。
 *
 * 多配置时合并分是各配置分桶相加，与任何一份配置的门槛都不可比：honox 93.7 / logo 85.5
 * 这种「一份过一份不过」正是反例，印「93% 对门槛 85.5」会让读者把真单当工具故障关掉。
 * 判定看每份配置自己的退出码，摘要与开单逐份印（{@link ScopeScore}）。
 */
export declare function mergedScope(configs: readonly StrykerConfig[]): {
    readonly break: number | null;
    readonly mutate: readonly string[];
};
/**
 * 该配置的报告落点名：主配置仍是 `mutation.json`（kick 的 `reports/<时刻>/mutation.json` 不变），
 * 其余配置带后缀，多份报告在同一目录里互不覆盖。
 */
export declare function reportNameOf(file: string): string;
/** 该配置的 stryker 日志名：与报告同一套后缀，多配置的现场各留一份。 */
export declare function strykerLogNameOf(file: string): string;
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
export declare function spawnFailure(spawned: {
    readonly error?: Error;
    readonly signal: string | null;
}): string | null;
/** stryker 的调用口：用例注入假实现，生产走 `bunx`。 */
export type StrykerRunner = (root: string, args: readonly string[]) => StrykerRun;
/**
 * 变异作业那一份看护计划：**总时长不设上限**（跑几小时是正常的），只靠 RSS 与无进展两条判据。
 *
 * 提成常量而不是就地拼两份：交给看护的 `--stall-ms` 与事后写进 `kick.log` 的放弃原因是同一个值，
 * 否则日志会报一个从没生效过的秒数。
 */
export declare const STRYKER_GUARD_PLAN: {
    stallMs?: number;
    rssMb: number;
    timeoutBin: string;
    label: string;
    timeoutMs: number;
};
/**
 * 本次真正交给看护的计划：缺省 {@link STRYKER_GUARD_PLAN}，宿主给了覆盖就只换对应的那两个值。
 *
 * 校验放在拼 argv 之前：非法值当场抛，不能带着一个「看着像真的」的阈值跑几小时。
 */
export declare function strykerGuardPlan(override?: GuardPlanOverride): {
    stallMs?: number;
    rssMb: number;
    timeoutBin: string;
    label: string;
    timeoutMs: number;
};
/**
 * 生产实现：`bunx stryker …`，输出收进管道。
 *
 * 不能用 `stdio: "inherit"`：kick 是 detach 起的，那条管道没人读。输出落盘后再回显。
 * 套护栏脚本：**总时长不设上限**（变异跑几小时是正常的），按整棵树 RSS 与「多久没有新输出」杀。
 * 门限可由宿主覆盖（`host.guardPlan`）；不给就是 8 GB / 20 分钟。
 */
export declare function runStryker(root: string, args: readonly string[], guardScript?: string, guardPlan?: GuardPlanOverride): StrykerRun;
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
export declare function packagedGuard(moduleUrl?: string): GuardChoice;
/** stryker 日志的落点：与报告同一个 `reports/<时刻>/`。 */
export declare function strykerLogPath(reportDir: string, name?: string): string;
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
export declare function summarize(tally: MutantTally, breaking: number | null, reportPath: string): number;
/** 一份配置的一次跑：配置本身，加上分给它的 `--mutate` 范围（`undefined` = 跑配置里的全范围）。 */
interface ConfigTarget {
    readonly config: StrykerConfig;
    readonly only?: string;
}
/** 该配置要吃下的文件：`only` 逗号列表按本配置的 `mutate` 范围过滤。 */
export declare function scopedFilesOf(config: StrykerConfig, only: string): string[];
/**
 * 这一轮要跑的配置：多配置逐个跑；给了 `only` 就只留给命中自己范围的那几份。
 *
 * `only` 一份配置都不命中就抛：静默当「跑完了」会把一次拼错的路径念成一次通过。
 */
export declare function configTargetsOf(run: MutationRun): ConfigTarget[];
/** 跑一轮变异（多配置逐个跑）并返回结构化结论；没有报告的那份配置会让 `tally = null`。 */
export declare function runMutationOutcome(run: MutationRun, guardScript?: string, guardPlan?: GuardPlanOverride): MutationOutcome;
/** 跑一轮变异并打印结论；返回退出码。 */
export declare function runMutation(run: MutationRun, guardScript?: string, guardPlan?: GuardPlanOverride): number;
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
