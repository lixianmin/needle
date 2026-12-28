/**
 * 开单副作用层的用例：去重 / 写文件 / 台账 / 通知四步各自成败，全部走注入的替身。
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import { type Host, KvPort, LedgerPort, WorktreePort } from "../src/host.js";
import type { TicketFacts } from "../src/mutation-ticket.js";
import {
  idempotencyKeyOf,
  logOnlyTicketPorts,
  openTicket,
  type TicketPorts,
  ticketPorts,
} from "../src/tickets.js";

const HEAD = "a".repeat(40);

function facts(): TicketFacts {
  return {
    base: HEAD,
    head: HEAD,
    score: 50,
    breaking: 85,
    survivedFiles: ["core/x.ts"],
    survivedLocations: { "core/x.ts": 1 },
    survivedCounts: { "core/x.ts": 2 },
    noCoverageFiles: [],
    verdict: "failed",
    error: null,
    reportPath: "reports/x/mutation.json",
  };
}

function ledgerPort(overrides: Partial<ConstructorParameters<typeof LedgerPort>[0]> = {}): LedgerPort {
  return new LedgerPort({
    project: "p-test",
    findByDedupe: async () => ({ ok: true, value: null }),
    addTask: async () => ({ ok: true, value: "t-1" }),
    statusOf: async () => ({ ok: true, value: null }),
    appendRound: async () => ({ ok: true, value: undefined }),
    ...overrides,
  });
}

function hostOf(root: string, overrides: Partial<Host> = {}): Host {
  const host: Host = {
    root,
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
      commonDir: () => join(root, ".git"),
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
    ledger: ledgerPort(),
    log: { emit: () => undefined },
  };

  return { ...host, ...overrides };
}

function portsOf(overrides: Partial<TicketPorts> = {}): TicketPorts {
  return {
    seenKey: async () => null,
    writeDocs: () => null,
    createLedger: async () => ({ id: "t-1" }),
    appendRound: async () => ({ ok: true }),
    notify: () => null,
    ...overrides,
  };
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "needle-ticket-"));
}

/** `Idempotency-Key` 头的合法形状：只含 ASCII，长度不超过 200。 */
const KEY_SHAPE = /^[A-Za-z0-9:._-]{1,200}$/u;

describe("idempotencyKeyOf", () => {
  test("中文 / 空格 / 冒号 / 超长：进头的值只含 ASCII 且长度 ≤ 200", () => {
    const keys = [
      "survivors:abc",
      "dryrun:core/x.test.ts > 算得对",
      "dryrun:core/x.test.ts > 算得对: 一堆 空格 与 冒号",
      `dryrun:${"x".repeat(300)}`,
      "",
    ];

    for (const key of keys) {
      expect(idempotencyKeyOf("p-test", key, "正文")).toMatch(KEY_SHAPE);
    }
  });

  test("形状是 p-<project>:<16 位十六进制指纹>", () => {
    // 字面量：`sha256("p-test\\0survivors:abc\\0正文")` 的前 16 位（工程 id 与正文也进指纹）。
    // 拿实现当期望值就抓不住指纹取法被改。
    expect(idempotencyKeyOf("p-test", "survivors:abc", "正文")).toBe("p-p-test:7f63011ad200eb26");
  });

  test("同一原始键恒得同一个值；不同键不同值", () => {
    const key = "dryrun:core/x.test.ts > 算得对";

    expect(idempotencyKeyOf("p-test", key, "正文")).toBe(
      idempotencyKeyOf("p-test", key, "正文"),
    );
    expect(idempotencyKeyOf("p-test", key, "正文")).not.toBe(
      idempotencyKeyOf("p-test", `${key}y`, "正文"),
    );
  });

  test("幂等键与正文绑定：正文不同（changeId 变了）→ 键不同；正文相同 → 键相同", () => {
    const key = "survivors:abc";
    // 首单关闭后同一存活集再来：去重键不变，正文里的 spec 路径带新 changeId。
    const first = "spec：docs/specs/12-10T20-35-a/spec.md";
    const next = "spec：docs/specs/12-10T21-00-b/spec.md";

    expect(idempotencyKeyOf("p-test", key, first)).toBe(idempotencyKeyOf("p-test", key, first));
    expect(idempotencyKeyOf("p-test", key, first)).not.toBe(
      idempotencyKeyOf("p-test", key, next),
    );
  });

  test("工程 id 只差一个非法字符：指纹不同，不压成同一个前缀", () => {
    expect(idempotencyKeyOf("工程 1", "survivors:abc", "正文")).not.toBe(
      idempotencyKeyOf("工程-1", "survivors:abc", "正文"),
    );
  });

  test("工程 id 有非 ASCII 或超长：仍落在合法形状里", () => {
    expect(idempotencyKeyOf("工程 1", "survivors:abc", "正文")).toMatch(KEY_SHAPE);
    expect(idempotencyKeyOf("p".repeat(400), "survivors:abc", "正文")).toMatch(KEY_SHAPE);
  });
});

describe("openTicket", () => {
  test("去重读不到：停在 ledger 步，不建单", async () => {
    const result = await openTicket({
      facts: facts(),
      now: 0,
      agentId: null,
      ports: portsOf({
        seenKey: async () => {
          throw new Error("台账不可达");
        },
      }),
      note: () => undefined,
    });

    expect(result.step).toBe("ledger");
    expect(result.reason).toBe("台账不可达");
    expect(result.opened).toBe(false);
  });

  test("追加轮次失败：返回既有条目 id，step 停在 ledger", async () => {
    const result = await openTicket({
      facts: facts(),
      now: 0,
      agentId: null,
      ports: portsOf({
        seenKey: async () => "t-old",
        appendRound: async () => ({ ok: false, reason: "条目已关闭" }),
      }),
      note: () => undefined,
    });

    expect(result.opened).toBe(false);
    expect(result.ledgerId).toBe("t-old");
    expect(result.step).toBe("ledger");
    expect(result.reason).toBe("条目已关闭");
  });

  test("台账 422：停在 ledger 步、原因含 422，且不留孤儿 spec 目录", async () => {
    const root = tempRoot();
    const notes: string[] = [];
    const ports = ticketPorts(
      hostOf(root, {
        ledger: ledgerPort({
          addTask: async () => ({
            ok: false,
            reason:
              "开台账条目 被拒（HTTP 422）：idempotency_key_reused 已用于另一次不同正文（http://f.test/api/v1/x）",
          }),
        }),
      }),
    );

    const result = await openTicket({
      facts: facts(),
      now: 0,
      agentId: null,
      ports,
      note: (line) => notes.push(line),
    });

    expect(result.opened).toBe(false);
    expect(result.step).toBe("ledger");
    // 键冲突与「连不上」要能一眼分开：422 这一支留在原因里。
    expect(result.reason).toContain("422");
    expect(result.reason).toContain("幂等键冲突");
    // 台账没成时一个目录都不许留（旧症状：目录建了、台账没条目）。
    expect(existsSync(join(root, "docs"))).toBe(false);
    expect(notes.some((line) => line.includes("422"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("台账连不上：原因写明连不上，不与 422 混成一句", async () => {
    const root = tempRoot();
    const ports = ticketPorts(
      hostOf(root, {
        ledger: ledgerPort({
          addTask: async () => ({
            ok: false,
            reason: "开台账条目 没回话：connect ECONNREFUSED（http://f.test/api/v1/x）",
          }),
        }),
      }),
    );

    const result = await openTicket({
      facts: facts(),
      now: 0,
      agentId: null,
      ports,
      note: () => undefined,
    });

    expect(result.step).toBe("ledger");
    expect(result.reason).toContain("台账连不上");
    expect(result.reason).not.toContain("422");
    expect(existsSync(join(root, "docs"))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  test("台账其它失败：原因原样透出，同样不留目录", async () => {
    const root = tempRoot();
    const result = await openTicket({
      facts: facts(),
      now: 0,
      agentId: null,
      ports: portsOf({ createLedger: async () => ({ id: null, failure: "回执里没有 ledger.id" }) }),
      note: () => undefined,
      specsDir: root,
    });

    expect(result.step).toBe("ledger");
    expect(result.reason).toBe("回执里没有 ledger.id");
    expect(existsSync(join(root, "docs"))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  test("台账成功但写文件失败：条目已开，step 停在 docs（不删已开条目）", async () => {
    const root = tempRoot();
    // 同名文件占住目录位：写文件必然失败。
    writeFileSync(join(root, "blocker"), "");
    const result = await openTicket({
      facts: facts(),
      now: 0,
      agentId: null,
      ports: ticketPorts(
        hostOf(root, {
          ledger: ledgerPort({ addTask: () => Promise.resolve({ ok: true, value: "t-9" }) }),
        }),
      ),
      note: () => undefined,
      // 路径落到一个文件上：写文件必然失败。
      specsDir: "blocker",
    });

    expect(result.ledgerId).toBe("t-9");
    expect(result.step).toBe("docs");
    rmSync(root, { recursive: true, force: true });
  });

  test("specsDir 可换：spec 路径跟着走", async () => {
    const result = await openTicket({
      facts: facts(),
      now: 0,
      agentId: null,
      ports: portsOf(),
      note: () => undefined,
      specsDir: join("tmp", "specs"),
    });

    expect(result.specPath).toContain(join("tmp", "specs"));
  });
});

describe("ticketPorts", () => {
  test("seenKey：台账回执失败按「没开过」处理", async () => {
    const fail = await ticketPorts(
      hostOf("/tmp/x", { ledger: ledgerPort({ findByDedupe: async () => ({ ok: false, reason: "down" }) }) }),
    ).seenKey("k");

    expect(fail).toBeNull();
  });

  test("writeDocs：两份文件都落到仓库里", () => {
    const root = tempRoot();
    const ports = ticketPorts(hostOf(root));

    expect(
      ports.writeDocs({
        specPath: join("docs", "specs", "c", "spec.md"),
        tasksPath: join("docs", "specs", "c", "tasks.md"),
        specText: "spec 正文",
        tasksText: "tasks 正文",
      }),
    ).toBeNull();
    expect(readFileSync(join(root, "docs", "specs", "c", "spec.md"), "utf8")).toBe("spec 正文");
    expect(readFileSync(join(root, "docs", "specs", "c", "tasks.md"), "utf8")).toBe("tasks 正文");
    rmSync(root, { recursive: true, force: true });
  });

  test("writeDocs：写不进去只回原因，不抛", () => {
    const root = tempRoot();
    const blocker = join(root, "blocker");
    writeFileSync(blocker, "");

    expect(
      ticketPorts(hostOf(blocker)).writeDocs({
        specPath: join("docs", "spec.md"),
        tasksPath: join("docs", "tasks.md"),
        specText: "",
        tasksText: "",
      }),
    ).toContain("写文件失败");
    rmSync(root, { recursive: true, force: true });
  });

  test("createLedger：正文去重键保持原样，进头的幂等键按 p-<project>:<指纹> 派生", async () => {
    const inputs: { dedupeKey?: string; idempotencyKey?: string }[] = [];
    const ports = ticketPorts(
      hostOf("/tmp/x", {
        ledger: ledgerPort({
          addTask: async (input) => {
            inputs.push(input);

            return { ok: true, value: "t-1" };
          },
        }),
      }),
    );

    await ports.createLedger({
      title: "t",
      body: "b",
      specRef: "s",
      key: "dryrun:core/x.test.ts > 算得对",
      priority: "P1",
      tags: ["mutation"],
    });

    // 去重查询按正文标记里的原始键走，键变了会让既有条目失联。
    expect(inputs[0]?.dedupeKey).toBe("dryrun:core/x.test.ts > 算得对");
    // 头里只放 ASCII：非 ASCII 的原始键换来的是 400 invalid value。
    expect(inputs[0]?.idempotencyKey).toBe("p-p-test:599da7d15d5a5a21");
  });

  test("createLedger / appendRound：成功与失败各自映射成回执", async () => {
    const okPorts = ticketPorts(hostOf("/tmp/x"));
    expect(
      await okPorts.createLedger({
        title: "t",
        body: "b",
        specRef: "s",
        key: "k",
        priority: "high",
        tags: ["mutation"],
      }),
    ).toStrictEqual({ id: "t-1" });
    expect(await okPorts.appendRound({ ledgerId: "t-1", round: "r" })).toStrictEqual({ ok: true });

    const failing = hostOf("/tmp/x", {
      ledger: ledgerPort({
        addTask: async () => ({ ok: false, reason: "foreman 没回话" }),
        appendRound: async () => ({ ok: false, reason: "条目已关闭" }),
      }),
    });
    const failPorts = ticketPorts(failing);
    expect(
      await failPorts.createLedger({
        title: "t",
        body: "b",
        specRef: "s",
        key: "k",
        priority: "high",
        tags: ["mutation"],
      }),
    ).toStrictEqual({ id: null, failure: "foreman 没回话" });
    expect(await failPorts.appendRound({ ledgerId: "t-1", round: "r" })).toStrictEqual({
      ok: false,
      reason: "条目已关闭",
    });
  });

  test("notify：paseo 不在时只回退出码，不抛", () => {
    const root = tempRoot();
    const emptyPath = join(root, "empty-bin");
    rmSync(emptyPath, { recursive: true, force: true });
    const original = process.env["PATH"];

    try {
      process.env["PATH"] = emptyPath;
      expect(ticketPorts(hostOf(root)).notify("agent-1", "prompt")).toContain("paseo send 退出码");
    } finally {
      process.env["PATH"] = original;
    }

    rmSync(root, { recursive: true, force: true });
  });

  test("notify：paseo 退出 0 就是成功", () => {
    const root = tempRoot();
    const paseo = join(root, "paseo");
    writeFileSync(paseo, "#!/bin/sh\nexit 0\n");
    chmodSync(paseo, 0o755);
    const original = process.env["PATH"];

    try {
      process.env["PATH"] = root;
      expect(ticketPorts(hostOf(root)).notify("agent-1", "prompt")).toBeNull();
    } finally {
      process.env["PATH"] = original;
    }

    expect(existsSync(paseo)).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("logOnlyTicketPorts", () => {
  test("每个动作只落一行，回执都是「没做」", async () => {
    const lines: string[] = [];
    const ports = logOnlyTicketPorts((line) => lines.push(line));

    expect(await ports.seenKey("survivors:abc")).toBeNull();
    expect(
      ports.writeDocs({ specPath: "a/spec.md", tasksPath: "a/tasks.md", specText: "", tasksText: "" }),
    ).toBeNull();
    expect(
      await ports.createLedger({ title: "t", body: "b", specRef: "s", key: "k", priority: "P2", tags: [] }),
    ).toStrictEqual({ id: null, failure: "开单口未注入：没有外发" });
    expect(await ports.appendRound({ ledgerId: "t-1", round: "r" })).toStrictEqual({
      ok: false,
      reason: "开单口未注入：没有外发",
    });
    expect(ports.notify("agent-1", "prompt")).toBe("开单口未注入：没有外发");

    expect(lines).toStrictEqual([
      "开单口未注入：去重键 survivors:abc 按「没开过」处理",
      "开单口未注入：spec 与 tasks 都没写（a/spec.md）",
      "开单口未注入：台账条目没建（t）",
      "开单口未注入：条目 t-1 没追加",
      "开单口未注入：没通知 agent-1",
    ]);
  });
});
