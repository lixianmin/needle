/**
 * 门禁日志的**文件名与保留策略**（纯函数，落 `core/` 以便进覆盖率与变异）。
 *
 * 为什么要有这一层（`2026-11-20-gates-step-signal-forensics`）：门禁日志过去固定写
 * `<key>--gates.log`，同一张单每跑一次全档门禁就**覆盖**上一份。2026-11-20 那条事故的现场就是这么没的：
 * 19:15 那份被 19:19 那份踩掉，两次红只剩一份，而两份恰好是不同的死法。
 *
 * 口径三条：
 *
 * 1. **一次运行一个文件**，名里带日期时间（东八区，`AGENTS.md` §12）与交付的短 sha——同一张单的两次
 *    运行按文件名就能排出先后，且日期在前，字典序就是时间序（保留策略靠它排序）。
 * 2. **失败全留**：红的那份是现场，删了就再也取不回来（门禁跑在临时树里，树跑完就删）。
 * 3. **成功留最近 N 份**（{@link GATES_LOG_KEEP_PASS}）：绿的那份只是对照基线（「上一次成功用了多久」、
 *    「绿的那次 `coverage` 花了多少秒」），留最近几份够用；全留会让 `.orch/` 每跑一次门禁就多几百 KB，
 *    而大多数运行是绿的。
 */

import { isoIn8Timezone } from "./time.js";

/**
 * 成功日志保留份数：`5`。
 *
 * 判据是「够对照，不够占地」：一份全档门禁日志动辄几百 KB（`coverage` 的测试输出全在里面），而同一张单
 * 连续五次绿之后再回头比对的场景几乎不存在；反过来说只留 1 份的话，「上一次绿」与「上上次绿」之间
 * 的用时差就比不出来了（排查慢在哪一步时最先看的就是这个差）。
 *
 * **这个数只影响成功日志**；失败日志一份都不删。
 */
export const GATES_LOG_KEEP_PASS = 5;

/**
 * 保留口径的正文：**一处文案**（`gatesLogNotice` 拼进回执）。
 *
 * spec 范围 3（「保留最近 N 份，N 由实现定，**回执说明**」）与 tasks 2.2（「写进实现注释**与回执**」）
 * 要的是同一个东西：只看回执的人也能知道第 6 份绿日志为何消失、红日志为何永不清理。
 * 只写在模块注释里等于没写——那道要求的一半落空。
 */
const RETENTION = `失败日志全留，成功日志保留最近 ${GATES_LOG_KEEP_PASS} 份，理由见 core/orch/gate-log-files.ts`;

/**
 * 回执里「日志在哪」那一句：`完整日志：<路径>（<保留口径>）`。
 *
 * 三个调用点（绿回执 / `merge` 落地门禁 / `review` 门禁红与中断）共用这一份：
 * 保留口径抄成三份文案时，改一处就留下两处假话。
 */
export function gatesLogNotice(logPath: string): string {
  return `完整日志：${logPath}（${RETENTION}）`;
}

/** 一段日志是「跑绿了」还是「跑红了」：两者保留策略不同，所以必须能从头文件名读回来。 */
type GatesLogOutcome = "pass" | "fail";

/** 文件名里短 sha 的长度：与 `core/orch/gate-evidence.ts` 的回执口径同一个数（8）。 */
const SHORT_SHA = 8;

/**
 * 东八区 ISO 串（`core/orch/time.ts` 的 `isoIn8Timezone`）里两段的定长切片：
 * `YYYY-MM-DDTHH:MM:SS.mmm+08:00` ⇒ 日期 `[0, 10)`、时刻（含毫秒）`[11, 23)`。
 */
const DATE_SLICE_END = 10;
const CLOCK_SLICE_START = 11;
const CLOCK_SLICE_END = 23;

/**
 * 门禁日志的**落点目录**（仓库相对路径）。
 *
 * 大文本不进事件流（`logs/*.log`）：一条门禁输出动辄几百 KB，塞进去 `grep` / `tail` 就废了。
 * 事件流里只留一行 `lane: gate` 的指针，正文在这里。
 */
export const GATES_LOG_DIR = "logs/gates";

/** 门禁跑的阶段：评审快档 / 落地全档。两者分文件，回执按 `<key>` 就能列出来。 */
export type GatesPhase = "merge" | "review";

/**
 * 门禁日志的文件名：`<key>--<phase>--<YYYYMMDD>-<HHMMSSmmm>-<短 sha>-<pass|fail>.log`。
 *
 * 毫秒进名字不是洁癖：同一 key 的两次运行可能落在同一秒（重跑一条刚红的门禁只要几秒），而
 * 「同一路径不许被下一次运行覆盖」是这一单的硬要求。带上毫秒之后，同一 key 在同一毫秒内起两次
 * 才会撞名——那时两次运行的日志内容本来就分不出谁是谁。
 *
 * `at` 由调用方给（缺省 `Date.now()`），于是用例能把文件名钉死，不必与时钟赛跑。
 */
export function gatesLogFile(input: {
  /** 任务 key（`11-24T13-03-x--1`）。 */
  readonly key: string;
  readonly phase: GatesPhase;
  /** 交付 `HEAD`（完整 sha；只取前 8 位进名字）。 */
  readonly head: string;
  readonly at: number;
  readonly ok: boolean;
}): string {
  // `2026-11-20T19:15:03.123+08:00` → `20261120` + `191503123`：日期在前，字典序就是时间序。
  const iso = isoIn8Timezone(input.at);
  const date = iso.slice(0, DATE_SLICE_END).replace(/-/gu, "");
  const clock = iso.slice(CLOCK_SLICE_START, CLOCK_SLICE_END).replace(/[:.]/gu, "");

  return `${input.key}--${input.phase}--${date}-${clock}-${input.head.slice(0, SHORT_SHA)}-${input.ok ? "pass" : "fail"}.log`;
}

/** 某个 `key` 的门禁日志文件名前缀（跨 phase）：命名、「最近一份」与保留清单共用一处。 */
export function gatesLogPrefix(key: string): string {
  return `${key}--`;
}

/**
 * 门禁日志文件名的**逆向**解析：时间戳（`YYYYMMDD-HHMMSSmmm`，字典序 = 时间序）与结论。
 *
 * 命名只写一处（{@link gatesLogFile}），解析也只写一处：交接块第 1 段要「最近一次门禁的结论」，
 * 在宿主里再手写一遍正则，命名一改它就静默匹配不到，把「读不到」写成「没有日志」——正是那个模块
 * 声称要避免的事故。
 */
interface GatesLogName {
  readonly stamp: string;
  readonly outcome: GatesLogOutcome;
}

/** 文件名里的时间戳与结论；不是门禁日志（没有时间戳 / 短 sha / 结论词）就 `null`。 */
export function parseGatesLogName(file: string): GatesLogName | null {
  const matched = /(\d{8})-(\d{9})-[0-9a-f]+-(pass|fail)\.log$/u.exec(file);
  if (matched === null) {
    return null;
  }

  return {
    // Stryker disable next-line StringLiteral: 两个分组都是必匹配的（`\d{8}` / `\d{9}`），`matched[n]` 恒为字符串，
    // `?? ""` 不可达；留着只因 `RegExpExecArray` 的索引类型带 `undefined`。
    stamp: `${matched[1] ?? ""}-${matched[2] ?? ""}`,
    outcome: matched[3] === "pass" ? "pass" : "fail",
  };
}

/** 「最近一份门禁日志」：入参是目录项清单，不是目录。 */
interface LatestGatesLog extends GatesLogName {
  readonly file: string;
}

/**
 * 清单里最新的一份门禁日志（没有日志回 `null`）。
 *
 * 入参是**清单**而不是目录：`readdirSync` 的顺序 Node 不保证，排序放在这里，于是用例可以按倒序喂
 * 文件名来钉住「结果与目录返回顺序无关」。排序先按文件名里的时刻；同毫秒时再按文件名升序——
 * 比较器相等必须回 0，回 -1 会让两份同毫秒日志的先后由排序实现决定，块的第 1 段就会在不同机器上
 * 报不同结论。
 */
export function latestGatesLog(files: readonly string[]): LatestGatesLog | null {
  const logs = files.flatMap((file) => {
    const parsed = parseGatesLogName(file);

    return parsed === null ? [] : [{ file, ...parsed }];
  });

  logs.sort((left, right) =>
    left.stamp === right.stamp
      ? left.file.localeCompare(right.file)
      : right.stamp.localeCompare(left.stamp),
  );

  return logs[0] ?? null;
}

/**
 * 保留策略的**通用那一层**：只留最近的 `keep` 份，按名字升序删最旧的。
 *
 * 筛选留给调用方（只有成功那批该进这里：失败是现场，一份都不删），于是门禁日志
 * （{@link gateLogsToPrune}）与 stryker 日志（`scripts/mutate.ts` 的 `reports/<时刻>/stryker.log`）
 * 共用同一份计数与排序，不各写一遍。
 *
 * 排序必须自己排：入参来自 `readdirSync`，Node **不保证**有序（用例按倒序喂入参来钉这一条）。
 * 用名字而不是 mtime：名字里的日期时间在写入时就定了，mtime 会被 `cp` / 备份工具改写。
 *
 * `keepFile` 是**刚写入**的那一份：永远不进删除清单。它不是炫耀干净——`at` 是这一轮的**开始**时刻，
 * 同名并发时「先起后完」的那次名字可能比已有的全部更旧，不排除它就会在刚落盘后立刻被自己
 * 这次的保留策略删掉，回执里那条路径当场成死链（正是本单要消灭的「现场没留」）。它仍然计入份数，
 * 所以总份数不会因此超限。
 */
export function newestToPrune(
  files: readonly string[],
  options: { readonly keep?: number; readonly keepFile?: string | null } = {},
): string[] {
  // `keep <= 0` 时也不许全删：一次运行刚写的这份永远是「最近」的一份，留 1 份是下界。
  const keepCount = Math.max(options.keep ?? GATES_LOG_KEEP_PASS, 1);
  const overflow = files.length - keepCount;
  // 这条护栅**承重**：`files.length < keepCount` 时 `overflow` 是负数，少了它就会走到 `slice(0, -2)`，
  // 而 `slice` 的负下标从尾部数（`["a","b","c"].slice(0, -2)` 得 `["a"]`），本该一份都不删的清单
  // 会变成「删最旧的那份」。`newestToPrune(["a","b","c"], { keep: 5 })` 就是钉它的用例。
  //
  // 本行四个变体逐个交代（**不加豁免**，可杀的由用例杀，等价的登记在 worklog 的「C 类」）：
  // - `ConditionalExpression` → `false` / 空块：可区分（落到 `slice(0, 负数)`），已由上面那条用例杀掉。
  // - `EqualityOperator` → `>`：把护栅变成 `if (overflow > 0) return []`，超额时一份都不删，
  //   `newestToPrune(names, { keep: 2 })` 用例红。
  // - `EqualityOperator` → `<`：唯一等价的一个——只在 `overflow === 0` 上与本体不同，
  //   那时 `slice(0, 0)` 也回 `[]`。
  if (overflow <= 0) {
    return [];
  }

  return files
    .filter((file) => file !== options.keepFile)
    .sort()
    .slice(0, overflow);
}

/**
 * 该删哪些门禁日志（返回文件名，不删文件——删除是宿主的事）。
 *
 * 只删**成功**日志里最旧的那些，超出 `keep`（缺省 {@link GATES_LOG_KEEP_PASS}）的部分；失败日志一份
 * 都不返回。计数与排序复用 {@link newestToPrune}（stryker 日志用的也是这一层）。
 *
 * `files` 是同一个 `<orch>` 目录里的全部目录项（不是只挑好的一批）：过滤与排序都在这里判，
 * 于是「拿错前缀」「把失败也删了」这类错在本函数内就看得见，用例断言的是它返回的**清单**。
 */
export function gateLogsToPrune(
  files: readonly string[],
  name: string,
  options: { readonly keep?: number; readonly keepFile?: string | null } = {},
): string[] {
  // 只看自己这个 name 的**成功**日志：前缀带 `--gates-`，所以 `a` 列不到 `a--merge` 的。
  const prefix = gatesLogPrefix(name);
  const passes = files.filter((file) => file.startsWith(prefix) && file.endsWith("-pass.log"));

  return newestToPrune(passes, options);
}
