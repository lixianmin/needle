/**
 * 启动前自愈：上一轮 stryker 被 OOM / `SIGKILL` 强杀时来不及读 `.stryker-tmp/backup-*` 还原，
 * 工作树会留下带变异激活标记的源码。这里在 kick 跑轮**之前**用备份副本覆盖回去。
 *
 * 污染标记不是猜的（2026-12-11 核过 stryker 10.1.1 的 instrumenter）：
 * `@stryker-mutator/instrumenter/dist/src/util/syntax-helpers.js` 生成三个固定名字的辅助函数
 * `stryNS` / `stryCov` / `stryMutAct`，都带后缀 `_9fa48`；变异点被包成
 * `if (<激活函数>("0")) {} else { ... }`，而这三个函数声明会插在每个被变异文件的开头。
 * 所以按前缀 `stry(MutAct|Cov|NS)_` 匹配：三个名字都算，且不把后缀绑死在某个 stryker 版本上。
 *
 * 标记常量用正则拼出来：源码里写成连续字面量的话，扫描会把这个模块与它的用例自己报成
 * 「无备份，需人工核对」——自愈工具的自引用假阳性。
 *
 * **只做文件覆盖，不调任何 VCS 命令**：`git checkout` / `git restore` 会把未提交的真实改动一起冲掉。
 * 备份里没有该路径时不动文件，只留痕交人核对。
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** stryker 变异辅助函数名前缀；命中即视为被改过（见模块注释）。用正则避免自引用。 */
const MUTANT_MARKER = /stry(?:MutAct|Cov|NS)_/u;

/** stryker 的临时目录名（配置里的 `tempDirName`）。 */
const STRYKER_TMP = ".stryker-tmp";

/** 备份目录前缀（同目录下还有 `sandbox-*`，那不是备份）。 */
const BACKUP_PREFIX = "backup-";

/** 可能被 stryker 变异的源码后缀：只看这些，别把二进制当文本读。 */
const SOURCE_SUFFIXES = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

/**
 * 递归扫描时跳过的目录：`node_modules` 与构建产物不是 stryker 的变异对象，
 * `reports` / `coverage` 里还有打包后的 HTML+JS，扫它们只会白读几十 MB。
 */
const SKIP_DIRS = new Set([".git", STRYKER_TMP, "node_modules", "dist", "reports", "coverage", "logs"]);

/** 日志一行里最多列几个路径：够定位即可，整份清单会刷屏。 */
const PATHS_IN_LINE = 3;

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
export const nodeHealIo: HealIo = {
  readDir: (dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        dir: entry.isDirectory(),
      }));
    } catch {
      return null;
    }
  },
  readText: (file) => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  },
  writeText: (file, text) => {
    writeFileSync(file, text);
  },
  mtimeMs: (path) => {
    try {
      return statSync(path).mtimeMs;
    } catch {
      return null;
    }
  },
};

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
export function isPolluted(text: string): boolean {
  return MUTANT_MARKER.test(text);
}

/**
 * 多个 `backup-*` 里取最新的一个（按 mtime；同 mtime 按名字降序，结果与目录返回顺序无关）。
 * 没有备份目录回 `null`。
 */
export function pickLatestBackup(
  entries: readonly { readonly name: string; readonly mtimeMs: number }[],
): string | null {
  const backups = entries.filter((entry) => entry.name.startsWith(BACKUP_PREFIX));
  backups.sort((left, right) =>
    left.mtimeMs === right.mtimeMs
      ? right.name.localeCompare(left.name)
      : right.mtimeMs - left.mtimeMs,
  );

  return backups[0]?.name ?? null;
}

/**
 * 纯判定：污染文件按「备份里有没有同相对路径」分成可还原与需人工核对两拨。
 * 保持入参顺序，日志与清单因此稳定。
 */
export function planHeal(input: {
  readonly polluted: readonly string[];
  readonly backupFiles: ReadonlySet<string>;
}): HealPlan {
  const restore: string[] = [];
  const orphaned: string[] = [];

  for (const path of input.polluted) {
    (input.backupFiles.has(path) ? restore : orphaned).push(path);
  }

  return { restored: restore, orphaned };
}

/** 四支各一行：还原 / 无备份需人工核对 / 备份亦含标记 / 无需还原。 */
export function healNotices(report: HealReport): string[] {
  if (
    report.restored.length === 0 &&
    report.orphaned.length === 0 &&
    report.tainted.length === 0
  ) {
    return ["无需还原"];
  }

  const lines: string[] = [];
  if (report.restored.length > 0) {
    lines.push(`已还原 ${String(report.restored.length)} 个文件（${pathList(report.restored)}）`);
  }

  if (report.orphaned.length > 0) {
    lines.push(`无备份，需人工核对：${pathList(report.orphaned)}`);
  }

  if (report.tainted.length > 0) {
    lines.push(`备份亦含标记，需人工核对：${pathList(report.tainted)}`);
  }

  return lines;
}

/** 前几个路径；超了补「等」。 */
function pathList(paths: readonly string[]): string {
  const head = paths.slice(0, PATHS_IN_LINE).join(", ");

  return paths.length > PATHS_IN_LINE ? `${head} 等` : head;
}

function isSource(name: string): boolean {
  return SOURCE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** 递归列出文件（相对 `dir` 的路径，`/` 分隔），跳过 {@link SKIP_DIRS}。 */
function listFiles(
  dir: string,
  io: HealIo,
  keep: (name: string) => boolean,
  rel = "",
): string[] {
  const entries = io.readDir(dir);
  if (entries === null) {
    return [];
  }

  const found: string[] = [];
  for (const entry of entries) {
    const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.dir) {
      if (!SKIP_DIRS.has(entry.name)) {
        found.push(...listFiles(join(dir, entry.name), io, keep, path));
      }
    } else if (keep(entry.name)) {
      found.push(path);
    }
  }

  return found;
}

/** `<root>/.stryker-tmp/backup-*` 里最新那份的绝对路径；没有回 `null`。 */
function latestBackupDir(root: string, io: HealIo): string | null {
  const tmp = join(root, STRYKER_TMP);
  const entries = io.readDir(tmp) ?? [];
  const backups = entries
    .filter((entry) => entry.dir)
    .flatMap((entry) => {
      const mtimeMs = io.mtimeMs(join(tmp, entry.name));

      return mtimeMs === null ? [] : [{ name: entry.name, mtimeMs }];
    });
  const latest = pickLatestBackup(backups);

  return latest === null ? null : join(tmp, latest);
}

/**
 * 扫工作树找污染文件，再用最新备份覆盖可还原的那些。
 *
 * 没有污染时不读备份、不写任何文件（正常跑完残留的备份不会引起写操作）。
 */
export function healInplace(input: {
  readonly root: string;
  readonly io?: HealIo;
}): HealReport {
  const io = input.io ?? nodeHealIo;
  const polluted = listFiles(input.root, io, isSource)
    .filter((path) => isPolluted(io.readText(join(input.root, path)) ?? ""))
    .sort();

  if (polluted.length === 0) {
    return { restored: [], orphaned: [], tainted: [] };
  }

  const backupDir = latestBackupDir(input.root, io);
  if (backupDir === null) {
    return { restored: [], orphaned: polluted, tainted: [] };
  }

  // keep: () => true —— 备份里是 stryker 复制过的任意文件，按路径集合比对，不按后缀猜。
  const backupFiles = new Set(listFiles(backupDir, io, () => true));
  const plan = planHeal({ polluted, backupFiles });
  const restored: string[] = [];
  const orphaned = [...plan.orphaned];
  const tainted: string[] = [];

  for (const path of plan.restored) {
    const text = io.readText(join(backupDir, path));
    if (text === null) {
      // 列得出来却读不出来：按「无备份」处理，绝不写半截内容。
      orphaned.push(path);
      continue;
    }

    if (isPolluted(text)) {
      // 上轮自愈失败后 stryker 在污染树上起的备份：写回去污染依旧，还要报「已还原」。
      tainted.push(path);
      continue;
    }

    io.writeText(join(input.root, path), text);
    restored.push(path);
  }

  return { restored, orphaned, tainted };
}
