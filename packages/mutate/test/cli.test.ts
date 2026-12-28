/**
 * CLI 与三个宿主口子的用例：注入假 Host，不碰网络、不跑真 stryker。
 *
 * 覆盖的是分支本身（判定的形状），不是 stryker 的行为：真跑一轮要几十分钟，那是落地后的实测。
 */
import {
  chmodSync,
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

import { describe, expect, test } from "bun:test";

import { cli, hostPathOf, kickDepsOf, loadHost, main } from "../src/cli.js";
import { runScoped } from "../src/diff.js";
import { type Host, KvPort, LedgerPort, WorktreePort } from "../src/host.js";
import { kickMain, runRound } from "../src/kick.js";
import type { LeasePort } from "../src/mutate-lease.js";
import type { TicketFacts } from "../src/mutation-ticket.js";
import { runMutationOutcome } from "../src/run.js";
import { logOnlyTicketPorts, openTicket, type TicketPorts } from "../src/tickets.js";

const HEAD = "a".repeat(40);

function kvPort(overrides: Partial<ConstructorParameters<typeof KvPort>[0]> = {}): KvPort {
  return new KvPort({
    baseUrl: "http://kv.test",
    setUrl: "http://kv.test/set",
    deleteUrl: "http://kv.test/del",
    readUrl: (key) => `http://kv.test/get?key=${key}`,
    read: async () => ({ ok: true, value: null }),
    set: async () => ({ ok: true, value: true }),
    del: async () => ({ ok: true, value: true }),
    ...overrides,
  });
}

function ledgerPort(overrides: Partial<ConstructorParameters<typeof LedgerPort>[0]> = {}): LedgerPort {
  return new LedgerPort({
    project: "p-test",
    findByDedupe: async () => ({ ok: true, value: null }),
    addTask: async () => ({ ok: true, value: "t-1" }),
    statusOf: async () => ({ ok: true, value: "todo" }),
    appendRound: async () => ({ ok: true, value: undefined }),
    ...overrides,
  });
}

/** 一个什么都不做的假 Host；用例只覆盖要看的那几项。 */
function fakeHost(overrides: Partial<Host> = {}): Host {
  const host: Host = {
    root: "/tmp/does-not-matter",
    kv: kvPort(),
    git: {
      commonDir: () => "/tmp/does-not-matter/.git",
      head: () => HEAD,
      revParse: () => "0123456789abcdef",
      isMainWorktree: () => true,
      changedFiles: () => [],
      isAncestor: () => false,
    },
    worktree: new WorktreePort({
      add: (_root, sha) => ({ ok: true, value: `/tmp/fake-tree-${sha.slice(0, 12)}` }),
      remove: () => ({ ok: true, value: undefined }),
    }),
    ledger: ledgerPort(),
    log: { emit: () => undefined },
  };

  return { ...host, ...overrides };
}

/** 内存里的租约：`kind` 决定抢锁的结果。 */
function leaseOf(kind: "acquired" | "busy" | "unavailable"): LeasePort {
  if (kind === "busy") {
    return {
      read: async () => ({ ok: true, value: "{\"pid\":1}" }),
      take: async () => ({ ok: true, value: false }),
      renew: async () => ({ ok: true, value: false }),
      release: async () => ({ ok: true, value: false }),
    };
  }

  if (kind === "unavailable") {
    const reason = "foreman KV 读不到";
    return {
      read: async () => ({ ok: false, reason }),
      take: async () => ({ ok: false, reason }),
      renew: async () => ({ ok: false, reason }),
      release: async () => ({ ok: false, reason }),
    };
  }

  return {
    read: async () => ({ ok: true, value: null }),
    take: async () => ({ ok: true, value: true }),
    renew: async () => ({ ok: true, value: true }),
    release: async () => ({ ok: true, value: true }),
  };
}

/** 临时仓根：写一份最小 `stryker.conf.json`。 */
function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "needle-mutate-"));
  writeFileSync(
    join(dir, "stryker.conf.json"),
    JSON.stringify({
      thresholds: { break: 85 },
      jsonReporter: { fileName: "reports/mutation/mutation.json" },
      mutate: ["core/**/*.ts"],
    }),
  );
  mkdirSync(join(dir, "reports"), { recursive: true });

  return dir;
}

/** `kickDepsOf` 装出来的生产口子；没装直接抛——用例应当红在这里，不是静默走 log-only。 */
function ticketOf(host: Host): TicketPorts {
  const ticket = kickDepsOf(host).ticket;

  if (ticket === undefined) {
    throw new Error("kickDepsOf 没装开单口子");
  }

  return ticket;
}

/**
 * 「走 kick 就会真开单」的现场：主 worktree、没有 stryker.conf.json（走配置读不到 → 开单）、
 * `root/bin` 里有一个假 `paseo`（真起子进程就记一行）。PATH 由调用方设。
 */
function kickScene(): {
  readonly root: string;
  readonly calls: string;
  readonly host: Host;
  readonly added: { title: string; body: string }[];
} {
  const root = mkdtempSync(join(tmpdir(), "needle-main-kick-"));
  const bin = join(root, "bin");
  const calls = join(root, "paseo-calls.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "paseo"), `#!/bin/sh\necho "$@" >> ${calls}\nexit 0\n`);
  chmodSync(join(bin, "paseo"), 0o755);
  const added: { title: string; body: string }[] = [];
  const host = fakeHost({
    root,
    git: {
      ...fakeHost().git,
      commonDir: () => join(root, ".git"),
      head: () => HEAD,
      isMainWorktree: () => true,
    },
    ledger: ledgerPort({
      addTask: async (input) => {
        added.push({ title: input.title, body: input.body });

        return { ok: true, value: "t-1" };
      },
    }),
  });

  return { root, calls, host, added };
}

describe("cli", () => {
  test("hostPathOf：取 --host 的值，缺值与后面跟别的开关都当没有", () => {
    expect(hostPathOf(["mutate", "--host", "h.ts"])).toBe("h.ts");
    expect(hostPathOf(["mutate"])).toBeUndefined();
    expect(hostPathOf(["mutate", "--host"])).toBeUndefined();
    expect(hostPathOf(["mutate", "--host", "--only"])).toBeUndefined();
  });

  test("cli：不认识的子命令退出 1，kick 走 kickMain", async () => {
    const host = fakeHost();
    expect(await cli(host, ["nope"])).toBe(1);
    // 非主 worktree：kickMain 直接跳过，返回 0
    expect(
      await cli(fakeHost({ git: { ...host.git, isMainWorktree: () => false } }), ["kick"]),
    ).toBe(0);
  });

  test("cli：mutate 子命令走 mutateMain（--only 不需要锁）", async () => {
    expect(await cli(fakeHost(), ["mutate", "--only", "core/a.ts"])).toBe(1);
  });

  test("cli：kick 的缺省口子不开单（不起子进程、不写 docs）", async () => {
    const root = mkdtempSync(join(tmpdir(), "needle-cli-kick-"));
    const bin = join(root, "bin");
    const calls = join(root, "paseo-calls.log");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "paseo"), `#!/bin/sh\necho "$@" >> ${calls}\nexit 0\n`);
    chmodSync(join(bin, "paseo"), 0o755);

    // 主 worktree + 没有 stryker.conf.json：走「配置读不到 → 开单」那一支（事故现场那条路）。
    const host = fakeHost({
      root,
      git: {
        ...fakeHost().git,
        commonDir: () => join(root, ".git"),
        head: () => HEAD,
        isMainWorktree: () => true,
      },
    });
    const originalPath = process.env["PATH"];

    try {
      process.env["PATH"] = `${bin}:${originalPath ?? ""}`;
      const code = await cli(host, ["kick"], {
        now: 0,
        clock: () => 1,
        leasePort: leaseOf("acquired"),
        heartbeat: () => async () => undefined,
        env: { PASEO_AGENT_ID: "agent-1" },
      });

      expect(code).toBe(1);
      expect(existsSync(calls)).toBe(false);
      expect(existsSync(join(root, "docs"))).toBe(false);
    } finally {
      process.env["PATH"] = originalPath;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("main：kick 走的是生产口子（真写 spec、真开单、真发一次通知）", async () => {
    const { root, calls, host, added } = kickScene();
    const originalPath = process.env["PATH"];
    let code: number;
    let specs: string[];
    let sent: string[];

    try {
      process.env["PATH"] = `${join(root, "bin")}:${originalPath ?? ""}`;
      code = await main(host, ["kick", "--host", "h.ts"], {
        now: 0,
        clock: () => 1,
        leasePort: leaseOf("acquired"),
        heartbeat: () => async () => undefined,
        env: { PASEO_AGENT_ID: "agent-1" },
      });
      sent = readFileSync(calls, "utf8").trim().split("\n");
      specs = readdirSync(join(root, "docs", "specs"));
    } finally {
      process.env["PATH"] = originalPath;
      rmSync(root, { recursive: true, force: true });
    }

    expect(code).toBe(1);
    // (a) spec / tasks 真的落盘（一个 change 目录）。
    expect(specs).toHaveLength(1);
    // (b) 台账条目带了标题与正文。
    expect(added).toHaveLength(1);
    expect(added[0]?.title).toContain("变异");
    expect(added[0]?.body).not.toBe("");
    // (c) 通知真起了一次 `paseo send`。
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("agent-1");
  });

  test("main：deps 里塞的 ticket 顶不掉生产的开单口子", async () => {
    const { root, calls, host, added } = kickScene();
    // deps 里给一个 log-only 口子：spread 顺序反了的话，它就会赢——不起子进程、不写 spec。
    const logOnly: string[] = [];
    const originalPath = process.env["PATH"];
    let sent: string[];

    try {
      process.env["PATH"] = `${join(root, "bin")}:${originalPath ?? ""}`;
      await main(host, ["kick"], {
        now: 0,
        clock: () => 1,
        leasePort: leaseOf("acquired"),
        heartbeat: () => async () => undefined,
        env: { PASEO_AGENT_ID: "agent-1" },
        ticket: logOnlyTicketPorts((line) => logOnly.push(line)),
      });
      sent = readFileSync(calls, "utf8").trim().split("\n");
    } finally {
      process.env["PATH"] = originalPath;
      rmSync(root, { recursive: true, force: true });
    }

    // 生产口子赢了：真开单、真通知，log-only 一行都没落。
    expect(added).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(logOnly).toStrictEqual([]);
  });

  test("kickDepsOf：writeDocs 把 spec 与 tasks 落到仓库里", () => {
    const root = mkdtempSync(join(tmpdir(), "needle-kick-deps-"));

    try {
      expect(
        ticketOf(fakeHost({ root })).writeDocs({
          specPath: join("docs", "specs", "c", "spec.md"),
          tasksPath: join("docs", "specs", "c", "tasks.md"),
          specText: "spec 正文",
          tasksText: "tasks 正文",
        }),
      ).toBeNull();
      expect(readFileSync(join(root, "docs", "specs", "c", "spec.md"), "utf8")).toBe(
        "spec 正文",
      );
      expect(readFileSync(join(root, "docs", "specs", "c", "tasks.md"), "utf8")).toBe(
        "tasks 正文",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("kickDepsOf：createLedger 带标题与正文去建台账条目", async () => {
    const seen: { title: string; body: string }[] = [];
    const host = fakeHost({
      ledger: ledgerPort({
        addTask: async (input) => {
          seen.push({ title: input.title, body: input.body });

          return { ok: true, value: "t-1" };
        },
      }),
    });

    const created = await ticketOf(host).createLedger({
      title: "变异未过：core/x.ts 存活 2 个",
      body: "正文",
      specRef: join("docs", "specs", "c", "spec.md"),
      key: "k",
      priority: "P2",
      tags: ["mutation"],
    });

    expect(created).toStrictEqual({ id: "t-1" });
    expect(seen).toStrictEqual([{ title: "变异未过：core/x.ts 存活 2 个", body: "正文" }]);
  });

  test("kickDepsOf：notify 真起一次 paseo send（计数 1）", () => {
    const root = mkdtempSync(join(tmpdir(), "needle-kick-deps-"));
    const bin = join(root, "bin");
    const calls = join(root, "paseo-calls.log");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "paseo"), `#!/bin/sh\necho "$@" >> ${calls}\nexit 0\n`);
    chmodSync(join(bin, "paseo"), 0o755);
    const originalPath = process.env["PATH"];
    let lines: string[];

    try {
      process.env["PATH"] = `${bin}:${originalPath ?? ""}`;
      expect(ticketOf(fakeHost({ root })).notify("agent-1", "prompt")).toBeNull();
      lines = readFileSync(calls, "utf8").trim().split("\n");
    } finally {
      process.env["PATH"] = originalPath;
      rmSync(root, { recursive: true, force: true });
    }

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("agent-1");
  });

  test("loadHost：default 既可以是 Host，也可以是返回 Host 的函数", async () => {
    const dir = mkdtempSync(join(tmpdir(), "needle-host-"));
    const plain = join(dir, "plain.ts");
    const factory = join(dir, "factory.ts");
    writeFileSync(plain, "export default { root: '/plain' };\n");
    writeFileSync(factory, "export default async () => ({ root: '/factory' });\n");

    expect((await loadHost(plain)).root).toBe("/plain");
    expect((await loadHost(factory)).root).toBe("/factory");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("runMutationOutcome", () => {
  test("没有报告：tally 为 null，退出码 1，日志落盘", () => {
    const root = tempRoot();
    const outcome = runMutationOutcome(
      {
        root,
        reportDir: "reports/x",
        stryker: () => ({ status: 1, stdout: "", stderr: "", spawnError: null }),
      },
      undefined,
    );

    expect(outcome.tally).toBeNull();
    expect(outcome.code).toBe(1);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("runRound", () => {
  test("读不到 HEAD：error，不推基线", async () => {
    const root = tempRoot();
    const outcome = await runRound({
      host: fakeHost({ root, git: { ...fakeHost().git, head: () => "" } }),
      startAt: Date.now(),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      patterns: ["core/**/*.ts"],
      breaking: 85,
      mutate: () => {
        throw new Error("不该跑到这里");
      },
      note: () => undefined,
    });

    expect(outcome.verdict).toBe("error");
    rmSync(root, { recursive: true, force: true });
  });

  test("没有候选：passed 且推基线", async () => {
    const root = tempRoot();
    let pushed = "";
    const host = fakeHost({
      root,
      kv: kvPort({
        read: async () => ({ ok: true, value: "b".repeat(40) }),
        set: async (key, value) => {
          pushed = `${key}=${value}`;

          return { ok: true, value: true };
        },
      }),
    });
    const outcome = await runRound({
      host,
      startAt: Date.now(),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      patterns: ["core/**/*.ts"],
      breaking: 85,
      mutate: () => {
        throw new Error("不该跑到这里");
      },
      note: () => undefined,
    });

    expect(outcome.verdict).toBe("passed");
    expect(pushed).toBe(`mutation.base.p-test=${HEAD}`);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("kickMain", () => {
  test("非主 worktree：跳过并返回 0", async () => {
    const host = fakeHost({ git: { ...fakeHost().git, isMainWorktree: () => false } });
    expect(await kickMain(host)).toBe(0);
  });

  test("锁被别人拿着：返回 0，不启动", async () => {
    expect(await kickMain(fakeHost(), { leasePort: leaseOf("busy") })).toBe(0);
  });

  test("锁服务不可达：返回 1（fail-closed）", async () => {
    expect(await kickMain(fakeHost(), { leasePort: leaseOf("unavailable") })).toBe(1);
  });
});

describe("runScoped", () => {
  test("基线不存在：抛错，不当成没改动", async () => {
    const host = fakeHost({ git: { ...fakeHost().git, revParse: () => "" } });

    await expect(
      runScoped(host, { base: "main", patterns: ["core/**"], reportDir: "reports/x", run: () => 0 }),
    ).rejects.toThrow(/基线不存在/u);
  });

  test("交集为空：打印提示并返回 0", async () => {
    const lines: string[] = [];
    const code = await runScoped(fakeHost(), {
      base: "main",
      patterns: ["core/**"],
      reportDir: "reports/x",
      run: () => {
        throw new Error("不该跑");
      },
      env: { now: () => 0, sleep: async () => undefined, write: (line) => lines.push(line) },
    });

    expect(code).toBe(0);
    expect(lines.some((line) => line.includes("没有落在变异范围内的改动"))).toBe(true);
  });
});

describe("openTicket", () => {
  const facts = {
    verdict: "failed",
    base: HEAD,
    head: HEAD,
    score: 50,
    breaking: 85,
    survivedFiles: ["core/x.ts"],
    survivedCounts: { "core/x.ts": 1 },
    survivedLocations: { "core/x.ts": [1] },
    noCoverageFiles: [],
    reportPath: "reports/x/mutation.json",
    startAt: 0,
    endAt: 1,
    pushed: false,
  } as unknown as TicketFacts;

  function ports(overrides: Partial<TicketPorts> = {}): TicketPorts {
    return {
      seenKey: async () => null,
      writeDocs: () => null,
      createLedger: async () => ({ id: "t-1" }),
      appendRound: async () => ({ ok: true }),
      notify: () => null,
      ...overrides,
    };
  }

  test("同一去重键已存在：追加一轮，不另开单", async () => {
    const result = await openTicket({
      facts,
      now: 0,
      agentId: null,
      ports: ports({ seenKey: async () => "t-old" }),
      note: () => undefined,
    });

    expect(result.opened).toBe(false);
    expect(result.ledgerId).toBe("t-old");
    expect(result.step).toBeNull();
  });

  test("写文件失败：停在 docs 步", async () => {
    const result = await openTicket({
      facts,
      now: 0,
      agentId: null,
      ports: ports({ writeDocs: () => "磁盘满了" }),
      note: () => undefined,
    });

    expect(result.step).toBe("docs");
    expect(result.reason).toBe("磁盘满了");
  });

  test("台账没回 id：停在 ledger 步", async () => {
    const result = await openTicket({
      facts,
      now: 0,
      agentId: null,
      ports: ports({ createLedger: async () => ({ id: null, failure: "foreman 没回话" }) }),
      note: () => undefined,
    });

    expect(result.step).toBe("ledger");
  });

  test("开单成功：返回 changeId 与 spec 路径", async () => {
    const result = await openTicket({
      facts,
      now: 0,
      agentId: null,
      ports: ports(),
      note: () => undefined,
    });

    expect(result.opened).toBe(true);
    expect(result.changeId).not.toBeNull();
    expect(result.specPath?.endsWith("spec.md")).toBe(true);
  });

  test("通知失败：单已开，step 停在 notify", async () => {
    const result = await openTicket({
      facts,
      now: 0,
      agentId: "agent-1",
      ports: ports({ notify: () => "paseo 不在" }),
      note: () => undefined,
    });

    expect(result.opened).toBe(true);
    expect(result.step).toBe("notify");
  });
});
