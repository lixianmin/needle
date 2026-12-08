import { describe, expect, test } from "bun:test";

import {
  drainTimeoutText,
  type ExitFacts,
  GUARD_DEFAULT_PLAN,
  GUARD_KILL_EXIT,
  GUARD_OUTER_GRACE_MS,
  GUARD_RSS_KILL_EXIT,
  GUARD_STALL_EXIT,
  GUARD_TIMEOUT_EXIT,
  guardArgv,
  guardEventLine,
  guardExit,
  KILL_ROUND_PAUSE_MS,
  KILL_ROUNDS,
  killTargets,
  MUTATE_TIMEOUT_MS,
  parseGuardArgs,
  parsePsTable,
  rssKillText,
  sampleTree,
  shouldKill,
  signalExit,
  stallExpired,
  stallMsOf,
  stallReasonText,
  stallText,
  timeoutText,
  WATCHDOG_RSS_LIMIT_MB,
  WATCHDOG_SAMPLE_INTERVAL_MS,
  WATCHDOG_STALL_MS,
} from "../src/watchdog.js";

/**
 * 外部看护的判定：阈值常量、`ps` 表解析、整棵树 RSS、日志行、参数表。
 *
 * 阈值写成断言而不是「大于某个数」：8 GB 与 1 秒是 spec 定下的两个数，改小会误杀正常门禁
 * （4 GB 上限下那批测试文件全过），改大就赶不上 32 GB 机器进 swap 之前收手。
 */

describe("阈值常量", () => {
  test("8 GB 上限与 1 秒采样间隔是 spec 定的两个数", () => {
    expect(WATCHDOG_RSS_LIMIT_MB).toBe(8192);
    expect(WATCHDOG_SAMPLE_INTERVAL_MS).toBe(1000);
  });

  test("超时到点 124、信号杀 137、看护 RSS 杀树 75、无进展杀树 76，外层只多等一分钟", () => {
    expect(GUARD_TIMEOUT_EXIT).toBe(124);
    expect(GUARD_KILL_EXIT).toBe(137);
    // 专用码：RSS 杀树以前也报 137，于是「我们自己杀的」与「子进程被信号杀」在回执里
    // 分不开（两种处置不同：重跑 / 查真因）。75 = sysexits 的 EX_TEMPFAIL（临时故障，可重跑）。
    expect(GUARD_RSS_KILL_EXIT).toBe(75);
    expect(GUARD_RSS_KILL_EXIT).not.toBe(GUARD_TIMEOUT_EXIT);
    expect(GUARD_RSS_KILL_EXIT).not.toBe(GUARD_KILL_EXIT);
    // 无进展超时也要一个自己的码：「内存超标重跑」与「卡死查真因」是两种处置。
    expect(GUARD_STALL_EXIT).toBe(76);
    expect(GUARD_STALL_EXIT).not.toBe(GUARD_RSS_KILL_EXIT);
    expect(GUARD_STALL_EXIT).not.toBe(GUARD_TIMEOUT_EXIT);
    expect(GUARD_OUTER_GRACE_MS).toBe(60_000);
  });

  test("杀树扫 3 轮、每轮隔 100 ms（够看到上一轮之后才起的孩子）", () => {
    expect(KILL_ROUNDS).toBe(3);
    expect(KILL_ROUND_PAUSE_MS).toBe(100);
  });

  test("变异一轮的外部超时是 60 分钟（实测一轮 20 分钟的 3 倍）", () => {
    expect(MUTATE_TIMEOUT_MS).toBe(60 * 60 * 1000);
  });

  test("无进展超时是 20 分钟：比总时长上限小得多，两者语义不同", () => {
    expect(WATCHDOG_STALL_MS).toBe(20 * 60 * 1000);
    expect(WATCHDOG_STALL_MS).toBeLessThan(MUTATE_TIMEOUT_MS);
  });
});

describe("parsePsTable", () => {
  test("四列（pid / ppid / pgid / rss）都解析，空行与解析不出数字的行丢掉", () => {
    const text = [
      "  101     1   101  2048",
      "",
      "  102   101   101  1024",
      "garbage line here",
      "  103   101   101 x",
    ].join("\n");

    expect(parsePsTable(text)).toStrictEqual([
      { pid: 101, ppid: 1, pgid: 101, rssKb: 2048 },
      { pid: 102, ppid: 101, pgid: 101, rssKb: 1024 },
    ]);
  });
});

describe("sampleTree", () => {
  const rows = [
    { pid: 100, ppid: 1, pgid: 100, rssKb: 1024 },
    { pid: 200, ppid: 1, pgid: 200, rssKb: 8 * 1024 },
    { pid: 101, ppid: 100, pgid: 100, rssKb: 2048 },
    { pid: 102, ppid: 101, pgid: 100, rssKb: 1024 },
  ];

  test("只合计自己这一棵树：别人的进程不算到这一轮头上", () => {
    const tree = sampleTree(rows, 100);

    // 1024 + 2048 + 1024 KB = 4 MB；200 那个进程是别人的。
    expect(tree.rssMb).toBe(4);
    expect([...tree.pids].sort((left, right) => left - right)).toStrictEqual([100, 101, 102]);
    // 自己的组只记一次；别人的组不进表。
    expect(tree.groups).toStrictEqual([100]);
  });

  test("根不在表里也不炸：算 0（`ps` 偶尔晚一拍看到子进程）", () => {
    expect(sampleTree(rows, 999)).toStrictEqual({ pids: [999], groups: [], rssMb: 0 });
  });

  test("树里有环不会挂死：每个 pid 只算一次", () => {
    const looped = [
      { pid: 1, ppid: 2, pgid: 1, rssKb: 1024 },
      { pid: 2, ppid: 1, pgid: 1, rssKb: 1024 },
    ];

    expect(sampleTree(looped, 1).rssMb).toBe(2);
  });
});

describe("killTargets", () => {
  test("按树 + 按组：跨组的那批（嵌套看护）也要进名单", () => {
    const rows = [
      // 外层：看护起的 `timeout`，自己是组长 300。
      { pid: 300, ppid: 1, pgid: 300, rssKb: 1024 },
      // 树里的子进程，同一组。
      { pid: 301, ppid: 300, pgid: 300, rssKb: 1024 },
      // 内层看护又起了一个组：`timeout` 是 400 组组长，真命令在它组里。
      { pid: 400, ppid: 301, pgid: 400, rssKb: 1024 },
      // 父进程已经被杀、reparent 到 1 的幸存者：`ppid` 看不出来，但 `pgid` 记得。
      { pid: 402, ppid: 1, pgid: 400, rssKb: 1024 },
      // 别人组的进程不该进名单。
      { pid: 500, ppid: 1, pgid: 500, rssKb: 1024 },
    ];

    expect(killTargets(rows, 300, new Set([300, 400])).sort((l, r) => l - r)).toStrictEqual([
      300, 301, 400, 402,
    ]);
  });

  test("没记过的组不当目标：只按树打", () => {
    const rows = [
      { pid: 300, ppid: 1, pgid: 300, rssKb: 1024 },
      { pid: 400, ppid: 1, pgid: 400, rssKb: 1024 },
    ];

    expect(killTargets(rows, 300, new Set([300]))).toStrictEqual([300]);
  });
});

describe("日志行", () => {
  test("时刻 + [guard] + 标签 + 正文", () => {
    expect(guardEventLine(0, "test", "正文")).toBe("1970-01-01T00:00:00.000Z [guard] test 正文");
  });

  test("RSS 那一行写清实测、阈值与**真发过信号的**进程数", () => {
    const text = rssKillText(
      { pids: [1, 2, 3], groups: [1], rssMb: 9100 },
      WATCHDOG_RSS_LIMIT_MB,
      4,
    );

    expect(text).toBe("RSS 合计 9100 MB 超阈值 8192 MB：已杀整棵树（4 个进程）");
  });

  test("超时那一行写清秒数", () => {
    expect(timeoutText(1500 * 1000)).toBe("外部超时 1500s 到点：已杀掉整棵进程树");
  });

  test("无进展那一行写清阈值与真发过信号的进程数", () => {
    expect(stallText(1200 * 1000, 3)).toBe(
      "无进展超时 1200s 没有任何新输出：已杀掉整棵树（3 个进程）",
    );
  });

  test("放弃原因那句话不带杀树计数（要进 spawnError / kick.log）", () => {
    expect(stallReasonText(1200 * 1000)).toBe("看护放弃：无进展超时（1200s 没有任何新输出）");
  });

  test("排空宽限窗那一行写清秒数（事后才知道尾部可能被拆掉的管道吞了）", () => {
    expect(drainTimeoutText(2000)).toBe(
      "子进程已退出但 stdio 2s 未关上：拆掉管道，按退出结论收尾",
    );
  });
});

describe("stallExpired", () => {
  test("刚好到阈值就判死（阈值就是「容忍多久没有输出」）", () => {
    expect(stallExpired(1200_000, 1200_000)).toBe(true);
    expect(stallExpired(1_199_999, 1200_000)).toBe(false);
    expect(stallExpired(0, 1200_000)).toBe(false);
  });

  test("stallMs = 0 关闭这条判据：等多久都不判", () => {
    expect(stallExpired(0, 0)).toBe(false);
    expect(stallExpired(10 ** 9, 0)).toBe(false);
  });
});

describe("stallMsOf", () => {
  test("计划里没写就取 20 分钟：老调用点不改也能拿到缺省保护", () => {
    const old = { label: "cmd", timeoutMs: 0, rssMb: 8192, timeoutBin: "timeout" };

    expect(stallMsOf(old)).toBe(WATCHDOG_STALL_MS);
    expect(stallMsOf(GUARD_DEFAULT_PLAN)).toBe(WATCHDOG_STALL_MS);
  });

  test("写了就用自己的（`0` 也算写了：关闭要能关干净）", () => {
    expect(stallMsOf({ ...GUARD_DEFAULT_PLAN, stallMs: 0 })).toBe(0);
    expect(stallMsOf({ ...GUARD_DEFAULT_PLAN, stallMs: 5 })).toBe(5);
  });
});

describe("shouldKill", () => {
  test("阈值上下一格：等于上限不杀，多 1 MB 就杀", () => {
    expect(shouldKill(8192, 8192)).toBe(false);
    expect(shouldKill(8193, 8192)).toBe(true);
  });

  test("远低于阈值不杀，远高于阈值杀（阈值 0 也只在有占用时才杀）", () => {
    expect(shouldKill(0, 8192)).toBe(false);
    expect(shouldKill(9100, 8192)).toBe(true);
    expect(shouldKill(0, 0)).toBe(false);
    expect(shouldKill(1, 0)).toBe(true);
  });
});

describe("signalExit", () => {
  test("三种信号各自映射到 128 + 信号编号", () => {
    expect(signalExit("SIGTERM")).toBe(143);
    expect(signalExit("SIGKILL")).toBe(137);
    expect(signalExit("SIGINT")).toBe(130);
  });

  test("没有信号（`null`）：给 1，不能报成功", () => {
    expect(signalExit(null)).toBe(1);
  });
});

describe("guardExit", () => {
  const facts = (overrides: Partial<ExitFacts> = {}): ExitFacts => ({
    code: 0,
    signal: null,
    rssKilled: false,
    ownTimeout: false,
    stalled: false,
    wrapped: true,
    pastDeadline: false,
    ...overrides,
  });

  test("子进程自己退出：原码透传，不写超时日志", () => {
    expect(guardExit(facts({ code: 3 }))).toStrictEqual({ code: 3, timedOut: false });
  });

  test("不给 `stalled`（foreman 的旧字面量）：一样能过，按未触发算", () => {
    // 字段必须可选：`link:` 消费方持着旧形状的对象字面量，改严就是合并那一刻的 typecheck 红。
    const legacy: ExitFacts = { code: 0, signal: null, rssKilled: false, ownTimeout: false, wrapped: true, pastDeadline: false };

    expect(guardExit(legacy)).toStrictEqual({ code: 0, timedOut: false });
  });

  test("被信号杀死：128 + 信号编号", () => {
    expect(guardExit(facts({ code: null, signal: "SIGTERM" }))).toStrictEqual({
      code: 143,
      timedOut: false,
    });
    expect(guardExit(facts({ code: null, signal: null }))).toStrictEqual({
      code: 1,
      timedOut: false,
    });
  });

  test("看护自己按 RSS 杀了树：专用码，且压过其它来源", () => {
    expect(
      guardExit(facts({ code: null, signal: "SIGKILL", rssKilled: true, ownTimeout: true })),
    ).toStrictEqual({ code: GUARD_RSS_KILL_EXIT, timedOut: false });
  });

  test("看护自己按无进展超时杀了树：专用码，且压过自带计时器", () => {
    expect(guardExit(facts({ code: null, signal: "SIGKILL", stalled: true, ownTimeout: true }))).toStrictEqual(
      { code: GUARD_STALL_EXIT, timedOut: false },
    );
  });

  test("RSS 与无进展都杀过：RSS 先触发，报 75", () => {
    expect(guardExit(facts({ code: null, signal: "SIGKILL", rssKilled: true, stalled: true }))).toStrictEqual(
      { code: GUARD_RSS_KILL_EXIT, timedOut: false },
    );
  });

  test("自带计时器到点：124，且压过外置 timeout 那条判定", () => {
    expect(guardExit(facts({ code: 143, ownTimeout: true }))).toStrictEqual({
      code: 124,
      timedOut: false,
    });
  });

  test("外置 timeout 到点（截止时刻已过）：124 + 要写超时日志", () => {
    expect(guardExit(facts({ code: 124, pastDeadline: true }))).toStrictEqual({
      code: 124,
      timedOut: true,
    });
    expect(guardExit(facts({ code: 137, pastDeadline: true }))).toStrictEqual({
      code: 124,
      timedOut: true,
    });
  });

  test("子进程自己以 124 / 137 退出（截止时刻没过）：原码透传，不赖外置 timeout", () => {
    expect(guardExit(facts({ code: 124 }))).toStrictEqual({ code: 124, timedOut: false });
    expect(guardExit(facts({ code: 137, pastDeadline: false }))).toStrictEqual({
      code: 137,
      timedOut: false,
    });
  });

  test("外置 timeout 包着、截止时刻也过了，但子进程自己以别的码退出：原码透传，不冒写超时日志", () => {
    expect(guardExit(facts({ code: 3, pastDeadline: true }))).toStrictEqual({
      code: 3,
      timedOut: false,
    });
  });

  test("没被外置 timeout 包着：124 / 137 一律原码透传", () => {
    expect(guardExit(facts({ code: 124, wrapped: false, pastDeadline: true }))).toStrictEqual({
      code: 124,
      timedOut: false,
    });
    expect(guardExit(facts({ code: 137, wrapped: false, pastDeadline: true }))).toStrictEqual({
      code: 137,
      timedOut: false,
    });
  });
});

describe("parseGuardArgs", () => {
  test("缺省：标签 cmd、不设超时、20 分钟无进展、8 GB、`timeout` 在 PATH 上", () => {
    expect(parseGuardArgs(["--", "bun", "test"])).toStrictEqual({
      plan: GUARD_DEFAULT_PLAN,
      command: ["bun", "test"],
    });
    expect(GUARD_DEFAULT_PLAN.stallMs).toBe(WATCHDOG_STALL_MS);
  });

  test("五个开关都收，`--` 之后的词原样当命令（即使以 `-` 开头）", () => {
    const parsed = parseGuardArgs([
      "--label",
      "lint",
      "--timeout-ms",
      "1800000",
      "--stall-ms",
      "600000",
      "--rss-mb",
      "512",
      "--timeout-bin",
      "/usr/bin/timeout",
      "--",
      "bun",
      "--version",
    ]);

    expect(parsed).toStrictEqual({
      plan: {
        label: "lint",
        timeoutMs: 1_800_000,
        stallMs: 600_000,
        rssMb: 512,
        timeoutBin: "/usr/bin/timeout",
      },
      command: ["bun", "--version"],
    });
  });

  test("不认识的开关、缺值、非整数、空命令都抛（拼错了等于把看护关掉）", () => {
    expect(() => parseGuardArgs(["--rssmb", "512", "--", "bun", "test"])).toThrow(
      '看护不认识的参数："--rssmb"',
    );
    expect(() => parseGuardArgs(["--label"])).toThrow("--label 缺值");
    expect(() => parseGuardArgs(["--rss-mb", "-1", "--", "bun"])).toThrow(
      '--rss-mb 需要非负整数，收到 "-1"',
    );
    expect(() => parseGuardArgs(["--timeout-ms", "1.5", "--", "bun"])).toThrow(
      '--timeout-ms 需要非负整数，收到 "1.5"',
    );
    expect(() => parseGuardArgs(["--stall-ms", "-1", "--", "bun"])).toThrow(
      '--stall-ms 需要非负整数，收到 "-1"',
    );
    expect(() => parseGuardArgs([])).toThrow("`--` 之后要给要跑的命令");
  });

  test("0 是合法的非负整数：不设超时、关闭无进展判据、阈值 0 都要收（只有负数才是拼错）", () => {
    const parsed = parseGuardArgs([
      "--timeout-ms",
      "0",
      "--stall-ms",
      "0",
      "--rss-mb",
      "0",
      "--",
      "bun",
      "test",
    ]);

    expect(parsed.plan.timeoutMs).toBe(0);
    expect(parsed.plan.stallMs).toBe(0);
    expect(parsed.plan.rssMb).toBe(0);
  });

  test("没有 `--` 就是没有命令：后面跟着的开关也不许被当成命令收下", () => {
    expect(() => parseGuardArgs(["--label", "lint"])).toThrow("`--` 之后要给要跑的命令");
  });
});

describe("guardArgv", () => {
  test("拼装只有这一处：开关全带上，命令跟在 `--` 之后", () => {
    expect(
      guardArgv("/pkg/orch/host/guard.ts", GUARD_DEFAULT_PLAN, ["bun", "test", "--timeout=20000"]),
    ).toStrictEqual([
      "/pkg/orch/host/guard.ts",
      "--label",
      "cmd",
      "--timeout-ms",
      "0",
      "--stall-ms",
      "1200000",
      "--rss-mb",
      "8192",
      "--timeout-bin",
      "timeout",
      "--",
      "bun",
      "test",
      "--timeout=20000",
    ]);
  });
});
