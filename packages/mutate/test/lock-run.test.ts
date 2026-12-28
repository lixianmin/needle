/**
 * 锁与一轮运行的用例：KV 口子用内存替身，stryker 用假实现，心跳用假线程。
 *
 * 这里验的是分支与文案，不是 stryker 的行为——真跑一轮要几十分钟，那是落地后的实测。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, test } from "bun:test";

import { type Host, KvPort, LedgerPort, WorktreePort } from "../src/host.js";
import {
  acquireMutationLease,
  heartbeatLeasePort,
  heartbeatUrlsOf,
  HeartbeatWorker,
  kvLeasePort,
  leaseLogPath,
  leaseOwnerNow,
  leaseRemedyLine,
  mutateCacheDir,
  mutationLeaseUrl,
  pidAlive,
  releaseMutationLease,
  startHeartbeatLoop,
  startLeaseHeartbeat,
  waitForMutationLease,
} from "../src/lock.js";
import { LEASE_KEY, LEASE_TTL_SECONDS, serializeLeaseOwner } from "../src/mutate-lease.js";
import type { MutationRun } from "../src/run.js";
import {
  mutateMain,
  packagedGuard,
  pruneStrykerLogs,
  readStrykerConfig,
  runMutation,
  runMutationOutcome,
  runStryker,
  spawnFailure,
  STRYKER_GUARD_PLAN,
  summarize,
} from "../src/run.js";
import { GUARD_STALL_EXIT, stallMsOf, stallReasonText } from "../src/watchdog.js";

const HEAD = "a".repeat(40);

/** 内存 KV：`mode` 决定读 / 写 / 删的回执。 */
function kvOf(mode: "ok" | "fail" = "ok", value: string | null = null): KvPort {
  const fail = { ok: false as const, reason: "KV 不可达" };

  return new KvPort({
    baseUrl: "http://kv.test",
    setUrl: "http://kv.test/set",
    deleteUrl: "http://kv.test/del",
    readUrl: (key) => `http://kv.test/get?key=${key}`,
    read: async () => (mode === "fail" ? fail : { ok: true as const, value }),
    set: async () => (mode === "fail" ? fail : { ok: true as const, value: true }),
    del: async () => (mode === "fail" ? fail : { ok: true as const, value: true }),
  });
}

function hostOf(kv: KvPort = kvOf()): Host {
  return {
    root: "/tmp/needle-mutate-root",
    kv,
    git: {
      commonDir: () => "/tmp/needle-mutate-root/.git",
      head: () => HEAD,
      revParse: () => HEAD,
      isMainWorktree: () => true,
      changedFiles: () => [],
      isAncestor: () => false,
    },
    worktree: new WorktreePort({
      add: () => ({ ok: false, reason: "测试不用变异树" }),
      remove: () => ({ ok: true, value: undefined }),
    }),
    ledger: new LedgerPort({
      project: "p-test",
      findByDedupe: async () => ({ ok: true, value: null }),
      addTask: async () => ({ ok: true, value: "t-1" }),
      statusOf: async () => ({ ok: true, value: null }),
      appendRound: async () => ({ ok: true, value: undefined }),
    }),
    log: { emit: () => undefined },
  };
}

describe("lock", () => {
  test("kvLeasePort：四个动作各自映射成锁口子的回执", async () => {
    const port = kvLeasePort(kvOf("ok", "owner"));

    expect(await port.read()).toStrictEqual({ ok: true, value: "owner" });
    expect(await port.take("me")).toStrictEqual({ ok: true, value: true });
    expect(await port.renew("me")).toStrictEqual({ ok: true, value: true });
    expect(await port.release()).toStrictEqual({ ok: true, value: true });
  });

  test("kvLeasePort：KV 失败时把原因原样透出，不抛", async () => {
    const port = kvLeasePort(kvOf("fail"));

    expect(await port.read()).toStrictEqual({ ok: false, reason: "KV 不可达" });
    expect(await port.take("me")).toStrictEqual({ ok: false, reason: "KV 不可达" });
  });

  test("pidAlive：本进程活着，不存在的 pid 不算活", () => {
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(2 ** 22 + 12345)).toBe(false);
  });

  test("路径与回执：缓存目录、租约日志、锁 URL、删键提示", () => {
    const host = hostOf();

    expect(mutateCacheDir(host)).toBe("/tmp/needle-mutate-root/.git/mutate-cache");
    expect(leaseLogPath(host)).toBe("/tmp/needle-mutate-root/.git/mutate-cache/lease.log");
    expect(mutationLeaseUrl(host)).toContain(LEASE_KEY);
    expect(leaseRemedyLine(host)).toContain(LEASE_KEY);
  });

  test("leaseOwnerNow：pid / host / startedAt 都在，startedAt 是 ISO", () => {
    const owner = leaseOwnerNow(7, 0, "box");

    expect(owner.pid).toBe(7);
    expect(owner.host).toBe("box");
    expect(owner.startedAt).toBe(new Date(0).toISOString());
  });

  test("acquire / release：拿得到就用同一把、释放回一句人话", async () => {
    const host = hostOf(kvOf("ok", null));
    const owner = leaseOwnerNow(process.pid);
    const acquired = await acquireMutationLease(host, owner, {
      alive: () => true,
      host: "here",
    });

    expect(acquired.kind).toBe("acquired");
    expect(await releaseMutationLease(host, owner)).toBe("锁已释放");
  });

  test("acquire：锁被别人拿着时是 busy，并给出属主", async () => {
    const other = JSON.stringify({ pid: 999999, startedAt: new Date().toISOString(), host: "other" });
    const host = hostOf(kvOf("ok", other));
    const result = await acquireMutationLease(host, leaseOwnerNow(process.pid), {
      alive: () => true,
      host: "here",
    });

    expect(result.kind).toBe("busy");
  });

  test("acquire：KV 不可达是 unavailable（fail-closed）", async () => {
    const result = await acquireMutationLease(hostOf(kvOf("fail")), leaseOwnerNow(process.pid));

    expect(result.kind).toBe("unavailable");
  });

  test("心跳循环：续期成功后租约换人就立刻返回", async () => {
    const owner = leaseOwnerNow(1);
    // 换人之后 `renewLease` 走 `lost` 分支：心跳必须立刻停手，不能继续给别人的锁续命。
    const other = serializeLeaseOwner(leaseOwnerNow(999, 0, "other"));
    const renewed: string[] = [];
    const port = {
      read: async () =>
        renewed.length === 0
          ? { ok: true as const, value: serializeLeaseOwner(owner) }
          : { ok: true as const, value: other },
      take: async () => ({ ok: true as const, value: true }),
      renew: async () => {
        // 上限 3 次：用例自己防住「假实现被无限重试」导致的死循环（2026-12-06 事故）。
        if (renewed.length >= 3) {
          throw new Error(`续期被调用了太多次：${String(renewed.length)}`);
        }

        renewed.push("renew");

        return { ok: true as const, value: true };
      },
      release: async () => ({ ok: true as const, value: true }),
    };
    const dir = mkdtempSync(join(tmpdir(), "needle-lease-"));
    const logPath = join(dir, "lease.log");

    await startHeartbeatLoop(
      { urls: heartbeatUrlsOf(kvOf()), owner, logPath },
      { port, sleep: async () => undefined },
    );

    expect(renewed.length).toBe(1);
    expect(readdirSync(dir)).toContain("lease.log");
  });

  test("心跳线程：起不来时留一行，stop() 结束线程", async () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-lease-"));
    const logPath = join(dir, "lease.log");
    let terminated = false;
    const stop = startLeaseHeartbeat(
      { urls: heartbeatUrlsOf(kvOf()), owner: leaseOwnerNow(1), logPath },
      () =>
        new HeartbeatWorker({
          postMessage: () => undefined,
          terminate: async () => {
            terminated = true;
          },
        }),
    );

    await stop();
    expect(terminated).toBe(true);
  });

  test("LEASE_TTL_SECONDS 是个正数（抢锁带 TTL，不是永久键）", () => {
    expect(LEASE_TTL_SECONDS).toBeGreaterThan(0);
  });
});

describe("HeartbeatJob 的形状", () => {
  test("整个 job 能被结构化克隆（postMessage 传的就是它）", () => {
    const job = {
      urls: heartbeatUrlsOf(kvOf()),
      owner: leaseOwnerNow(1),
      logPath: "/tmp/lease.log",
    };

    // 2026-12-06 的 bug：job 里塞了含闭包的 KvPort，`postMessage` 抛 DataCloneError。
    expect(() => structuredClone(job)).not.toThrow();
  });

  test("heartbeatLeasePort：只读与续期；抢锁 / 释放被调用即抛", () => {
    const port = heartbeatLeasePort({ read: "http://kv.test/get", set: "http://kv.test/set" });

    // 两个方法都是同步抛（不是返回 rejected promise）：心跳线程里写错代码要当场炸，不是悄悄挂住。
    expect(() => port.take("x")).toThrow(/take 不该被调用/u);
    expect(() => port.release()).toThrow(/release 不该被调用/u);
  });
});

describe("readStrykerConfig", () => {
  function root(config: unknown): string {
    const dir = mkdtempSync(join(tmpdir(), "needle-mutate-"));
    writeFileSync(join(dir, "stryker.conf.json"), JSON.stringify(config));

    return dir;
  }

  test("缺省：没有 break / jsonReporter 时给出缺省值", () => {
    const dir = root({ mutate: ["core/**/*.ts"] });
    const config = readStrykerConfig(dir);

    expect(config.break).toBeNull();
    expect(config.reportFile).toBe("reports/mutation/mutation.json");
    rmSync(dir, { recursive: true, force: true });
  });

  test("mutate 不是非空字符串数组：抛错（空范围会把「没改动」念成「通过」）", () => {
    const dir = root({ mutate: [] });

    expect(() => readStrykerConfig(dir)).toThrow(/mutate 必须是非空字符串数组/u);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("spawnFailure 与 summarize", () => {
  test("spawnFailure：ENOBUFS / 信号各自念原文，正常起停是 null", () => {
    expect(spawnFailure({ signal: null })).toBeNull();
    expect(
      spawnFailure({ error: Object.assign(new Error("buffer"), { code: "ENOBUFS" }), signal: null }),
    ).toContain("ENOBUFS");
    expect(spawnFailure({ error: new Error("boom"), signal: null })).toContain("spawnSync 失败：boom");
    expect(spawnFailure({ signal: "SIGKILL" })).toContain("SIGKILL");
  });

  test("summarize：低于门槛退出 1，达到门槛退出 0", () => {
    const tally = {
      killed: 5,
      timeout: 0,
      survived: 5,
      noCoverage: 0,
      runtimeError: 0,
      compileError: 0,
    };

    expect(summarize(tally, 85, "r.json")).toBe(1);
    expect(summarize({ ...tally, killed: 10, survived: 0 }, 85, "r.json")).toBe(0);
  });
});

describe("runMutationOutcome", () => {
  function rootWithReport(report: unknown): string {
    const dir = mkdtempSync(join(tmpdir(), "needle-mutate-"));
    writeFileSync(
      join(dir, "stryker.conf.json"),
      JSON.stringify({
        thresholds: { break: 85 },
        jsonReporter: { fileName: "reports/mutation/mutation.json" },
        mutate: ["core/**/*.ts"],
      }),
    );

    if (report !== null) {
      const target = join(dir, "reports/mutation/mutation.json");
      mkdirSync(join(dir, "reports/mutation"), { recursive: true });
      writeFileSync(target, JSON.stringify(report));
    }

    return dir;
  }

  test("拿到报告：算分、复制进 reports/<时刻>/、删临时落点", () => {
    const dir = rootWithReport({
      files: {
        "core/a.ts": {
          mutants: [{ status: "Killed" }, { status: "Killed" }, { status: "Survived", mutatorName: "ConditionalExpression", location: { start: { line: 3 } } }],
        },
      },
    });
    const outcome = runMutationOutcome(
      {
        root: dir,
        reportDir: "reports/stamp",
        stryker: () => {
          const target = join(dir, "reports/mutation/mutation.json");
          mkdirSync(join(dir, "reports/mutation"), { recursive: true });
          writeFileSync(
            target,
            JSON.stringify({
              files: {
                "core/a.ts": {
                  mutants: [{ status: "Killed" }, { status: "Killed" }, { status: "Survived", mutatorName: "ConditionalExpression", location: { start: { line: 3 } } }],
                },
              },
            }),
          );

          return { status: 1, stdout: "", stderr: "", spawnError: null };
        },
      },
      undefined,
    );

    expect(outcome.tally?.killed).toBe(2);
    expect(outcome.score).toBeCloseTo(66.67, 1);
    expect(existsSync(join(dir, "reports/stamp/mutation.json"))).toBe(true);
    expect(existsSync(join(dir, "reports/mutation/mutation.json"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("pruneStrykerLogs", () => {
  test("成功轮只留最近 5 份，失败轮一份不删", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-prune-"));
    const names = ["2026-01-01T00-00-01", "2026-01-01T00-00-02", "2026-01-01T00-00-03"];
    for (const [index, name] of names.entries()) {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, "stryker.log"), "");
      if (index < 3) {
        writeFileSync(join(dir, name, "mutation.json"), "{}");
      }
    }

    pruneStrykerLogs(dir, "2026-01-01T00-00-03");
    expect(existsSync(join(dir, names[0]!, "stryker.log"))).toBe(true);
    expect(existsSync(join(dir, names[2]!, "stryker.log"))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("mutateMain", () => {
  test("--only：跳过锁，直接跑一次", async () => {
    const calls: string[] = [];
    const code = await mutateMain(
      hostOf(),
      {
        argv: ["--only", "core/a.ts"],
        run: (options) => {
          calls.push(options.only ?? "");

          return 0;
        },
        write: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(calls).toStrictEqual(["core/a.ts"]);
  });

  test("全量：锁被别人拿着时退出 0，不跑", async () => {
    const lines: string[] = [];
    const code = await mutateMain(hostOf(kvOf("ok", "owner")), {
      argv: [],
      leasePort: {
        read: async () => ({ ok: true, value: "owner" }),
        take: async () => ({ ok: true, value: false }),
        renew: async () => ({ ok: true, value: false }),
        release: async () => ({ ok: true, value: false }),
      },
      run: () => 1,
      write: (line) => lines.push(line),
    });

    expect(code).toBe(0);
    expect(lines.some((line) => line.includes("不启动"))).toBe(true);
  });

  test("全量：锁服务不可达退出 1（fail-closed）", async () => {
    const code = await mutateMain(hostOf(kvOf("fail")), {
      argv: [],
      leasePort: {
        read: async () => ({ ok: false, reason: "down" }),
        take: async () => ({ ok: false, reason: "down" }),
        renew: async () => ({ ok: false, reason: "down" }),
        release: async () => ({ ok: false, reason: "down" }),
      },
      run: () => 0,
      write: () => undefined,
    });

    expect(code).toBe(1);
  });
});

describe("锁的缺省注入", () => {
  test("waitForMutationLease：没给端口时走宿主 KV，拿到就返回", async () => {
    const result = await waitForMutationLease(hostOf(kvOf("ok", null)), leaseOwnerNow(process.pid), {
      alive: () => true,
      host: "here",
    });

    expect(result).toStrictEqual({ kind: "acquired", waitedMs: 0 });
  });

  test("releaseMutationLease：不是自己的不动，读不懂的锁值说属主未知", async () => {
    const mine = leaseOwnerNow(process.pid);
    const other = serializeLeaseOwner(leaseOwnerNow(999, 0, "other"));

    expect(await releaseMutationLease(hostOf(kvOf("ok", other)), mine)).toContain("锁已换人");
    expect(await releaseMutationLease(hostOf(kvOf("ok", other)), mine)).toContain("pid 999@other");
    expect(await releaseMutationLease(hostOf(kvOf("ok", "not-json")), mine)).toContain("属主未知");
    expect(await releaseMutationLease(hostOf(kvOf("fail")), mine)).toContain("锁没释放掉");
  });

  test("心跳循环：续租一直失败时连打有限行，换了个原因重新计数", async () => {
    const owner = leaseOwnerNow(1);
    let reads = 0;
    const port = {
      read: async () => {
        reads += 1;
        // 前 5 次读都是 unavailable；第 6 次读空 → lost，循环必须停手。
        if (reads <= 5) {
          return { ok: false as const, reason: reads <= 3 ? "KV 挂了" : "KV 换了个挂法" };
        }

        return { ok: true as const, value: null };
      },
      take: async () => ({ ok: true as const, value: true }),
      renew: async () => ({ ok: true as const, value: true }),
      release: async () => ({ ok: true as const, value: true }),
    };

    // 日志落在不可创建的目录里：只验「写不进去也不影响判定」。
    await startHeartbeatLoop(
      { urls: heartbeatUrlsOf(kvOf()), owner, logPath: join("/dev/null", "nope", "lease.log") },
      { port, sleep: async () => undefined },
    );

    expect(reads).toBe(6);
  });

  test("心跳线程出错：留一行，stop() 结束线程，错误信息压成一行", async () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-lease-"));
    const logPath = join(dir, "lease.log");
    const worker = new HeartbeatWorker({
      postMessage: () => undefined,
      terminate: async () => undefined,
    });
    const stop = startLeaseHeartbeat({ urls: heartbeatUrlsOf(kvOf()), owner: leaseOwnerNow(1), logPath }, () => worker);

    worker.onerror?.({ message: "boom\n  at heartbeat.ts:1" });
    worker.onerror?.({});
    await stop();

    const written = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    expect(written).toContain("心跳线程出错（boom at heartbeat.ts:1）");
    expect(written).toContain("心跳线程出错（原因不明）");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("runStryker 与 packagedGuard", () => {
  test("runStryker：套护栏脚本跑一次（假 guard 立刻退 0）", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-stryker-"));
    const guard = join(dir, "guard.ts");
    writeFileSync(guard, "process.exit(0);\n");

    const run = runStryker(dir, ["--version"], guard);

    expect(run.status).toBe(0);
    expect(run.spawnError).toBeNull();
    expect(run.stdout).toBe("");
    rmSync(dir, { recursive: true, force: true });
  });

  test("runStryker：看护按无进展超时杀树（专用码）时，spawnError 带根因", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-stryker-"));
    const guard = join(dir, "guard.ts");
    writeFileSync(guard, `process.exit(${String(GUARD_STALL_EXIT)});\n`);

    const run = runStryker(dir, ["--version"], guard);

    // 不翻成人话的话，kick.log 只剩「stryker 没有产出报告（退出码 76）」，根因得自己去 watchdog.log 里挖。
    expect(run.status).toBe(GUARD_STALL_EXIT);
    expect(run.spawnError).toBe(stallReasonText(stallMsOf(STRYKER_GUARD_PLAN)));
    rmSync(dir, { recursive: true, force: true });
  });

  /** 假看护：把收到的 argv 落到文件再退 0，用来钉住真正交给看护的那几个值。 */
  function argvRecorder(dir: string): { readonly guard: string; readonly argvOf: () => string[] } {
    const guard = join(dir, "guard.ts");
    const out = join(dir, "argv.json");
    writeFileSync(
      guard,
      'import { writeFileSync } from "node:fs";\n' +
        `writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)));\n`,
    );

    return {
      guard,
      argvOf: () => JSON.parse(readFileSync(out, "utf8")) as string[],
    };
  }

  /** 看护 argv 里某个开关的值。 */
  function flagValue(argv: readonly string[], flag: string): string {
    return argv[argv.indexOf(flag) + 1] ?? "";
  }

  test("不给 guardPlan：stryker 车道仍是 8 GB / 20 分钟", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-stryker-"));
    const { guard, argvOf } = argvRecorder(dir);

    expect(runStryker(dir, ["--version"], guard).status).toBe(0);

    const argv = argvOf();
    expect(flagValue(argv, "--rss-mb")).toBe("8192");
    expect(flagValue(argv, "--stall-ms")).toBe("1200000");
    rmSync(dir, { recursive: true, force: true });
  });

  test("给 guardPlan：rssMb / stallMs 覆盖缺省", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-stryker-"));
    const { guard, argvOf } = argvRecorder(dir);

    expect(
      runStryker(dir, ["--version"], guard, { rssMb: 16384, stallMs: 3_600_000 }).status,
    ).toBe(0);

    const argv = argvOf();
    expect(flagValue(argv, "--rss-mb")).toBe("16384");
    expect(flagValue(argv, "--stall-ms")).toBe("3600000");
    // 只换门限：标签与总时长不跟着变。
    expect(flagValue(argv, "--label")).toBe("stryker");
    expect(flagValue(argv, "--timeout-ms")).toBe("0");
    rmSync(dir, { recursive: true, force: true });
  });

  test("非法 guardPlan：0 / 负数 / 小数 / NaN 都抛，消息含字段名", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-stryker-"));

    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => runStryker(dir, ["--version"], "guard.ts", { rssMb: bad })).toThrow(
        /guardPlan\.rssMb/u,
      );
      expect(() => runStryker(dir, ["--version"], "guard.ts", { stallMs: bad })).toThrow(
        /guardPlan\.stallMs/u,
      );
    }

    rmSync(dir, { recursive: true, force: true });
  });

  test("给一个字段：另一个字段仍走缺省", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-stryker-"));
    const { guard, argvOf } = argvRecorder(dir);

    expect(runStryker(dir, ["--version"], guard, { rssMb: 16384 }).status).toBe(0);

    const argv = argvOf();
    expect(flagValue(argv, "--rss-mb")).toBe("16384");
    expect(flagValue(argv, "--stall-ms")).toBe("1200000");
    rmSync(dir, { recursive: true, force: true });
  });

  test("给覆盖：spawnError 念的是生效的那个 stallMs", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-stryker-"));
    const guard = join(dir, "guard.ts");
    writeFileSync(guard, `process.exit(${String(GUARD_STALL_EXIT)});\n`);

    const run = runStryker(dir, ["--version"], guard, { stallMs: 600_000 });

    // 日志里报一个从没生效过的秒数比不报还坏：放弃原因必须与交给看护的 `--stall-ms` 同一个值。
    expect(run.spawnError).toBe(stallReasonText(600_000));
    rmSync(dir, { recursive: true, force: true });
  });

  test("packagedGuard：源码态给出的路径真实存在", () => {
    const choice = packagedGuard();

    expect(choice.reason).toBeNull();
    expect(choice.path).toMatch(/guard\.(?:ts|js)$/u);
    expect(existsSync(choice.path ?? "")).toBe(true);
  });

  test("packagedGuard：dist 下 guard.js 存在时优先用它", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-guard-"));
    mkdirSync(join(dir, "dist"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "dist", "guard.js"), "//\n");
    writeFileSync(join(dir, "src", "guard.ts"), "//\n");

    const choice = packagedGuard(pathToFileURL(join(dir, "dist", "run.js")).href);

    expect(choice).toStrictEqual({ path: join(dir, "dist", "guard.js"), reason: null });
    rmSync(dir, { recursive: true, force: true });
  });

  test("packagedGuard：dist/guard.js 缺失时回退到 ../src/guard.ts", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-guard-"));
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "guard.ts"), "//\n");

    const choice = packagedGuard(pathToFileURL(join(dir, "dist", "run.js")).href);

    expect(choice).toStrictEqual({ path: join(dir, "src", "guard.ts"), reason: null });
    rmSync(dir, { recursive: true, force: true });
  });

  test("packagedGuard：候选都不存在时返回原因", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-guard-"));
    mkdirSync(join(dir, "dist"), { recursive: true });

    const choice = packagedGuard(pathToFileURL(join(dir, "dist", "run.js")).href);

    expect(choice.path).toBeNull();
    expect(choice.reason).toContain("护栏脚本不存在");
    expect(choice.reason).toContain(join(dir, "dist", "guard.js"));
    expect(choice.reason).toContain(join(dir, "src", "guard.ts"));
    rmSync(dir, { recursive: true, force: true });
  });

  test("runStryker：护栏脚本不存在时不 spawn，返回带原因的没跑成", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-stryker-"));

    const run = runStryker(dir, ["--version"], join(dir, "missing-guard.ts"));

    expect(run).toStrictEqual({
      status: null,
      stdout: "",
      stderr: "",
      spawnError: `护栏脚本不存在：${join(dir, "missing-guard.ts")}`,
    });
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("pruneStrykerLogs 的边界", () => {
  test("还没有 reports/：什么都不做，不抛", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-prune-"));

    expect(() => pruneStrykerLogs(join(dir, "nope"), "x")).not.toThrow();
    rmSync(dir, { recursive: true, force: true });
  });

  test("成功轮超过 5 份：最旧的日志被删掉", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-prune-"));
    const names = ["01", "02", "03", "04", "05", "06"];
    for (const name of names) {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, "stryker.log"), "");
      writeFileSync(join(dir, name, "mutation.json"), "{}");
    }

    pruneStrykerLogs(dir, "06");

    expect(existsSync(join(dir, "01", "stryker.log"))).toBe(false);
    expect(existsSync(join(dir, "06", "stryker.log"))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("runMutation 与 runMutationOutcome 的边角", () => {
  test("runMutation：包装一层只返回退出码", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-mutate-"));
    writeFileSync(
      join(dir, "stryker.conf.json"),
      JSON.stringify({ mutate: ["core/**/*.ts"] }),
    );

    expect(
      runMutation({
        root: dir,
        reportDir: "reports/x",
        stryker: () => ({ status: 1, stdout: "", stderr: "", spawnError: null }),
      }),
    ).toBe(1);
    rmSync(dir, { recursive: true, force: true });
  });

  test("spawn 失败：退回 1 并把 spawnError 打进日志", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-mutate-"));
    writeFileSync(
      join(dir, "stryker.conf.json"),
      JSON.stringify({ mutate: ["core/**/*.ts"] }),
    );

    const outcome = runMutationOutcome({
      root: dir,
      reportDir: "reports/x",
      stryker: () => ({ status: null, stdout: "", stderr: "", spawnError: "ENOENT bunx" }),
    });

    expect(outcome.code).toBe(1);
    expect(outcome.spawnError).toBe("ENOENT bunx");
    rmSync(dir, { recursive: true, force: true });
  });

  test("没有报告但有 digest：stderr 多念一行真因", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-mutate-"));
    writeFileSync(
      join(dir, "stryker.conf.json"),
      JSON.stringify({ mutate: ["core/**/*.ts"] }),
    );

    const outcome = runMutationOutcome({
      root: dir,
      reportDir: "reports/x",
      stryker: () => ({
        status: 1,
        stdout: "",
        stderr: "ERROR: 起不来\n  at main (stryker.js:1)",
        spawnError: null,
      }),
    });

    expect(outcome.failureDigest).toContain("ERROR: 起不来");
    rmSync(dir, { recursive: true, force: true });
  });

  test("幽灵失败：stderr 念一句警告", () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-mutate-"));
    writeFileSync(
      join(dir, "stryker.conf.json"),
      JSON.stringify({ mutate: ["core/**/*.ts"] }),
    );
    const target = join(dir, "reports", "mutation", "mutation.json");
    mkdirSync(join(dir, "reports", "mutation"), { recursive: true });

    const outcome = runMutationOutcome({
      root: dir,
      reportDir: "reports/x",
      stryker: () => {
        writeFileSync(target, JSON.stringify({ files: {} }));

        return {
          status: 0,
          stdout: "Bun exited with code 0 and its console output reported 2 failed test(s)",
          stderr: "",
          spawnError: null,
        };
      },
    });

    expect(outcome.unattributedFailures).toBe(2);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("mutateMain 的其余分支", () => {
  test("跑之前先走宿主的 prepareTree（示例 app 的依赖）", async () => {
    const calls: string[] = [];
    const host = {
      ...hostOf(),
      prepareTree: (tree: string) => calls.push(tree),
    };
    const code = await mutateMain(host, {
      argv: [],
      leasePort: {
        read: async () => ({ ok: true, value: null }),
        take: async () => ({ ok: true, value: true }),
        renew: async () => ({ ok: true, value: true }),
        release: async () => ({ ok: true, value: true }),
      },
      heartbeat: () => async () => undefined,
      run: () => 0,
      write: () => undefined,
    });

    expect(code).toBe(0);
    expect(calls).toStrictEqual([host.root]);
  });

  test("--diff 的基线读不出来：抛到入口，退出 1", async () => {
    const code = await mutateMain(hostOf(), {
      argv: ["--diff", "--wait"],
      write: () => undefined,
    });

    expect(code).toBe(1);
  });

  test("参数写错：退出 1，不跑", async () => {
    const code = await mutateMain(hostOf(), { argv: ["--wait"], write: () => undefined });

    expect(code).toBe(1);
  });

  test("--only 带上 --force：force 传到 run（不命中增量缓存）、不拿锁", async () => {
    const runs: MutationRun[] = [];
    const code = await mutateMain(hostOf(), {
      argv: ["--only", "core/a.ts", "--force"],
      run: (options) => {
        runs.push(options);

        return 0;
      },
      write: () => undefined,
    });

    expect(code).toBe(0);
    expect(runs.map((options) => ({ only: options.only, force: options.force }))).toStrictEqual([
      { only: "core/a.ts", force: true },
    ]);
  });

  test("全量：拿到锁 → 跑 → 释放，退出码跟着 run 走", async () => {
    const lines: string[] = [];
    let stopped = false;
    const code = await mutateMain(hostOf(), {
      argv: [],
      leasePort: {
        read: async () => ({ ok: true, value: null }),
        take: async () => ({ ok: true, value: true }),
        renew: async () => ({ ok: true, value: true }),
        release: async () => ({ ok: true, value: true }),
      },
      heartbeat: () => async () => {
        stopped = true;
      },
      run: () => 0,
      write: (line) => lines.push(line),
    });

    expect(code).toBe(0);
    expect(stopped).toBe(true);
    expect(lines.some((line) => line.includes("锁已释放"))).toBe(true);
  });
});
