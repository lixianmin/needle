/**
 * `bun run mutate` 的命令行**纯解析**：参数表、报告目录名、交给 stryker 的参数表。
 *
 * 从 `scripts/mutate.ts` 切进 `orch/core/`（台账 `t-m5hym13w`）：`scripts/**` 不在
 * `stryker.conf.json` 的 `mutate` 范围里，留在那里就永远没有分数。跑 stryker 与读写文件仍在
 * `scripts/mutate.ts`（装配与 IO 不进 `orch/core`）。
 */
/** 命令行参数：可选项，其余一律当错误（静默忽略拼错的参数等于骗人）。 */
interface MutateArgs {
    readonly only?: string;
    readonly reportDir?: string;
    readonly diff?: DiffArgs;
    /** 全量车道：不读增量缓存（只改测试文件不新增用例时必须用它）。 */
    readonly force?: boolean;
}
/** `--diff` 模式下确定的那一件事：基线。`--wait` 是必填项，不进结果。 */
interface DiffArgs {
    readonly base: string;
}
/** 东八区 `YYYY-MM-DDTHH-MM-SS`：可排序、不含冒号，直接当目录名。 */
export declare function reportStamp(now: number): string;
export declare function parseArgs(argv: readonly string[]): MutateArgs;
/** 一轮的哪个配置、哪个 `--mutate` 范围：用例不必造整个运行入参。 */
interface LaneArgs {
    readonly only?: string;
    /** 配置文件（仓库相对路径）；缺省不传，stryker 自己找 `stryker.conf.json`。 */
    readonly configFile?: string;
    /** 配置里的 `inPlace`。 */
    readonly inPlace?: boolean;
    /** 全量车道：不读增量缓存。 */
    readonly force?: boolean;
}
/**
 * stryker 的参数表（抽出来为了用例能直接钉住「哪份配置带 --inPlace」）。
 *
 * `--mutate` 是**逗号分隔**的模式列表：路径里出现逗号会被拆成两个模式（罕见，先记一笔，不处理）。
 *
 * 不再拼 `--ignoreStatic`：本仓配置是 command runner + `coverageAnalysis: "off"`，Stryker 的
 * `options-validator` 会因两者冲突直接抛 `ConfigError`，diff 车道根本起不来。
 *
 * `--inPlace` 由配置决定（spec `12-07T12-07-mutation-kick-wiring` A.1）：TS 7 原生没有
 * `ts.parseConfigFileTextToJson`，不加它时 Stryker 的沙盒改写 tsconfig 会抛 `TypeError`。
 */
export declare function strykerArgs(run: LaneArgs): string[];
export {};
