/**
 * diff 车道的用例：只验「等锁 / 回执 / 车道参数」这几支，真跑 stryker 是落地后的实测。
 */
import { describe, expect, test } from "bun:test";

import { runScoped } from "../src/diff.js";
import { type Host, KvPort, LedgerPort, WorktreePort } from "../src/host.js";
import type { LeasePort } from "../src/mutate-lease.js";

const HEAD = "a".repeat(40);

function hostOf(overrides: Partial<Host> = {}): Host {
  const host: Host = {
    root: "/tmp/does-not-matter",
    kv: new KvPort({
      baseUrl: "http://kv.test",
      setUrl: "http://kv.test/set",
      deleteUrl: "http://kv.test/del",
      readUrl: (key) => `http://kv.test/get?key=${key}`,
      read: async () => ({ ok: true, value: null }),
      set: async () => ({ ok: true, value: true }),
      del: async () => ({ ok: true, value: true }),
    }),
    git: {
      commonDir: () => "/tmp/does-not-matter/.git",
      head: () => HEAD,
      revParse: () => HEAD,
      isMainWorktree: () => true,
      changedFiles: () => ["core/a.ts", "docs/x.md"],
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

  return { ...host, ...overrides };
}

const LEASED: LeasePort = {
  read: async () => ({ ok: true, value: null }),
  take: async () => ({ ok: true, value: true }),
  renew: async () => ({ ok: true, value: true }),
  release: async () => ({ ok: true, value: true }),
};

describe("runScoped", () => {
  test("有候选：等锁 → 回执 → 跑 diff 车道 → 释放锁", async () => {
    const lines: string[] = [];
    const runs: { lane: "diff"; only: string; root: string }[] = [];
    const code = await runScoped(hostOf(), {
      base: "main",
      patterns: ["core/**/*.ts"],
      reportDir: "reports/x",
      run: (options) => {
        runs.push({ lane: options.lane, only: options.only, root: options.root });

        return 0;
      },
      env: {
        now: () => 0,
        sleep: async () => undefined,
        write: (line) => lines.push(line),
        leasePort: LEASED,
        heartbeat: () => async () => undefined,
      },
    });

    expect(code).toBe(0);
    expect(runs).toStrictEqual([{ lane: "diff", only: "core/a.ts", root: "/tmp/does-not-matter" }]);
    expect(lines.some((line) => line.includes("锁已释放"))).toBe(true);
    expect(lines.some((line) => line.includes("reports/x/mutation.json"))).toBe(true);
  });

  test("锁服务不可达：打印原因并退出 1（fail-closed）", async () => {
    const lines: string[] = [];
    const code = await runScoped(hostOf(), {
      base: "main",
      patterns: ["core/**/*.ts"],
      reportDir: "reports/x",
      run: () => {
        throw new Error("不该跑");
      },
      env: {
        now: () => 0,
        sleep: async () => undefined,
        write: (line) => lines.push(line),
        leasePort: {
          read: async () => ({ ok: false, reason: "KV 不可达" }),
          take: async () => ({ ok: false, reason: "KV 不可达" }),
          renew: async () => ({ ok: false, reason: "KV 不可达" }),
          release: async () => ({ ok: false, reason: "KV 不可达" }),
        },
      },
    });

    expect(code).toBe(1);
    expect(lines.some((line) => line.includes("锁服务不可达"))).toBe(true);
  });
});
