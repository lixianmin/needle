/** 目录项：名字 + 是不是目录（不跟随符号链接）。 */
export interface HealEntry {
    readonly name: string;
    readonly dir: boolean;
}
/** 自愈要用的文件 IO；生产用 {@link nodeHealIo}，用例注入替身。 */
export interface HealIo {
    readonly readDir: (dir: string) => readonly HealEntry[] | null;
    readonly readText: (file: string) => string | null;
    readonly writeText: (file: string, text: string) => void;
    readonly mtimeMs: (path: string) => number | null;
}
/** 失败一律折成 `null`：自愈是兜底，读不到不能把 kick 一起带崩。 */
export declare const nodeHealIo: HealIo;
/** 自愈结论：还原了哪些，以及两拨要人工核对的（路径都是仓库相对路径）。 */
export interface HealReport extends HealPlan {
    /** 备份文件自己带标记：写回去等于没修，不覆盖。 */
    readonly tainted: readonly string[];
}
/** 纯判定结果：污染的源文件里哪些有备份可用、哪些没有。 */
export interface HealPlan {
    readonly restored: readonly string[];
    readonly orphaned: readonly string[];
}
/** 文件内容里有没有 stryker 的变异标记。 */
export declare function isPolluted(text: string): boolean;
/**
 * 多个 `backup-*` 里取最新的一个（按 mtime；同 mtime 按名字降序，结果与目录返回顺序无关）。
 * 没有备份目录回 `null`。
 */
export declare function pickLatestBackup(entries: readonly {
    readonly name: string;
    readonly mtimeMs: number;
}[]): string | null;
/**
 * 纯判定：污染文件按「备份里有没有同相对路径」分成可还原与需人工核对两拨。
 * 保持入参顺序，日志与清单因此稳定。
 */
export declare function planHeal(input: {
    readonly polluted: readonly string[];
    readonly backupFiles: ReadonlySet<string>;
}): HealPlan;
/** 四支各一行：还原 / 无备份需人工核对 / 备份亦含标记 / 无需还原。 */
export declare function healNotices(report: HealReport): string[];
/**
 * 扫工作树找污染文件，再用最新备份覆盖可还原的那些。
 *
 * 没有污染时不读备份、不写任何文件（正常跑完残留的备份不会引起写操作）。
 */
export declare function healInplace(input: {
    readonly root: string;
    readonly io?: HealIo;
}): HealReport;
