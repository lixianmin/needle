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
}
/** `--diff` 模式下确定的那一件事：基线。`--wait` 是必填项，不进结果。 */
interface DiffArgs {
    readonly base: string;
}
/** 东八区 `YYYY-MM-DDTHH-MM-SS`：可排序、不含冒号，直接当目录名。 */
export declare function reportStamp(now: number): string;
export declare function parseArgs(argv: readonly string[]): MutateArgs;
/** 一轮的哪条车道与哪个 `--mutate` 范围：只取这两项，用例不必造整个运行入参。 */
interface LaneArgs {
    readonly lane?: "diff";
    readonly only?: string;
}
/**
 * stryker 的参数表（抽出来为了用例能直接钉住「哪条车道带 --ignoreStatic」）。
 *
 * `--mutate` 是**逗号分隔**的模式列表：路径里出现逗号会被拆成两个模式（罕见，先记一笔，不处理）。
 */
export declare function strykerArgs(run: LaneArgs): string[];
export {};
