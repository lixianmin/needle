/**
 * 看护者一轮与续跑的用例：宿主 / stryker / 开单口子全部注入替身。
 *
 * 这里钉的是分支与文案，不是 stryker 的行为——真跑一轮要几十分钟，那是落地后的实测。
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
import { join, resolve } from "node:path";

import { describe, expect, test } from "bun:test";

import { type Host, KvPort, LedgerPort } from "../src/host.js";
import {
  defaultRoot,
  kickMain,
  note,
  type RoundOptions,
  runKick,
  runRound,
  watch,
} from "../src/kick.js";
import { leaseOwnerNow, serializeLeaseOwner } from "../src/lock.js";
import type { LeasePort } from "../src/mutate-lease.js";
import type { RoundFacts } from "../src/mutation-summary.js";
import { conclusionOf, ticketFactsOf } from "../src/mutation-ticket.js";
import type { MutationOutcome } from "../src/run.js";
import { logOnlyTicketPorts, type TicketPorts } from "../src/tickets.js";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "needle-kick-"));
}

/** 一个根下的 spec 目录快照：只读本用例自己的根，不与别的用例或先前的残留相干。 */
function specDirsOf(root: string): string[] {
  try {
    return readdirSync(join(root, "docs", "specs")).sort();
  } catch {
    return [];
  }
}

/** 内存 KV：`read` / `write` 各自决定成败，基线值由用例给。 */
function kvOf(input: {
  readonly read?: KvPort["read"];
  readonly set?: KvPort["set"];
} = {}): KvPort {
  return new KvPort({
    baseUrl: "http://kv.test",
    setUrl: "http://kv.test/set",
    deleteUrl: "http://kv.test/del",
    readUrl: (key) => `http://kv.test/get?key=${key}`,
    read: input.read ?? (async () => ({ ok: true as const, value: null })),
    set: input.set ?? (async () => ({ ok: true as const, value: true })),
    del: async () => ({ ok: true, value: true }),
  });
}

function hostOf(root: string, overrides: Partial<Host> = {}): Host {
  const host: Host = {
    root,
    kv: kvOf(),
    git: {
      commonDir: () => join(root, ".git"),
      head: () => HEAD,
      revParse: () => HEAD,
      isMainWorktree: () => true,
      changedFiles: () => [],
    },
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

/** 抢得到的锁口子。 */
const LEASED: LeasePort = {
  read: async () => ({ ok: true, value: null }),
  take: async () => ({ ok: true, value: true }),
  renew: async () => ({ ok: true, value: true }),
  release: async () => ({ ok: true, value: true }),
};

/** 一份跑成了的 stryker 结论；`code` 决定通过与否。 */
function outcomeOf(overrides: Partial<MutationOutcome> = {}): MutationOutcome {
  return {
    code: 1,
    scopes: [{ file: "stryker.conf.json", score: 50, breaking: 85, code: 1 }],
    tally: { killed: 1, timeout: 0, survived: 1, noCoverage: 0, runtimeError: 0, compileError: 0 },
    score: 50,
    survivedFiles: ["core/a.ts"],
    survivedLocations: { "core/a.ts": 3 },
    survivedCounts: { "core/a.ts": 1 },
    noCoverageFiles: [],
    reportPath: "reports/x/mutation.json",
    logPath: "reports/x/stryker.log",
    spawnError: null,
    ...overrides,
  };
}

function optionsOf(root: string, overrides: Partial<RoundOptions> = {}): RoundOptions {
  return {
    host: hostOf(root),
    startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
    cacheDir: join(root, "cache"),
    logPath: join(root, "cache", "kick.log"),
    patterns: ["core/**/*.ts"],
    breaking: 85,
    mutate: () => outcomeOf(),
    note: () => undefined,
    ...overrides,
  };
}

describe("note", () => {
  test("一行状态打到 stdout，同时追加进 kick.log", () => {
    const root = tempRoot();
    const logPath = join(root, "cache", "kick.log");

    note(logPath, "看护者启动", 0);

    expect(readFileSync(logPath, "utf8")).toContain("1970-01-01T00:00:00.000Z 看护者启动");
    rmSync(root, { recursive: true, force: true });
  });

  test("日志写不进去：只往 stderr 留一行，不抛", () => {
    const root = tempRoot();
    const blocker = join(root, "blocker");
    writeFileSync(blocker, "");
    const lines: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => {
      lines.push(String(chunk));

      return true;
    }) as typeof process.stderr.write;

    try {
      note(join(blocker, "kick.log"), "写不进去", 0);
    } finally {
      process.stderr.write = original;
    }

    expect(lines.join("")).toContain("看护者日志写不进去");
    rmSync(root, { recursive: true, force: true });
  });
});

describe("runRound", () => {
  test("读不到 base：退化全量，仍真跑一轮（不判通过）", async () => {
    const root = tempRoot();
    const lanes: { only?: string; lane?: "diff" }[] = [];
    let pushed = "";
    const outcome = await runRound(
      optionsOf(root, {
        host: hostOf(root, {
          kv: kvOf({
            read: async () => ({ ok: false, reason: "KV 不可达" }),
            set: async (key, value) => {
              pushed = `${key}=${value}`;

              return { ok: true, value: true };
            },
          }),
        }),
        mutate: (run) => {
          lanes.push({ only: run.only, lane: run.lane });

          return outcomeOf({ code: 0 });
        },
      }),
    );

    expect(outcome.facts.fullLane).toBe(true);
    expect(outcome.facts.reason).toContain("退化全量");
    expect(lanes).toStrictEqual([{ only: undefined, lane: undefined }]);
    expect(pushed).toBe(`mutation.base.p-test=${HEAD}`);
    expect(outcome.verdict).toBe("passed");
    expect(outcome.code).toBe(0);
    rmSync(root, { recursive: true, force: true });
  });

  test("有 base 与候选：收窄车道带 only/lane，红了不推基线", async () => {
    const root = tempRoot();
    const lanes: { only?: string; lane?: "diff" }[] = [];
    const outcome = await runRound(
      optionsOf(root, {
        host: hostOf(root, {
          kv: kvOf({ read: async () => ({ ok: true, value: OTHER }) }),
          git: {
            ...hostOf(root).git,
            changedFiles: () => ["core/a.ts", "other/b.ts"],
          },
        }),
        mutate: (run) => {
          lanes.push({ only: run.only, lane: run.lane });

          return outcomeOf();
        },
      }),
    );

    expect(outcome.facts.candidates).toStrictEqual(["core/a.ts"]);
    expect(lanes).toStrictEqual([{ only: "core/a.ts", lane: "diff" }]);
    expect(outcome.verdict).toBe("failed");
    expect(outcome.pushed).toBe(false);
    expect(outcome.facts.reportPath).toBe(
      join("reports", "2026-11-24T11-30-00", "mutation.json"),
    );
    rmSync(root, { recursive: true, force: true });
  });

  test("列不出改动：退化全量（列不出来不等于没有改动）", async () => {
    const root = tempRoot();
    let lane: "diff" | undefined = "diff";
    const outcome = await runRound(
      optionsOf(root, {
        host: hostOf(root, {
          kv: kvOf({ read: async () => ({ ok: true, value: OTHER }) }),
          git: {
            ...hostOf(root).git,
            changedFiles: () => {
              throw new Error("git diff 失败");
            },
          },
        }),
        mutate: (run) => {
          lane = run.lane;

          return outcomeOf({ code: 0 });
        },
      }),
    );

    expect(outcome.facts.fullLane).toBe(true);
    expect(outcome.facts.reason).toContain("列不出");
    expect(outcome.facts.reason).toContain("git diff 失败");
    expect(lane).toBeUndefined();
    rmSync(root, { recursive: true, force: true });
  });

  test("stryker 没产出报告：error，原因指向日志", async () => {
    const root = tempRoot();
    const outcome = await runRound(
      optionsOf(root, {
        host: hostOf(root, {
          kv: kvOf({ read: async () => ({ ok: true, value: OTHER }) }),
          git: { ...hostOf(root).git, changedFiles: () => ["core/a.ts"] },
        }),
        mutate: () => outcomeOf({ tally: null, score: null, code: 1 }),
      }),
    );

    expect(outcome.verdict).toBe("error");
    expect(outcome.facts.error).toContain("没有产出报告");
    rmSync(root, { recursive: true, force: true });
  });

  test("stryker 起不来：error 里带 spawnError", async () => {
    const root = tempRoot();
    const outcome = await runRound(
      optionsOf(root, {
        host: hostOf(root, {
          kv: kvOf({ read: async () => ({ ok: true, value: OTHER }) }),
          git: { ...hostOf(root).git, changedFiles: () => ["core/a.ts"] },
        }),
        mutate: () =>
          outcomeOf({ tally: null, score: null, code: 1, spawnError: "ENOENT bunx" }),
      }),
    );

    expect(outcome.verdict).toBe("error");
    expect(outcome.facts.error).toContain("ENOENT bunx");
    rmSync(root, { recursive: true, force: true });
  });

  test("通过但基线没写进去：passed 且照实记原因", async () => {
    const root = tempRoot();
    const outcome = await runRound(
      optionsOf(root, {
        host: hostOf(root, {
          kv: kvOf({
            read: async () => ({ ok: true, value: OTHER }),
            set: async () => ({ ok: true, value: false }),
          }),
          git: { ...hostOf(root).git, changedFiles: () => ["core/a.ts"] },
        }),
        mutate: () => outcomeOf({ code: 0 }),
      }),
    );

    expect(outcome.verdict).toBe("passed");
    expect(outcome.pushed).toBe(false);
    expect(outcome.facts.pushFailure).toBe("foreman KV 没写进去");
    rmSync(root, { recursive: true, force: true });
  });

  test("通过但 KV 写挂了：passed 且记下回执原因", async () => {
    const root = tempRoot();
    const outcome = await runRound(
      optionsOf(root, {
        host: hostOf(root, {
          kv: kvOf({
            read: async () => ({ ok: true, value: OTHER }),
            set: async () => ({ ok: false, reason: "KV 不可达" }),
          }),
          git: { ...hostOf(root).git, changedFiles: () => ["core/a.ts"] },
        }),
        mutate: () => outcomeOf({ code: 0 }),
      }),
    );

    expect(outcome.verdict).toBe("passed");
    expect(outcome.facts.pushFailure).toBe("KV 不可达");
    rmSync(root, { recursive: true, force: true });
  });

  test("幽灵失败：摘要多一行警告，计数照实进 facts", async () => {
    const root = tempRoot();
    const outcome = await runRound(
      optionsOf(root, {
        host: hostOf(root, {
          kv: kvOf({ read: async () => ({ ok: true, value: OTHER }) }),
          git: { ...hostOf(root).git, changedFiles: () => ["core/a.ts"] },
        }),
        mutate: () => outcomeOf({ code: 0, unattributedFailures: 2 }),
      }),
    );

    expect(outcome.facts.unattributedFailures).toBe(2);
    expect(outcome.summary).toContain("警告");
    rmSync(root, { recursive: true, force: true });
  });

  test("多配置 + --only 只命中 logo 配置：门槛用该配置自己的，不印「未设」", async () => {
    const root = tempRoot();
    const outcome = await runRound(
      optionsOf(root, {
        // 两份配置并存：mergedScope() 恒给 null，门槛的真值只在 scope 里。
        patterns: ["core/**/*.ts", "logo/**/*.ts"],
        breaking: null,
        host: hostOf(root, {
          kv: kvOf({ read: async () => ({ ok: true, value: OTHER }) }),
          git: { ...hostOf(root).git, changedFiles: () => ["logo/b.ts"] },
        }),
        mutate: (run) => {
          expect(run.only).toBe("logo/b.ts");

          return outcomeOf({
            score: 85.5,
            scopes: [{ file: "stryker.logo.conf.json", score: 85.5, breaking: 88, code: 1 }],
          });
        },
      }),
    );

    expect(outcome.facts.breaking).toBe(88);
    expect(outcome.summary).toContain("分数：85.50%（门槛 break 88）");
    expect(outcome.summary).not.toContain("未设");

    const facts = ticketFactsOf(outcome.facts);
    if (facts === null) {
      throw new Error("未过的一轮应该能开单");
    }

    expect(conclusionOf(facts)).toContain("门槛 break 88");
    expect(conclusionOf(facts)).not.toContain("未设");
    rmSync(root, { recursive: true, force: true });
  });

  test("基线是空白串：按「没有 base」退化全量", async () => {
    const root = tempRoot();
    const outcome = await runRound(
      optionsOf(root, {
        host: hostOf(root, { kv: kvOf({ read: async () => ({ ok: true, value: "   " }) }) }),
        mutate: () => outcomeOf({ code: 0 }),
      }),
    );

    expect(outcome.facts.fullLane).toBe(true);
    expect(outcome.facts.reason).toContain("为空");
    rmSync(root, { recursive: true, force: true });
  });

  test("没有 clock：endAt 走真实时钟（endAt >= startAt）", async () => {
    const root = tempRoot();
    const startAt = Date.now();
    const outcome = await runRound(
      optionsOf(root, {
        startAt,
        host: hostOf(root, {
          kv: kvOf({ read: async () => ({ ok: true, value: OTHER }) }),
          git: { ...hostOf(root).git, changedFiles: () => ["core/a.ts"] },
        }),
        mutate: () => outcomeOf({ code: 0 }),
      }),
    );

    expect(outcome.facts.endAt).toBeGreaterThanOrEqual(startAt);
    rmSync(root, { recursive: true, force: true });
  });
});

function roundOf(overrides: Partial<RoundFacts> = {}): RoundFacts {
  // 收窄轮只命中一份配置时的形状：门槛的真值在那个 scope 里，与 `breaking` 一致。
  const only = { file: "stryker.logo.conf.json", score: 50, breaking: 85, code: 1 };
  const facts: RoundFacts = {
    startAt: 0,
    endAt: 1,
    base: OTHER,
    head: HEAD,
    candidates: ["core/a.ts"],
    fullLane: false,
    reason: null,
    error: null,
    score: only.score,
    breaking: only.breaking,
    scopes: [only],
    tally: { killed: 1, timeout: 0, survived: 1, noCoverage: 0, runtimeError: 0, compileError: 0 },
    survivedFiles: ["core/a.ts"],
    survivedLocations: { "core/a.ts": 3 },
    survivedCounts: { "core/a.ts": 1 },
    noCoverageFiles: [],
    verdict: "failed",
    pushed: false,
    pushFailure: null,
    reportPath: join("reports", "x", "mutation.json"),
    ...overrides,
  };

  return facts;
}

function roundOutcomeOf(facts: RoundFacts): Awaited<ReturnType<typeof runRound>> {
  return {
    verdict: facts.verdict,
    code: facts.verdict === "passed" ? 0 : 1,
    base: facts.base,
    head: facts.head,
    pushed: facts.pushed,
    summary: "摘要",
    facts,
  };
}

function ticketPortsOf(overrides: Partial<TicketPorts> = {}): TicketPorts {
  return {
    seenKey: async () => null,
    writeDocs: () => null,
    createLedger: async () => ({ id: "t-1" }),
    appendRound: async () => ({ ok: true }),
    notify: () => null,
    ...overrides,
  };
}

describe("watch", () => {
  test("main 前进就续跑，跟上了就停", async () => {
    const root = tempRoot();
    const heads = [HEAD, OTHER, OTHER];
    const notes: string[] = [];
    const rounds: string[] = [];
    const result = await watch({
      round: async () => {
        const head = heads[Math.min(rounds.length, heads.length - 1)] ?? HEAD;
        rounds.push(head);

        return roundOutcomeOf(roundOf({ head, verdict: "passed" }));
      },
      headNow: () => OTHER,
      clock: () => 0,
      note: (line) => notes.push(line),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      ticket: ticketPortsOf(),
      agentId: null,
    });

    expect(result.rounds).toBe(2);
    expect(notes.some((line) => line.includes("续跑下一轮"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("连续 maxRounds 仍落后：写一行「交人」并停手", async () => {
    const root = tempRoot();
    let counter = 0;
    const result = await watch({
      round: async () => {
        counter += 1;

        return roundOutcomeOf(roundOf({ head: `${String(counter)}`.padStart(40, "a") }));
      },
      headNow: () => `${String(counter + 1)}`.padStart(40, "b"),
      clock: () => 0,
      note: () => undefined,
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      ticket: ticketPortsOf(),
      agentId: null,
      maxRounds: 2,
    });

    expect(result.rounds).toBe(2);
    expect(readFileSync(join(root, "cache", "last-round.md"), "utf8")).toContain("交人");
    rmSync(root, { recursive: true, force: true });
  });

  test("连续 3 轮仍落后：开一张「落后」单，正文写根因行", async () => {
    const root = tempRoot();
    let counter = 0;
    const created: { key: string; title: string; body: string; tags: readonly string[] }[] = [];
    const docs: { specPath: string; specText: string; tasksText: string }[] = [];
    const result = await watch({
      round: async () => {
        counter += 1;

        return roundOutcomeOf(
          roundOf({ head: `${String(counter)}`.padStart(40, "a"), verdict: "passed" }),
        );
      },
      headNow: () => `${String(counter + 1)}`.padStart(40, "b"),
      clock: () => 0,
      note: () => undefined,
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      ticket: ticketPortsOf({
        writeDocs: (input) => {
          docs.push({ specPath: input.specPath, specText: input.specText, tasksText: input.tasksText });

          return null;
        },
        createLedger: async (input) => {
          created.push({ key: input.key, title: input.title, body: input.body, tags: input.tags });

          return { id: "t-1" };
        },
      }),
      agentId: null,
      maxRounds: 3,
    });

    expect(result.rounds).toBe(3);
    // 三个通过轮一张单都不开：只有落后这一张。
    expect(created).toHaveLength(1);
    // 独立前缀：不跟 `survivors:` / `nocov:` / `dryrun:` 混用。
    expect(created[0]?.key).toStartWith("lag:");
    expect(created[0]?.title).toContain("续跑落后");
    expect(created[0]?.body).toContain("连续 3 轮仍落后");
    expect(created[0]?.body).toContain("main 已到 bbbb");
    expect(created[0]?.body).toContain("最后跑的是 aaaa");
    expect(created[0]?.tags).toStrictEqual(["mutation", "lag"]);
    // 单子本体也得是「落后」口径：目录名、spec、tasks 都不能把人引去补断言。
    expect(docs[0]?.specPath).toContain("mutation-lag-");
    expect(docs[0]?.tasksText).toContain("让看护者跟上 main");
    for (const text of [docs[0]?.specText, docs[0]?.tasksText]) {
      expect(text).not.toContain("补断言");
      expect(text).not.toContain("只补测试与豁免");
    }

    rmSync(root, { recursive: true, force: true });
  });

  test("第一轮没跑成、第二轮通过：第一轮的结论仍落单", async () => {
    const root = tempRoot();
    const heads = [`${String(1).padStart(40, "a")}`, `${String(2).padStart(40, "a")}`];
    let index = 0;
    const created: string[] = [];
    const result = await watch({
      round: async () => {
        const head = heads[index] ?? HEAD;
        index += 1;

        // 第一轮 failed，第二轮 passed：第二轮通过不能让第一轮的结论消失。
        return roundOutcomeOf(
          roundOf({ head, verdict: index === 1 ? "failed" : "passed" }),
        );
      },
      headNow: () => heads[1] ?? HEAD,
      clock: () => 0,
      note: () => undefined,
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      ticket: ticketPortsOf({
        createLedger: async (input) => {
          created.push(input.key);

          return { id: "t-1" };
        },
      }),
      agentId: null,
    });

    expect(result.rounds).toBe(2);
    expect(created).toHaveLength(1);
    expect(created[0]).toStartWith("survivors:");
    rmSync(root, { recursive: true, force: true });
  });

  test("两轮都没过且存活集相同：只开一条，第二轮追加一行", async () => {
    const root = tempRoot();
    const heads = [`${String(1).padStart(40, "a")}`, `${String(2).padStart(40, "a")}`];
    let index = 0;
    const created: string[] = [];
    const appended: string[] = [];
    const result = await watch({
      round: async () => {
        const head = heads[index] ?? HEAD;
        index += 1;

        return roundOutcomeOf(roundOf({ head }));
      },
      headNow: () => heads[1] ?? HEAD,
      clock: () => 0,
      note: () => undefined,
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      ticket: ticketPortsOf({
        // 第二轮命中第一轮开的那条。
        seenKey: async () => (created.length === 0 ? null : "t-1"),
        createLedger: async (input) => {
          created.push(input.key);

          return { id: "t-1" };
        },
        appendRound: async (input) => {
          appended.push(input.round);

          return { ok: true };
        },
      }),
      agentId: null,
    });

    expect(result.rounds).toBe(2);
    expect(created).toHaveLength(1);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toContain("分数");
    rmSync(root, { recursive: true, force: true });
  });

  test("读不到 HEAD（空串）：不当成 main 前进，不续跑", async () => {
    const root = tempRoot();
    const result = await watch({
      round: async () => roundOutcomeOf(roundOf({ head: HEAD, verdict: "passed" })),
      headNow: () => "",
      clock: () => 0,
      note: () => undefined,
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      ticket: ticketPortsOf(),
      agentId: null,
    });

    expect(result.rounds).toBe(1);
    rmSync(root, { recursive: true, force: true });
  });

  test("红了就开单（同一批存活的去重键）", async () => {
    const root = tempRoot();
    const created: string[] = [];
    const result = await watch({
      round: async () => roundOutcomeOf(roundOf()),
      headNow: () => HEAD,
      clock: () => 0,
      note: () => undefined,
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      ticket: ticketPortsOf({
        createLedger: async (input) => {
          created.push(input.title);

          return { id: "t-1" };
        },
      }),
      agentId: null,
    });

    expect(created).toHaveLength(1);
    expect(result.code).toBe(1);
    rmSync(root, { recursive: true, force: true });
  });

  test("开单卡住：摘要追加「开单未完成」这一行", async () => {
    const root = tempRoot();
    await watch({
      round: async () => roundOutcomeOf(roundOf()),
      headNow: () => HEAD,
      clock: () => 0,
      note: () => undefined,
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      ticket: ticketPortsOf({ createLedger: async () => ({ id: null, failure: "台账不可达" }) }),
      agentId: null,
    });

    expect(readFileSync(join(root, "cache", "last-round.md"), "utf8")).toContain("开单未完成");
    rmSync(root, { recursive: true, force: true });
  });

  test("通过：不开单、不通知", async () => {
    const root = tempRoot();
    let opened = 0;
    const result = await watch({
      round: async () => roundOutcomeOf(roundOf({ verdict: "passed", pushed: true })),
      headNow: () => HEAD,
      clock: () => 0,
      note: () => undefined,
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      ticket: ticketPortsOf({
        createLedger: async () => {
          opened += 1;

          return { id: "t-1" };
        },
      }),
      agentId: "agent-1",
    });

    expect(opened).toBe(0);
    expect(result.code).toBe(0);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("kickMain", () => {
  test("完整一轮：读配置 → 看护 → 返回码", async () => {
    const root = tempRoot();
    writeFileSync(join(root, "stryker.conf.json"), JSON.stringify({ mutate: ["core/**/*.ts"] }));
    const lines: string[] = [];
    const code = await kickMain(hostOf(root), {
      now: 0,
      clock: () => 1,
      leasePort: LEASED,
      heartbeat: () => async () => undefined,
      ticket: ticketPortsOf(),
      env: { PASEO_AGENT_ID: "agent-1" },
      emit: (_root, line) => lines.push(line),
      mutate: () => outcomeOf(),
    });

    expect(code).toBe(1);
    expect(lines.some((line) => line.includes("看护者启动"))).toBe(true);
    expect(existsSync(join(root, ".git", "mutate-cache", "kick.log"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("一轮没跑成（看护卡死杀树）：kick.log 留根因，租约走同一条 finally 释放", async () => {
    const root = tempRoot();
    writeFileSync(join(root, "stryker.conf.json"), JSON.stringify({ mutate: ["core/**/*.ts"] }));
    const lines: string[] = [];
    let released = 0;
    // 第一读是抢锁（空）→ 抢到；释放前那一读看到的就是自己，`release()` 才会真的被调。
    const mine = serializeLeaseOwner(leaseOwnerNow(process.pid, 0));
    let reads = 0;
    const code = await kickMain(hostOf(root), {
      now: 0,
      clock: () => 1,
      leasePort: {
        ...LEASED,
        read: async () => ({ ok: true, value: reads++ === 0 ? null : mine }),
        release: async () => {
          released += 1;

          return { ok: true, value: true };
        },
      },
      heartbeat: () => async () => undefined,
      ticket: ticketPortsOf(),
      env: { PASEO_AGENT_ID: "agent-1" },
      emit: (_root, line) => lines.push(line),
      mutate: () =>
        outcomeOf({
          code: 1,
          tally: null,
          score: null,
          spawnError: "看护放弃：无进展超时（1200s 没有任何新输出）",
        }),
    });

    expect(code).toBe(1);
    expect(lines.some((line) => line.includes("本轮没跑成：stryker 没跑成：看护放弃"))).toBe(true);
    // 超时退出走的就是 `kickMain` 的 finally：锁必须释放，否则下一轮永远抢不到单槽。
    expect(released).toBe(1);
    rmSync(root, { recursive: true, force: true });
  });

  test("配置读不到：按「没跑成」开单并返回 1", async () => {
    const root = tempRoot();
    const lines: string[] = [];
    const titles: string[] = [];
    const code = await kickMain(hostOf(root), {
      now: 0,
      clock: () => 1,
      leasePort: LEASED,
      heartbeat: () => async () => undefined,
      ticket: ticketPortsOf({
        createLedger: async (input) => {
          titles.push(input.title);

          return { id: "t-1" };
        },
      }),
      env: { PASEO_AGENT_ID: "agent-1" },
      emit: (_root, line) => lines.push(line),
    });

    expect(code).toBe(1);
    expect(titles).toHaveLength(1);
    expect(lines.some((line) => line.includes("看护者未完成"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("配置读不到且 HEAD 读不到：只留痕，不建半截单", async () => {
    const root = tempRoot();
    const lines: string[] = [];
    let opened = 0;
    const code = await kickMain(
      hostOf(root, { git: { ...hostOf(root).git, head: () => "" } }),
      {
        now: 0,
        clock: () => 1,
        leasePort: LEASED,
        heartbeat: () => async () => undefined,
        ticket: ticketPortsOf({
          createLedger: async () => {
            opened += 1;

            return { id: "t-1" };
          },
        }),
        env: {},
        emit: (_root, line) => lines.push(line),
      },
    );

    expect(code).toBe(1);
    expect(opened).toBe(0);
    expect(lines.some((line) => line.includes("读不到 HEAD"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("没给 emit：默认走宿主的日路口子", async () => {
    const root = tempRoot();
    const emitted: string[] = [];
    const code = await kickMain(
      hostOf(root, {
        log: {
          emit: (_proc, event) => {
            const data = event["data"] as { readonly line?: string } | undefined;
            emitted.push(data?.line ?? "");
          },
        },
      }),
      {
        leasePort: LEASED,
        heartbeat: () => async () => undefined,
        now: 0,
        env: {},
        // 开单口子不注入：缺省实现只落日志（`paseo send` 只在 `cli` 显式传 `ticketPorts` 时发生）。
      },
    );

    expect(code).toBe(1);
    expect(emitted.some((line) => line.includes("看护者启动"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("defaultRoot：调用方的 cwd", () => {
    expect(defaultRoot()).toBe(resolve(process.cwd()));
  });

  test("缺注入开单口：不起子进程、不写 spec，台账照问一次", async () => {
    const root = tempRoot();
    writeFileSync(
      join(root, "stryker.conf.json"),
      JSON.stringify({ thresholds: { break: 85 }, mutate: ["core/**/*.ts"] }),
    );

    // 注入一个「paseo」：真起子进程就会往计数文件写一行，计数为 0 就证明没 spawn。
    const bin = join(root, "bin");
    const calls = join(root, "paseo-calls.log");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "paseo"), `#!/bin/sh\necho "$@" >> ${calls}\nexit 0\n`);
    chmodSync(join(bin, "paseo"), 0o755);

    // 先在 `docs/specs` 里放一个哨兵目录：快照就不是永空的 `[]`，「多写了一份」才能被比出来。
    mkdirSync(join(root, "docs", "specs", "sentinel"), { recursive: true });
    const before = specDirsOf(root);
    const originalPath = process.env["PATH"];

    try {
      process.env["PATH"] = `${bin}:${originalPath ?? ""}`;
      // 不传 ticket：走缺省的「只落日志」口子。
      const code = await kickMain(
        hostOf(root, {
          kv: kvOf({ read: async () => ({ ok: true, value: OTHER }) }),
          git: { ...hostOf(root).git, changedFiles: () => ["core/a.ts"] },
        }),
        {
          now: 0,
          clock: () => 1,
          leasePort: LEASED,
          heartbeat: () => async () => undefined,
          // agentId 在：通知本该发生的那条路上也只能落日志。
          env: { PASEO_AGENT_ID: "agent-1" },
          emit: () => undefined,
          mutate: () => outcomeOf(),
        },
      );

      expect(code).toBe(1);
      // (a) 一个子进程都没起。
      expect(existsSync(calls)).toBe(false);
      // (b) 没有写 spec：仓库里没有 docs（哨兵是开跑前自己放的），spec 目录清单也没多一份。
      expect(specDirsOf(root)).toStrictEqual(before);

      // (c) 开单分支真的跑过：去重与建条目各问一次（不是静默跳过）。
      // 台账先行：台账没成时写文件那一步根本不走，所以「spec 与 tasks」一次都没有。
      const log = readFileSync(join(root, ".git", "mutate-cache", "kick.log"), "utf8");
      const times = (needle: string): number => log.split(needle).length - 1;

      expect(times("开单口未注入：去重键")).toBe(1);
      expect(times("开单口未注入：spec 与 tasks")).toBe(0);
      expect(times("开单口未注入：台账条目没建")).toBe(1);
      expect(log).toContain("开单未完成（ledger）：开单口未注入：没有外发");
    } finally {
      process.env["PATH"] = originalPath;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("缺注入口子走到通知那一步：也只在 kick.log 落一行", async () => {
    const root = tempRoot();
    const bin = join(root, "bin");
    const calls = join(root, "paseo-calls.log");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "paseo"), `#!/bin/sh\necho "$@" >> ${calls}\nexit 0\n`);
    chmodSync(join(bin, "paseo"), 0o755);

    const lines: string[] = [];
    // 只把「建台账」换回成功：让 `openTicket` 真的走到 notify 那一步。
    const ticket = {
      ...logOnlyTicketPorts((line) => lines.push(line)),
      createLedger: async () => ({ id: "t-1" }),
    };
    const originalPath = process.env["PATH"];

    try {
      process.env["PATH"] = `${bin}:${originalPath ?? ""}`;
      await watch({
        round: async () => roundOutcomeOf(roundOf()),
        headNow: () => HEAD,
        clock: () => 0,
        note: (line) => lines.push(line),
        cacheDir: join(root, "cache"),
        logPath: join(root, "cache", "kick.log"),
        ticket,
        agentId: "agent-1",
      });

      expect(lines.filter((line) => line.includes("开单口未注入：没通知"))).toHaveLength(1);
      expect(existsSync(calls)).toBe(false);
    } finally {
      process.env["PATH"] = originalPath;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("runKick：给了 maxRounds 就按它收口（无候选不跑变异）", async () => {
    const root = tempRoot();

    try {
      const code = await runKick(
        hostOf(root, { kv: kvOf({ read: async () => ({ ok: true, value: OTHER }) }) }),
        {
          startAt: 0,
          clock: () => 1,
          config: { break: 85, mutate: ["core/**/*.ts"] },
          ticket: ticketPortsOf(),
          agentId: null,
          cacheDir: join(root, "cache"),
          logPath: join(root, "cache", "kick.log"),
          note: () => undefined,
          maxRounds: 1,
        },
      );

      expect(code).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("runKick：没注入 mutate 时走生产的 stryker 跑道", async () => {
    const root = tempRoot();
    const code = await runKick(
      hostOf(root, {
        kv: kvOf({ read: async () => ({ ok: true, value: OTHER }) }),
        git: { ...hostOf(root).git, changedFiles: () => ["core/a.ts"] },
      }),
      {
        startAt: 0,
        clock: () => 1,
        config: { break: 85, mutate: ["core/**/*.ts"] },
        ticket: ticketPortsOf(),
        agentId: null,
        cacheDir: join(root, "cache"),
        logPath: join(root, "cache", "kick.log"),
        note: () => undefined,
      },
    );

    // 临时仓没有 stryker.conf.json：生产跑道抛在装配那一步，本轮按「没跑成」收口。
    expect(code).toBe(1);
    rmSync(root, { recursive: true, force: true });
  });
});
