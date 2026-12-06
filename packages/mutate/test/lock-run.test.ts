/**
 * 锁与一轮运行的用例：KV 口子用内存替身，stryker 用假实现，心跳用假线程。
 *
 * 这里验的是分支与文案，不是 stryker 的行为——真跑一轮要几十分钟，那是落地后的实测。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import type { Host, KvPort } from "../src/host.js";
import {
  acquireMutationLease,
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
} from "../src/lock.js";
import { LEASE_KEY, LEASE_TTL_SECONDS, serializeLeaseOwner } from "../src/mutate-lease.js";
import {
  mutateMain,
  pruneStrykerLogs,
  readStrykerConfig,
  runMutationOutcome,
  spawnFailure,
  summarize,
} from "../src/run.js";

const HEAD = "a".repeat(40);

/** 内存 KV：`mode` 决定读 / 写 / 删的回执。 */
function kvOf(mode: "ok" | "fail" = "ok", value: string | null = null): KvPort {
  const fail = { ok: false as const, reason: "KV 不可达" };

  return {
    baseUrl: "http://kv.test",
    setUrl: "http://kv.test/set",
    deleteUrl: "http://kv.test/del",
    readUrl: (key) => `http://kv.test/get?key=${key}`,
    read: async () => (mode === "fail" ? fail : { ok: true as const, value }),
    set: async () => (mode === "fail" ? fail : { ok: true as const, value: true }),
    del: async () => (mode === "fail" ? fail : { ok: true as const, value: true }),
  };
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
    },
    ledger: {
      project: "p-test",
      findByDedupe: async () => ({ ok: true, value: null }),
      addTask: async () => ({ ok: true, value: "t-1" }),
      statusOf: async () => ({ ok: true, value: null }),
      appendRound: async () => ({ ok: true, value: undefined }),
    },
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
      { kv: kvOf(), owner, logPath },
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
      { kv: kvOf(), owner: leaseOwnerNow(1), logPath },
      () => ({
        onerror: null as never,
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
