/**
 * 看护的「无进展超时」端到端：真起看护进程，喂一个假子进程（不真起 stryker）。
 *
 * 三条判据来自 spec `12-08T12-22-mutate-stall-timeout`：持续有输出不触发、超 `stallMs` 无输出时杀树
 * 并返回非零、`stallMs = 0` 时不触发。删掉「无进展」那条判据时，第二条必须变红（前两条是防误杀）。
 */
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import { isSignalablePgid, isSignalablePid, main } from "../src/guard-main.js";
import { GUARD_STALL_EXIT } from "../src/watchdog.js";

/** 看护脚本的源码路径：测试就在包里，源码态直接跑（与 `packagedGuard()` 同一条路）。 */
const GUARD = join(import.meta.dir, "..", "src", "guard.ts");

/** 过滤前的真实 `ps`：用绝对路径，避免包装脚本递归调用自己。 */
const REAL_PS = ["/bin/ps", "/usr/bin/ps"].find((path) => existsSync(path)) ?? "/bin/ps";

/**
 * 造一个只暴露测试自身进程树的 `PATH`：`bin/ps` 调真实 `ps`，过滤到只剩 `process.pid` 的后代。
 *
 * 看护被变异成「对全表发信号」时，它能看到的 pid / pgid 也只能是测试自己的进程，
 * 绝不包含 pid 1、launchd 服务、Paseo 或其它工作区的进程。
 */
function isolatedEnv(cwd: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const binDir = join(cwd, "bin");
  mkdirSync(binDir, { recursive: true });
  const wrapper = join(binDir, "ps");
  writeFileSync(
    wrapper,
    [
      "#!/bin/sh",
      `${REAL_PS} "$@" | awk -v root="$NEEDLE_TEST_ROOT_PID" '`,
      "{ n += 1; rows[n] = $0; pid[n] = $1; parent[n] = $2 }",
      "END {",
      "  inTree[root] = 1",
      "  changed = 1",
      "  while (changed) {",
      "    changed = 0",
      "    for (i = 1; i <= n; i += 1) {",
      "      if (!(pid[i] in inTree) && (parent[i] in inTree)) {",
      "        inTree[pid[i]] = 1",
      "        changed = 1",
      "      }",
      "    }",
      "  }",
      "  for (i = 1; i <= n; i += 1) {",
      "    if (pid[i] != root && (pid[i] in inTree)) {",
      "      print rows[i]",
      "    }",
      "  }",
      "}'",
      'if [ -n "${NEEDLE_TEST_PS_EXTRA:-}" ] && [ -f "${NEEDLE_TEST_PS_EXTRA}" ]; then',
      '  cat "${NEEDLE_TEST_PS_EXTRA}"',
      "fi",
      "",
    ].join("\n"),
  );
  chmodSync(wrapper, 0o755);

  return {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
    NEEDLE_TEST_ROOT_PID: String(process.pid),
    ...extra,
  };
}

/** 一次看护运行的结果：退出码、stderr、耗时，以及它落盘的 `logs/watchdog.log`。 */
interface GuardRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly log: string;
  readonly elapsedMs: number;
}

/** 一次子进程运行的结果。 */
interface SpawnResult {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** 在独立进程组里起看护并等它收尾（stdio 全部收齐）。 */
function spawnGuard(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, 60_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ status: code, signal, stdout, stderr });
    });
  });
}

/**
 * 在一个独立的临时目录里跑一次看护（`logs/` 跟着 cwd 走，不碰仓库根）。
 *
 * `command` 是 `--` 之后要跑的命令：大多数用例给 `process.execPath -e <script>`（bun 自己，不依赖 PATH）。
 */
async function runGuardArgv(stallMs: number, command: readonly string[]): Promise<GuardRun> {
  const cwd = mkdtempSync(join(tmpdir(), "needle-stall-"));
  const env = isolatedEnv(cwd);
  const startedAt = Date.now();
  const spawned = await spawnGuard(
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
    cwd,
    env,
  );
  const logPath = join(cwd, "logs", "watchdog.log");
  const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
  rmSync(cwd, { recursive: true, force: true });

  return {
    status: spawned.status,
    stdout: spawned.stdout,
    stderr: spawned.stderr,
    log,
    elapsedMs: Date.now() - startedAt,
  };
}

/** 跑一次看护，子进程是 `bun -e <script>`（大多数用例用这个）。 */
async function runGuard(stallMs: number, script: string): Promise<GuardRun> {
  return await runGuardArgv(stallMs, [process.execPath, "-e", script]);
}

/**
 * 杀树必须在多久内收手（毫秒）：**6 秒**。
 *
 * 阈值 600 ms + `TERM` 宽限 300 ms + 3 轮 `SIGKILL`（约 200 ms）+ 两次进程启动，实测不到 1.4 秒；
 * 负载下 4 秒断言实测到 4.3 秒，放宽到 6 秒（原值的 1.5 倍），仍远小于 12 秒静默基线——
 * **只有看护真的杀了树才可能在上界内结束**。
 */
const KILL_DEADLINE_MS = 6000;

/**
 * 孙进程持着管道的静默基线（秒）：**10**。
 *
 * 看护的排空宽限窗是 2 秒，所以「拆掉管道收尾」约 2 秒完成；不拆的话要等这个后台进程退出，即 10 秒
 * （明显超过 6 秒的耗时上界）。
 */
const PIPE_HOLDER_SECONDS = 10;

/**
 * 每 `TICK_MS` 打一行，连打 `TICKS` 次（9 秒）后自己退 0：总时长超过 `stallMs`，但一直有输出。
 *
 * 余量 = `stallMs / TICK_MS` = 10 倍：负载抖动下两个 tick 之间不会隔着 2 秒（门禁曾因负载把
 * 相邻 tick 间隔拖过 2 秒误判「无进展」，2026-12-29 实测；加长 tick 间隔而不是加长总时长）。
 */
const TICK_MS = 300;
const TICKS = 30;
const CHATTY =
  "let n = 0; const t = setInterval(() => { console.log('tick', ++n); " +
  `if (n >= ${String(TICKS)}) { clearInterval(t); } }, ${String(TICK_MS)});`;

/** 「一直有输出」那条用例的阈值：总时长 9 秒 > 阈值，才验得到「有新输出就不判死」。 */
const CHATTY_STALL_MS = 3000;

/**
 * 一字节都不输出，静默 12 秒（阈值 600 ms 的 20 倍）。
 *
 * 为什么是 12 秒：它得远长于阈值，免得「阈值没到就自己退了」冒充「没触发」；也要远长于用例 6 秒的
 * 耗时上界，好让「看护没杀树」这条路径把上界撞红，而不是被假子进程自己退掩过去。
 */
const SILENT = "setTimeout(() => {}, 12000);";

/** 静默 0.8 秒就自己退 0：用来验「stallMs = 0 时看护不会自己下手」。 */
const SHORT_SILENT = "setTimeout(() => {}, 800);";

describe("无进展超时", () => {
  test(
    "持续有输出：不触发，退出码是子进程自己的 0",
    async () => {
      const run = await runGuard(CHATTY_STALL_MS, CHATTY);

      expect(run.status).toBe(0);
      // 输出仍然要原样转出去：无进展判据靠管道观察，不能把子进程的话吞掉。
      expect(run.stdout).toContain("tick 1");
      // 尾部也得在：stdio 是 pipe 时按 `exit` 收尾再 `process.exit()` 会把最后几行丢掉（stryker 的失败摘要在尾部）。
      expect(run.stdout).toContain(`tick ${String(TICKS)}`);
      expect(run.log).not.toContain("无进展超时");
    },
    // 看护子进程要跑满 9 秒（CHATTY 总时长），默认 5 秒用例超时接不住（2026-12-29 门禁实测）。
    30_000,
  );

  test("超过 stallMs 没有任何新输出：杀整棵树、noisy 地留痕，退出非零", async () => {
    const run = await runGuard(600, SILENT);

    expect(run.status).toBe(GUARD_STALL_EXIT);
    // 计数必须非零：只匹到「已杀掉整棵树」时，`（0 个进程）`（没杀）也照样绿。
    const killLine = /无进展超时 0\.6s 没有任何新输出：已杀掉整棵树（[1-9]\d* 个进程）/u;
    // 两处都要有：`watchdog.log` 是现场，stderr 是当轮前台能看到的那一行。
    expect(run.log).toMatch(killLine);
    expect(run.stderr).toMatch(killLine);
    // 只靠退出码分不出「杀过树」与「树自己退了」：静默基线 12 秒，6 秒内结束只能是看护下的手。
    expect(run.elapsedMs).toBeLessThan(KILL_DEADLINE_MS);
  });

  test("stallMs = 0：关闭这条判据，静默也不杀", async () => {
    const run = await runGuard(0, SHORT_SILENT);

    expect(run.status).toBe(0);
    expect(run.log).not.toContain("无进展超时");
  });
});

describe("排空宽限窗", () => {
  test("孙进程持着管道：宽限窗到点就拆管道收尾，不等它退出", async () => {
    // `sh` 自己立刻退，后台的 `sleep` 继承 stdout/stderr 写端——`exit` 不等它，`close` 要等。
    const run = await runGuardArgv(0, [
      "/bin/sh",
      "-c",
      `sleep ${String(PIPE_HOLDER_SECONDS)} &`,
    ]);

    expect(run.status).toBe(0);
    // 这一行是「尾部可能有字节被拆掉的管道吞掉」的唯一现场记录。
    expect(run.log).toContain("子进程已退出但 stdio 2s 未关上：拆掉管道，按退出结论收尾");
    // 没宽限窗时要等后台 `sleep` 退出（10 秒）才 `close`：这就是「看护挂死、锁一直续」的形状。
    expect(run.elapsedMs).toBeLessThan(KILL_DEADLINE_MS);
  });

  test("子进程退出后不再报无进展：停表在前，不把正常结束伪造失败", async () => {
    // 阈值 600 ms 落在 2 秒宽限窗里：`exit` 时不停 stall 定时器的话，已死的树会被判「无进展」→ 76。
    const run = await runGuardArgv(600, [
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
    const env = isolatedEnv(cwd, {
      TEST_SENTINEL_PID_FILE: sentinelFile,
      TEST_CHILD_PID_FILE: childFile,
    });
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
        env,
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

  test("pid / pgid <= 1 不向系统进程或组广播发信号", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "needle-guard-rail-"));
    const preload = join(cwd, "preload.cjs");
    const extraFile = join(cwd, "extra.ps");
    const killLog = join(cwd, "kill.log");
    writeFileSync(
      preload,
      [
        'const cp = require("node:child_process");',
        'const fs = require("node:fs");',
        "const origSpawn = cp.spawn;",
        "cp.spawn = function (cmd, args, opts) {",
        "  const proc = origSpawn.call(this, cmd, args, opts);",
        '  const extra = process.env["NEEDLE_TEST_PS_EXTRA"];',
        "  if (extra && proc.pid) {",
        "    fs.writeFileSync(extra, [",
        "      `1 ${proc.pid} 1 0`,",
        "      `0 ${proc.pid} 0 0`,",
        "      `999999 ${proc.pid} 999999 0`,",
        '    ].join("\\n") + "\\n");',
        "  }",
        "  return proc;",
        "};",
        "const origKill = process.kill.bind(process);",
        "process.kill = function (pid, signal) {",
        '  const log = process.env["TEST_KILL_LOG"];',
        '  if (log) { fs.appendFileSync(log, `${pid} ${String(signal)}\\n`); }',
        "  if (pid === 1 || pid === 0 || pid === -1) {",
        "    const err = new Error(\"blocked unsafe pid in test preload\");",
        '    err.code = "ESRCH";',
        "    throw err;",
        "  }",
        "  return origKill(pid, signal);",
        "};",
      ].join("\n"),
    );
    const env = isolatedEnv(cwd, {
      NEEDLE_TEST_PS_EXTRA: extraFile,
      TEST_KILL_LOG: killLog,
    });
    const spawned = await spawnGuard(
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
      cwd,
      env,
    );
    const logPath = join(cwd, "logs", "watchdog.log");
    const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    const calls = existsSync(killLog) ? readFileSync(killLog, "utf8") : "";
    const unsafe = calls
      .split("\n")
      .filter((line) => /^-?[01]\s/u.test(line));

    try {
      expect(spawned.status).toBe(GUARD_STALL_EXIT);
      expect(log).toMatch(/无进展超时 0\.6s 没有任何新输出：已杀掉整棵树（1 个进程）/u);
      // 伪造的普通 pid 走了 kill 路径：证明包装 ps 的注入真的送到了看护手里。
      expect(calls).toMatch(/^999999 /mu);
      // 伪造的 pid 0 / 1 与 pgid 0 / 1 一个都不许发给 process.kill。
      expect(unsafe).toStrictEqual([]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("杀目标护栏", () => {
  test("pid / pgid <= 1 拒绝，> 1 放行", () => {
    for (const unsafe of [-1, 0, 1]) {
      expect(isSignalablePid(unsafe)).toBe(false);
      expect(isSignalablePgid(unsafe)).toBe(false);
    }

    expect(isSignalablePid(2)).toBe(true);
    expect(isSignalablePgid(2)).toBe(true);
  });

  test("参数不合规：main 返回 1，不起任何看护子进程", async () => {
    expect(await main([])).toBe(1);
  });
});
