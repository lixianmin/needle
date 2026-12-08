/**
 * 外部看护的**常量与纯判定**：RSS 上限、采样间隔、`ps` 表解析、整棵树 RSS、日志行、参数表，
 * 以及子进程退出后看护怎么收尾（信号 → 退出码、阈值比较、退出码合成）。
 *
 * 为什么要有外部看护（台账 `t-5vkpz3e2`）：2026-11-26 12:0x 一个 worktree 的 `bun test` 涨到 36 GB，
 * 挤爆整机内存与 swap。两条已核实的事实决定了形态：
 *
 * 1. `ulimit -v` 对 Bun **无效**（300 MB 上限下 `bun -e` 仍能分配 2000 MB）——限内存只能靠外部采样 + kill。
 * 2. `bun --timeout` 对**同步死循环**无效（定时器靠事件循环，死循环期间不触发）——超时必须来自外部
 *    `timeout`，由看护进程起它。
 *
 * 看护本体在 `orch/host/guard.ts`（起进程、发信号是宿主的事）；这里只放用例能直接钉住的判定，于是
 * 解析与阈值不进变异沙箱的盲区。
 */

import { constants } from "node:os";

/**
 * 整棵进程树 RSS 的上限（MB）：**8 GB**。
 *
 * 定 8 GB 的依据是事故两侧的实测：出事那轮涨到 36 GB；同一 worktree 的相关测试文件在 **4 GB** 上限
 * 下全过（spec「现状」第 3 条），所以 4 GB 是已知合法峰值。取 2 倍余量：既不会把正常跑飞的尖峰
 * 误杀（`bun test` 全量在这台机器上实测个位数百分比），又在 32 GB 机器被拖进 swap 之前收手——
 * 阈值越低越安全，但低到 4 GB 以内就会误杀那次本来能过的测试。
 */
export const WATCHDOG_RSS_LIMIT_MB = 8 * 1024;

/**
 * RSS 采样间隔（毫秒）：**1 秒**。
 *
 * 事故里的分配速率是 GB/秒级，1 秒采样最多过冲约 1 GB——8 GB 阈值留了 3 个过冲的余量。
 * 采样手段是 `ps -Ao pid=,ppid=,rss=`（一次约 10 ms），1 秒一次占空比约 1%，不值得为它省。
 */
export const WATCHDOG_SAMPLE_INTERVAL_MS = 1000;

/**
 * 多久**没有任何新输出**就判死（毫秒）：**20 分钟**。
 *
 * 为什么要有这条判据（台账事故 2026-12-08）：一轮变异作业跑了两小时十四分后整棵树 0.0% CPU，
 * 它持着全机单槽锁（心跳续期，永不自然过期），后续三次 kick 全被「已有作业在跑」挡掉。
 * 变异的总时长上限是 `0`（跑几小时是正常的），看护只剩 RSS 一条判据——**卡住不算超限**，于是无限期挂着。
 *
 * 定 20 分钟的依据：一轮变异体通常几分钟内就有输出；二十分钟一个字节都没有，不是慢，是卡住了。
 * 与 {@link MUTATE_TIMEOUT_MS}（60 分钟的总时长上限）语义不同、并存：那个管「跑太久」，这个管「不动了」。
 */
export const WATCHDOG_STALL_MS = 20 * 60 * 1000;

/**
 * 变异一轮的外部超时（毫秒）：**60 分钟**。
 *
 * 全量一轮实测 20 分钟左右（`stryker.conf.json` 的 `timeoutMS` 只管沙箱内单个突变体），1 小时的
 * 上限是 3 倍余量：既盖住慢机器，又不会让一次卡死的 dry run 占着单槽锁到天亮。
 */
export const MUTATE_TIMEOUT_MS = 60 * 60 * 1000;

/** 外部 `timeout` 到点的退出码（coreutils 惯例）。看护用它报「外置超时」，**只在自己的截止时刻
 * 真的过去了才写这句**：子进程自己以 124/137 退出时原码透传，不冤枉外置 `timeout`。 */
export const GUARD_TIMEOUT_EXIT = 124;

/** 看护自己按 RSS 阈值杀树时的专用退出码：**75**（sysexits 的 `EX_TEMPFAIL`：临时故障，可重跑）。
 *
 * 以前这里报 137，与「子进程被 SIGKILL」同一个码：回执只能把两种完全不同的处置（重跑 / 查真因）
 * 念成同一句（2026-11-26 19:23 那张单的门禁退 1 也被念成 crashed）。专用码让「看护自己杀树」
 * 与 124（超时）、137（信号杀）三者分得开。 */
export const GUARD_RSS_KILL_EXIT = 75;

/** 看护自己按「无进展超时」杀树时的专用码：**76**。
 *
 * 与 75（RSS 超限）分开的理由同上一段的注释：回执要能分得开两种处置——
 * 内存超标是「重跑 / 缩小范围」，卡死是「先查它为什么不动」。也与 124（到点）分开：
 * 那说明耗时真的长，这个说明它根本没在干活。 */
export const GUARD_STALL_EXIT = 76;

/** 子进程被信号杀死时的退出码（shell 惯例）：`128 + SIGKILL(9)` = 137。
 *
 * 它不再是看护自己杀树的码（那是 {@link GUARD_RSS_KILL_EXIT}）：137 现在只有一个含义——
 * 某个子进程真的死于 SIGKILL。 */
export const GUARD_KILL_EXIT = 128 + 9;

/**
 * RSS 是否已经过阈值该杀树：**严格大于**才杀。
 *
 * `--rss-mb` 给的是上限，等于上限还在范围内：门禁正常峰值就在 4 GB 上下，溢出 1 MB 就杀会把一次本来
 * 能过的运行变成假红。
 */
export function shouldKill(rssMb: number, limitMb: number): boolean {
  return rssMb > limitMb;
}

/**
 * 是否该按「无进展」放弃：静默时长**达到**阈值即判死（`>=`），`stallMs` 为 0 时关闭这条判据。
 *
 * 与 {@link shouldKill} 的 `>` 相反是有意的：RSS 阈值是「上限」，刚好等于上限还在范围内；
 * 而 stall 阈值是「容忍多久没有输出」，刚好到点就是到点了。
 */
export function stallExpired(silentMs: number, stallMs: number): boolean {
  return stallMs > 0 && silentMs >= stallMs;
}

/**
 * 子进程被信号杀死（`exit` 的 `code` 为 `null`）时的退出码：`128 + 信号编号`，与 shell 的读法一致。
 *
 * 信号也拿不到（`null`）时给 1：没有可透传的码，也不能把「不知道怎么就没了」报成成功。
 */
export function signalExit(signal: NodeJS.Signals | null): number {
  // Stryker disable next-line ConditionalExpression: 等价突变体——把 `signal === null` 恒判亏也观察不到：`constants.signals` 里没有"null"这个键，查表同样得 undefined，`?? 0` 兜成 0，与 true 支同一个结果（`false` 变异体存活即此故；`true` 变异体由下面的 SIGTERM 用例杀掉）
  const number = signal === null ? 0 : (constants.signals[signal] ?? 0);

  return number === 0 ? 1 : 128 + number;
}

/** 子进程退出时看护手里的全部事实（只看事实，不看它是不是该写日志）。 */
export interface ExitFacts {
  /** 子进程的退出码；被信号杀死时为 `null`。 */
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** 看护自己按 RSS 阈值杀过树。 */
  readonly rssKilled: boolean;
  /** 外部 `timeout` 起不来，看护自带计时器到过点。 */
  readonly ownTimeout: boolean;
  /**
   * 看护自己按「超过 `stallMs` 没有任何新输出」杀过树。
   *
   * **可选**：本包被 foreman 通过 `link:` 以 `dist/*.d.ts` 消费，它的 `orch/host/guard-main.ts` 直接
   * 构造 `ExitFacts` 字面量。新增字段一律可选，不改严旧形状，否则合并那一刻 foreman 的 typecheck 就红。
   */
  readonly stalled?: boolean;
  /** 子进程是包在外部 `timeout` 里起的。 */
  readonly wrapped: boolean;
  /** 外置 `timeout` 的截止时刻已经过去。 */
  readonly pastDeadline: boolean;
}

/** 看护的退出结论。 */
interface GuardExit {
  readonly code: number;
  /** 只在「外置 `timeout` 真的到点」时为真：调用方据此写那一行超时日志。 */
  readonly timedOut: boolean;
}

/**
 * 退出码合成：看护自己按 RSS 杀树 → 专用码 75；按无进展超时杀树 → 专用码 76；自带计时器到点 → 124；
 * 外置 `timeout` 到点 → 124（并要写一行日志）；其余原码透传（被信号杀死时走 `signalExit`）。
 *
 * 顺序是优先级，不是巧合：杀树与自带计时器都是看护自己的结论，比子进程怎么退的更有信息量。
 */
export function guardExit(facts: ExitFacts): GuardExit {
  if (facts.rssKilled) {
    return { code: GUARD_RSS_KILL_EXIT, timedOut: false };
  }

  if (facts.stalled === true) {
    return { code: GUARD_STALL_EXIT, timedOut: false };
  }

  if (facts.ownTimeout) {
    return { code: GUARD_TIMEOUT_EXIT, timedOut: false };
  }

  const { code } = facts;
  // 外置 `timeout` 到点就是这么退的（先 `TERM` → 124；宽限后 `KILL` → 137）。
  // **只看自己的截止时刻是否已过**：没过就是子进程自己以 124/137 退出（它可能本来就这么退），
  // 原码透传——不然日志会把真相赖到外置 `timeout` 头上。
  if (
    facts.wrapped &&
    (code === GUARD_TIMEOUT_EXIT || code === GUARD_KILL_EXIT) &&
    facts.pastDeadline
  ) {
    return { code: GUARD_TIMEOUT_EXIT, timedOut: true };
  }

  return { code: code === null ? signalExit(facts.signal) : code, timedOut: false };
}

/**
 * 杀树时扫几轮：**3 轮**。
 *
 * 一轮「扫描 → 逐个 SIGKILL」之间，还活着的父进程能再起孩子（内层看护的 `timeout`、`bun test` 的
 * 并行 runner）。第二轮会看到上一轮之后才起来的进程，第三轮再确认一次。3 轮 × 100 ms 把窗口
 * 压到毫秒级，又不至于让看护的退出路径慢到被外层 2 秒的 `SIGKILL` 宽限追上。
 *
 * 做不到的也写清：一个在两轮扫描之间**自己开新组**、而父进程已经死掉的子孙扫不到（它的 `ppid`
 * 已是 1、`pgid` 没见过）——那一层只能靠内层看护自己的 `timeout` 兜。
 */
export const KILL_ROUNDS = 3;

/** 杀树两轮之间的间隔（毫秒）：**100 ms**。够内核把死进程从 `ps` 里摘掉，又短到三轮总共 200 ms。 */
export const KILL_ROUND_PAUSE_MS = 100;

/**
 * 看护的外置 `timeout` 要比它外面的那一层**晚多久**（毫秒）：**1 分钟**。
 *
 * 顺序是死序，不是乐观余量：外层（`spawnCaptured`）必须**先**到点，于是结局走 `timedOut` 那一支
 * （`outcome: "timeout"`），回执里才有「已终止（SIGTERM）」那句真发过信号的尾注；看护先退成 124
 * 时也归 `timeout`（都是环境事故），但外层那条才把手杀得干净。看护自己那个外置 `timeout` 因此是
 * **第二层**：外层不在了（`bun run gates` 直调、`scripts/mutate.ts` 的 `spawnSync`）它才到点。
 *
 * 1 分钟够外层 `SIGTERM` → 看护杀整棵树 → 退出的全程，又短到不会把卡死的门禁拖到下一档。
 */
export const GUARD_OUTER_GRACE_MS = 60 * 1000;

/** `ps` 的一行：进程号、父进程号、进程组、常驻内存（KB，macOS 与 Linux 都是 KB）。 */
export interface PsRow {
  readonly pid: number;
  readonly ppid: number;
  /** 进程组：`bun` 自己开的看护把子进程 `detached` 起，那些子进程在**另一个组**里。 */
  readonly pgid: number;
  readonly rssKb: number;
}

/** 一次采样的结果：树里的进程号、它们占的进程组、RSS 合计。 */
interface TreeSample {
  readonly pids: readonly number[];
  /**
   * 树里出现过的进程组。
   *
   * 必须记它：嵌套看护（`orch/host/gates.ts` 包住 `bun run gates`，`orch/gates.ts` 又给每一步包一层）
   * 会把真命令放进**另一个进程组**，只按 `ppid` 走会漏掉它们，只 `kill(-pid)` 也打不到。
   */
  readonly groups: readonly number[];
  readonly rssMb: number;
}

/**
 * `ps -Ao pid=,ppid=,pgid=,rss=` 的输出 → 行表。
 *
 * 解析不出数字的行直接丢：`ps` 的表头（`-o pid=` 已抑制）与平台差异不该把看护变成「阈值永远 0」。
 * 丢了错误的行不会漏杀——树的根 `pid` 自己那一行一定在，最坏是少算孙子。
 */
export function parsePsTable(text: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of text.split("\n")) {
    const [pid, ppid, pgid, rss] = line.trim().split(/\s+/u);
    const numbers = [Number(pid), Number(ppid), Number(pgid), Number(rss)] as const;
    if (numbers.some((value) => !Number.isFinite(value))) {
      continue;
    }

    rows.push({ pid: numbers[0], ppid: numbers[1], pgid: numbers[2], rssKb: numbers[3] });
  }

  return rows;
}

/**
 * 从 `root` 起沿 `ppid` 收集整棵树并合计 RSS。
 *
 * 只算后代：`bun test` 的并行 runner 与 Stryker 的沙箱都在子树里，而机器上别的进程（别人的 dev
 * server、别的 worktree 的门禁）不是这一轮的责任——按全机 RSS 判会把别人的负载算到这次头上。
 * 树里出现环（`ps` 的 pid 复用几秒内不会发生，防御性兜底）就停，不会挂死。
 */
export function sampleTree(rows: readonly PsRow[], root: number): TreeSample {
  const byPid = new Map<number, PsRow>();
  const byParent = new Map<number, PsRow[]>();
  for (const row of rows) {
    byPid.set(row.pid, row);
    const siblings = byParent.get(row.ppid) ?? [];
    siblings.push(row);
    byParent.set(row.ppid, siblings);
  }

  const seen = new Set<number>();
  const groups = new Set<number>();
  const queue = [root];
  let rssKb = 0;
  while (queue.length > 0) {
    const pid = queue.shift() ?? 0;
    if (seen.has(pid)) {
      continue;
    }

    seen.add(pid);
    const row = byPid.get(pid);
    if (row !== undefined) {
      rssKb += row.rssKb;
      groups.add(row.pgid);
    }

    for (const child of byParent.get(pid) ?? []) {
      queue.push(child.pid);
    }
  }

  return { pids: [...seen], groups: [...groups], rssMb: Math.round(rssKb / 1024) };
}

/**
 * 该发 `SIGKILL` 的进程：从 `root` 沿 `ppid` 走到的整棵树，加上`groups` 里的全部成员。
 *
 * 两个来源缺一不可：
 * - `ppid` 树：正常形态的子孙。
 * - **进程组**：嵌套看护把子进程 `detached` 起，子命令在另一个组里；父进程被 SIGKILL 后孩子的
 *   `ppid` 变成 1，下一次扫已经找不到它们了。按组抓才能把已经脱离父树的那批也收回来。
 *
 * 比 `root` 更早消失的行不会出现（`ps` 已经看不到），不存在的 pid 发信号会被内核拒（ESRCH），
 * 所以这里不预判死活。
 */
export function killTargets(
  rows: readonly PsRow[],
  root: number,
  groups: ReadonlySet<number>,
): number[] {
  const targets = new Set<number>(sampleTree(rows, root).pids);
  for (const row of rows) {
    if (groups.has(row.pgid)) {
      targets.add(row.pid);
    }
  }

  return [...targets];
}

/** 一行看护日志：时刻 + `[guard]` + 标签 + 正文。看护只在这一种格式上写盘与写 stderr。 */
export function guardEventLine(at: number, label: string, text: string): string {
  return `${new Date(at).toISOString()} [guard] ${label} ${text}`;
}

/**
 * RSS 超阈值那一行的正文：阈值、实测、真正发过信号的进程数（事后只看日志也能复盘）。
 *
 * 数字包含先后的两种信号（先 `SIGTERM`、宽限后 `SIGKILL`），同一个 pid 只算一次：只说 `SIGKILL`
 * 会把「TERM 就走了的」漏掉，而它们确实被杀掉了。
 */
export function rssKillText(sample: TreeSample, limitMb: number, killed: number): string {
  return (
    `RSS 合计 ${String(sample.rssMb)} MB 超阈值 ${String(limitMb)} MB：` +
    `已杀整棵树（${String(killed)} 个进程）`
  );
}

/** 外部超时到点那一行的正文。 */
export function timeoutText(timeoutMs: number): string {
  return `外部超时 ${String(timeoutMs / 1000)}s 到点：已杀掉整棵进程树`;
}

/** 无进展超时杀树那一行的正文：阈值与真正发过信号的进程数（事后只看 `watchdog.log` 也能复盘）。 */
export function stallText(stallMs: number, killed: number): string {
  return `无进展超时 ${String(stallMs / 1000)}s 没有任何新输出：已杀掉整棵树（${String(killed)} 个进程）`;
}

/**
 * 放弃原因的一句话（不含杀树计数）：`run.ts` 把它写进 `spawnError`，于是 `kick.log` 的
 * 「本轮没跑成：<原因>」带的是根因，而不是「stryker 没有产出报告（退出码 76）」。
 */
export function stallReasonText(stallMs: number): string {
  return `看护放弃：无进展超时（${String(stallMs / 1000)}s 没有任何新输出）`;
}

/**
 * 「子进程已退出但 stdio 迟迟没关上」那一行的正文。
 *
 * 触发场景：孙进程继承了 stdout/stderr 的写端（stryker 的代理 worker 就是这类），`close` 永不触发。
 * 写这一行是为了让事后看 `watchdog.log` 的人知道：尾部可能有字节被拆掉的管道吞掉了。
 */
export function drainTimeoutText(graceMs: number): string {
  return `子进程已退出但 stdio ${String(graceMs / 1000)}s 未关上：拆掉管道，按退出结论收尾`;
}

/** 看护的入参：超时、阈值、日志标签（命令由 `--` 之后的部分给出）。 */
interface GuardPlan {
  readonly label: string;
  /** 外部超时的毫秒数；`0` = 不设超时（只做剩下的看护）。 */
  readonly timeoutMs: number;
  /**
   * 多久没有任何新输出就杀树；`0` = 关闭这条判据。
   *
   * 可缺省（缺省取 {@link WATCHDOG_STALL_MS}）：跨仓的调用点不必因为这个新判据改编译，
   * 不给就该拿到 20 分钟的保护——这次的卡死正是因为「没有这条判据」，而不是有人把它设小了。
   */
  readonly stallMs?: number;
  readonly rssMb: number;
  /** 外部 `timeout` 的可执行名：用例把它指向不存在的路径来验证自带计时器那条路。 */
  readonly timeoutBin: string;
}

/** 全部缺省时的那份计划：标签 `cmd`、不设超时、20 分钟无进展、8 GB 阈值、`timeout` 在 PATH 上。 */
export const GUARD_DEFAULT_PLAN: GuardPlan = {
  label: "cmd",
  timeoutMs: 0,
  stallMs: WATCHDOG_STALL_MS,
  rssMb: WATCHDOG_RSS_LIMIT_MB,
  timeoutBin: "timeout",
};

/** 生效的无进展阈值：计划里没写就取 {@link WATCHDOG_STALL_MS}（老调用点不改也能拿到缺省保护）。 */
export function stallMsOf(plan: GuardPlan): number {
  return plan.stallMs ?? WATCHDOG_STALL_MS;
}

/** 参数解析的结果。 */
export interface GuardArgs {
  readonly plan: GuardPlan;
  readonly command: readonly string[];
}

const FLAGS_WITH_VALUE = new Set([
  "--label",
  "--timeout-ms",
  "--stall-ms",
  "--rss-mb",
  "--timeout-bin",
]);

/** 非负整数的开关值：负数 / 小数 / 非数字一律拒（拼错的超时会把看护变成「立刻杀」）。 */
function nonNegativeInt(flag: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${flag} 需要非负整数，收到 ${JSON.stringify(raw)}`);
  }

  return value;
}

/**
 * `argv` → 计划 + 要跑的命令。`--` 之后原样是命令（不再解析开关）。
 *
 * 任何不认识的开关都抛：静默忽略拼错的 `--rss-mb` 等于把看护关掉却不告诉任何人。
 */
export function parseGuardArgs(argv: readonly string[]): GuardArgs {
  const plan: {
    label: string;
    timeoutMs: number;
    stallMs: number;
    rssMb: number;
    timeoutBin: string;
  } = { ...GUARD_DEFAULT_PLAN, stallMs: stallMsOf(GUARD_DEFAULT_PLAN) };

  const separator = argv.indexOf("--");
  const head = separator >= 0 ? argv.slice(0, separator) : argv;
  const command = separator >= 0 ? argv.slice(separator + 1) : [];

  for (let index = 0; index < head.length; index += 2) {
    const flag = head[index] ?? "";
    const raw = head[index + 1];
    if (!FLAGS_WITH_VALUE.has(flag)) {
      throw new Error(`看护不认识的参数：${JSON.stringify(flag)}`);
    }

    if (raw === undefined) {
      throw new Error(`${flag} 缺值`);
    }

    switch (flag) {
      case "--label":
        plan.label = raw;
        break;
      case "--timeout-ms":
        plan.timeoutMs = nonNegativeInt(flag, raw);
        break;
      case "--stall-ms":
        plan.stallMs = nonNegativeInt(flag, raw);
        break;
      case "--rss-mb":
        plan.rssMb = nonNegativeInt(flag, raw);
        break;
      default:
        plan.timeoutBin = raw;
        break;
    }
  }

  if (command.length === 0) {
    throw new Error("`--` 之后要给要跑的命令");
  }

  return { plan, command };
}

/**
 * 交给 `spawn` 的 argv：`bun <guard.ts> <开关> -- <命令>`。
 *
 * 拼装只写这一处：三个调用点（`orch/gates.ts`、`orch/host/gates.ts`、`scripts/mutate.ts`）各拼一遍时，
 * 漏一个开关不会报错，只会安静地把看护关掉。
 */
export function guardArgv(
  guardScript: string,
  plan: GuardPlan,
  command: readonly string[],
): string[] {
  return [
    guardScript,
    "--label",
    plan.label,
    "--timeout-ms",
    String(plan.timeoutMs),
    "--stall-ms",
    String(stallMsOf(plan)),
    "--rss-mb",
    String(plan.rssMb),
    "--timeout-bin",
    plan.timeoutBin,
    "--",
    ...command,
  ];
}
