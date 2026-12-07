/**
 * `bun run mutate` 的命令行**纯解析**：参数表、报告目录名、交给 stryker 的参数表。
 *
 * 从 `scripts/mutate.ts` 切进 `orch/core/`（台账 `t-m5hym13w`）：`scripts/**` 不在
 * `stryker.conf.json` 的 `mutate` 范围里，留在那里就永远没有分数。跑 stryker 与读写文件仍在
 * `scripts/mutate.ts`（装配与 IO 不进 `orch/core`）。
 */

import { SHANGHAI_OFFSET_MS } from "./mutation-tally.js";

/** `--diff` 的默认基线（spec `11-23T23-07-mutate-diff-lane`）。 */
const DEFAULT_BASE = "main";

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
export function reportStamp(now: number): string {
  const shifted = new Date(now + SHANGHAI_OFFSET_MS).toISOString();

  return shifted.slice(0, 19).replaceAll(":", "-");
}

export function parseArgs(argv: readonly string[]): MutateArgs {
  let only: string | undefined;
  let reportDir: string | undefined;
  let diff = false;
  let wait = false;
  let force = false;
  const bases: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] ?? "";
    if (flag === "--diff") {
      diff = true;
      continue;
    }

    if (flag === "--wait") {
      wait = true;
      continue;
    }

    if (flag === "--force") {
      force = true;
      continue;
    }

    if (!flag.startsWith("--")) {
      bases.push(flag);
      continue;
    }

    if (diff) {
      throw new Error(`${flag} 不能与 --diff 一起用`);
    }

    const value = argv[index + 1];
    if (flag !== "--only" && flag !== "--report-dir") {
      throw new Error(`未知参数：${flag}`);
    }

    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${flag} 需要一个值`);
    }

    if (flag === "--only") {
      only = value;
    } else {
      reportDir = value;
    }

    index += 1;
  }

  if (diff) {
    if (!wait) {
      throw new Error("--diff 需要 --wait（拿不到锁就每秒轮询，不设超时）");
    }

    // --force 只属于全量车道：diff 车道的分数不与全量可比，不该被清缓存影响。
    if (force) {
      throw new Error("--force 只与全量车道一起用（不能与 --diff 一起用）");
    }

    // --only / --report-dir 写在 --diff 前面时也会落到这两个变量里：不在这里拒就会被静默丢掉。
    if (only !== undefined || reportDir !== undefined) {
      throw new Error("--only / --report-dir 不能与 --diff 一起用");
    }

    if (bases.length > 1) {
      throw new Error("--diff 至多一个基线参数");
    }

    return { diff: { base: bases[0] ?? DEFAULT_BASE } };
  }

  if (wait) {
    throw new Error("--wait 只与 --diff 一起用");
  }

  if (bases.length > 0) {
    throw new Error("位置参数（基线）只与 --diff 一起用");
  }

  return {
    ...(only === undefined ? {} : { only }),
    ...(reportDir === undefined ? {} : { reportDir }),
    ...(force ? { force } : {}),
  };
}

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
export function strykerArgs(run: LaneArgs): string[] {
  return [
    "stryker",
    "run",
    ...(run.configFile === undefined ? [] : [run.configFile]),
    ...(run.only === undefined ? [] : ["--mutate", run.only]),
    ...(run.force === true ? ["--force"] : []),
    ...(run.inPlace === true ? ["--inPlace"] : []),
  ];
}
