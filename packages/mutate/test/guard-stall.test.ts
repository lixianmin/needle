/**
 * 看护的「无进展超时」端到端：真起看护进程，喂一个假子进程（不真起 stryker）。
 *
 * 三条判据来自 spec `12-08T12-22-mutate-stall-timeout`：持续有输出不触发、超 `stallMs` 无输出时杀树
 * 并返回非零、`stallMs = 0` 时不触发。删掉「无进展」那条判据时，第二条必须变红（前两条是防误杀）。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { describe, expect, test } from "bun:test";

import { GUARD_STALL_EXIT } from "../src/watchdog.js";

/** 看护脚本的源码路径：测试就在包里，源码态直接跑（与 `packagedGuard()` 同一条路）。 */
const GUARD = join(import.meta.dir, "..", "src", "guard.ts");

/** 一次看护运行的结果：退出码、stderr、耗时，以及它落盘的 `logs/watchdog.log`。 */
interface GuardRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly log: string;
  readonly elapsedMs: number;
}

/**
 * 在一个独立的临时目录里跑一次看护（`logs/` 跟着 cwd 走，不碰仓库根）。
 *
 * `command` 是 `--` 之后要跑的命令：大多数用例给 `process.execPath -e <script>`（bun 自己，不依赖 PATH）。
 */
function runGuardArgv(stallMs: number, command: readonly string[]): GuardRun {
  const cwd = mkdtempSync(join(tmpdir(), "needle-stall-"));
  const startedAt = Date.now();
  const spawned = spawnSync(
    process.execPath,
    [
      GUARD,
      "--label",
      "test",
      "--timeout-ms",
      "0",
      "--stall-ms",
      String(stallMs),
      "--",
      ...command,
    ],
    { cwd, encoding: "utf8", timeout: 30_000 },
  );
  const logPath = join(cwd, "logs", "watchdog.log");
  const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
  rmSync(cwd, { recursive: true, force: true });

  return {
    status: spawned.status,
    stdout: spawned.stdout ?? "",
    stderr: spawned.stderr ?? "",
    log,
    elapsedMs: Date.now() - startedAt,
  };
}

/** 跑一次看护，子进程是 `bun -e <script>`（大多数用例用这个）。 */
function runGuard(stallMs: number, script: string): GuardRun {
  return runGuardArgv(stallMs, [process.execPath, "-e", script]);
}

/**
 * 杀树必须在多久内收手（毫秒）：**4 秒**。
 *
 * 阈值 600 ms + `TERM` 宽限 300 ms + 3 轮 `SIGKILL`（约 200 ms）+ 两次进程启动，实测不到 1.4 秒；
 * 取 4 秒留约 3 倍余量，又远小于假子进程自己退出的 8 秒——**只有看护真的杀了树才可能在上界内结束**。
 */
const KILL_DEADLINE_MS = 4000;

/**
 * 孙进程持着管道的静默基线（秒）：**6**。
 *
 * 看护的排空宽限窗是 2 秒，所以「拆掉管道收尾」约 2 秒完成；不拆的话要等这个后台进程退出，即 6 秒。
 */
const PIPE_HOLDER_SECONDS = 6;

/**
 * 每 `TICK_MS` 打一行，连打 `TICKS` 次（3 秒）后自己退 0：总时长超过 `stallMs`，但一直有输出。
 *
 * 余量 = `stallMs / TICK_MS` = 20 倍：负载抖动下两个 tick 之间不会隔着 2 秒。
 */
const TICK_MS = 100;
const TICKS = 30;
const CHATTY =
  "let n = 0; const t = setInterval(() => { console.log('tick', ++n); " +
  `if (n >= ${String(TICKS)}) { clearInterval(t); } }, ${String(TICK_MS)});`;

/** 「一直有输出」那条用例的阈值：总时长 3 秒 > 阈值，才验得到「有新输出就不判死」。 */
const CHATTY_STALL_MS = 2000;

/**
 * 一字节都不输出，静默 8 秒（阈值 600 ms 的 13 倍）。
 *
 * 为什么是 8 秒：它得远长于阈值，免得「阈值没到就自己退了」冒充「没触发」；也要远长于用例 4 秒的
 * 耗时上界，好让「看护没杀树」这条路径把上界撞红，而不是被假子进程自己退掩过去。
 */
const SILENT = "setTimeout(() => {}, 8000);";

/** 静默 0.8 秒就自己退 0：用来验「stallMs = 0 时看护不会自己下手」。 */
const SHORT_SILENT = "setTimeout(() => {}, 800);";

describe("无进展超时", () => {
  test("持续有输出：不触发，退出码是子进程自己的 0", () => {
    const run = runGuard(CHATTY_STALL_MS, CHATTY);

    expect(run.status).toBe(0);
    // 输出仍然要原样转出去：无进展判据靠管道观察，不能把子进程的话吞掉。
    expect(run.stdout).toContain("tick 1");
    // 尾部也得在：stdio 是 pipe 时按 `exit` 收尾再 `process.exit()` 会把最后几行丢掉（stryker 的失败摘要在尾部）。
    expect(run.stdout).toContain(`tick ${String(TICKS)}`);
    expect(run.log).not.toContain("无进展超时");
  });

  test("超过 stallMs 没有任何新输出：杀整棵树、noisy 地留痕，退出非零", () => {
    const run = runGuard(600, SILENT);

    expect(run.status).toBe(GUARD_STALL_EXIT);
    // 计数必须非零：只匹到「已杀掉整棵树」时，`（0 个进程）`（没杀）也照样绿。
    const killLine = /无进展超时 0\.6s 没有任何新输出：已杀掉整棵树（[1-9]\d* 个进程）/u;
    // 两处都要有：`watchdog.log` 是现场，stderr 是当轮前台能看到的那一行。
    expect(run.log).toMatch(killLine);
    expect(run.stderr).toMatch(killLine);
    // 只靠退出码分不出「杀过树」与「树自己退了」：静默基线 8 秒，4 秒内结束只能是看护下的手。
    expect(run.elapsedMs).toBeLessThan(KILL_DEADLINE_MS);
  });

  test("stallMs = 0：关闭这条判据，静默也不杀", () => {
    const run = runGuard(0, SHORT_SILENT);

    expect(run.status).toBe(0);
    expect(run.log).not.toContain("无进展超时");
  });
});

describe("排空宽限窗", () => {
  test("孙进程持着管道：宽限窗到点就拆管道收尾，不等它退出", () => {
    // `sh` 自己立刻退，后台的 `sleep` 继承 stdout/stderr 写端——`exit` 不等它，`close` 要等。
    const run = runGuardArgv(0, [
      "/bin/sh",
      "-c",
      `sleep ${String(PIPE_HOLDER_SECONDS)} &`,
    ]);

    expect(run.status).toBe(0);
    // 这一行是「尾部可能有字节被拆掉的管道吞掉」的唯一现场记录。
    expect(run.log).toContain("子进程已退出但 stdio 2s 未关上：拆掉管道，按退出结论收尾");
    // 没宽限窗时要等后台 `sleep` 退出（6 秒）才 `close`：这就是「看护挂死、锁一直续」的形状。
    expect(run.elapsedMs).toBeLessThan(KILL_DEADLINE_MS);
  });

  test("子进程退出后不再报无进展：停表在前，不把正常结束伪造失败", () => {
    // 阈值 600 ms 落在 2 秒宽限窗里：`exit` 时不停 stall 定时器的话，已死的树会被判「无进展」→ 76。
    const run = runGuardArgv(600, [
      "/bin/sh",
      "-c",
      `sleep ${String(PIPE_HOLDER_SECONDS)} &`,
    ]);

    expect(run.status).toBe(0);
    expect(run.log).not.toContain("无进展超时");
    // 宽限窗照旧生效（不是悄悄变成「不拆管道」）。
    expect(run.log).toContain("拆掉管道");
  });
});

describe("杀树不得打到看护自身进程组", () => {
  test("子进程与看护同组：看护存活、子树被杀、同组旁进程不受影响", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "needle-self-group-"));
    const preload = join(cwd, "preload.cjs");
    const sentinelFile = join(cwd, "sentinel.pid");
    const childFile = join(cwd, "child.pid");
    writeFileSync(
      preload,
      [
        'const cp = require("node:child_process");',
        'const fs = require("node:fs");',
        "const orig = cp.spawn;",
        'const sentinelFile = process.env["TEST_SENTINEL_PID_FILE"];',
        "if (sentinelFile) {",
        '  const sentinel = orig.call(cp, process.execPath, ["-e", "setTimeout(() => {}, 8000)"], { stdio: "ignore", detached: false });',
        "  fs.writeFileSync(sentinelFile, String(sentinel.pid));",
        "  sentinel.unref();",
        "}",
        'const childFile = process.env["TEST_CHILD_PID_FILE"];',
        "cp.spawn = function (cmd, args, opts) {",
        '  const next = opts && typeof opts === "object" ? { ...opts, detached: false } : opts;',
        "  const proc = orig.call(this, cmd, args, next);",
        "  if (childFile && proc.pid) { fs.writeFileSync(childFile, String(proc.pid)); }",
        "  return proc;",
        "};",
      ].join("\n"),
    );

    const guard = spawn(
      process.execPath,
      [
        "--preload",
        preload,
        GUARD,
        "--label",
        "test",
        "--timeout-ms",
        "0",
        "--stall-ms",
        "600",
        "--",
        process.execPath,
        "-e",
        SILENT,
      ],
      {
        cwd,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          TEST_SENTINEL_PID_FILE: sentinelFile,
          TEST_CHILD_PID_FILE: childFile,
        },
      },
    );

    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        guard.once("close", (code, signal) => resolve({ code, signal }));
      },
    );
    const sentinelPid = Number(readFileSync(sentinelFile, "utf8"));
    const childPid = Number(readFileSync(childFile, "utf8"));
    const logPath = join(cwd, "logs", "watchdog.log");
    const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };

    try {
      // 旧实现会对看护自身 pgid 发 kill(-pgid)：看护死于 SIGKILL/SIGTERM，拿不到 76。
      expect(result.code).toBe(GUARD_STALL_EXIT);
      expect(result.signal).toBeNull();
      expect(log).toMatch(/无进展超时 0\.6s 没有任何新输出：已杀掉整棵树（1 个进程）/u);
      expect(alive(childPid)).toBe(false);
      expect(alive(sentinelPid)).toBe(true);
    } finally {
      try {
        process.kill(sentinelPid, "SIGKILL");
      } catch {
        // 已退出。
      }
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
