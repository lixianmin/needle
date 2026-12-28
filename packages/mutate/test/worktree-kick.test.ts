import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import { type Host, KvPort, LedgerPort, WorktreePort } from "../src/host.js";
import { kickMain, runKick, runRound } from "../src/kick.js";
import { leaseOwnerNow, serializeLeaseOwner } from "../src/lock.js";
import type { LeasePort } from "../src/mutate-lease.js";
import type { MutationOutcome } from "../src/run.js";
import { logOnlyTicketPorts } from "../src/tickets.js";

const PROJECT = "p-test";
const BASE_KEY = `mutation.base.${PROJECT}`;
const PENDING_KEY = `mutation.pending.${PROJECT}`;
const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const THIRD = "c".repeat(40);

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "needle-worktree-"));
}

function writeConfig(root: string): string {
  const text = JSON.stringify({ thresholds: { break: 85 }, mutate: ["core/**/*.ts"] });
  writeFileSync(join(root, "stryker.conf.json"), text);

  return text;
}

function memoryKv(initial: Readonly<Record<string, string>> = {}): {
  readonly kv: KvPort;
  readonly store: Map<string, string>;
} {
  const store = new Map(Object.entries(initial));
  const kv = new KvPort({
    baseUrl: "http://kv.test",
    setUrl: "http://kv.test/set",
    deleteUrl: "http://kv.test/del",
    readUrl: (key) => `http://kv.test/get?key=${key}`,
    read: async (key) => ({ ok: true, value: store.get(key) ?? null }),
    set: async (key, value) => {
      store.set(key, value);

      return { ok: true, value: true };
    },
    del: async (key) => ({ ok: true, value: store.delete(key) }),
  });

  return { kv, store };
}

const LEASED: LeasePort = {
  read: async () => ({ ok: true, value: null }),
  take: async () => ({ ok: true, value: true }),
  renew: async () => ({ ok: true, value: true }),
  release: async () => ({ ok: true, value: true }),
};

const BUSY: LeasePort = {
  read: async () => ({ ok: true, value: "owner" }),
  take: async () => ({ ok: true, value: false }),
  renew: async () => ({ ok: true, value: false }),
  release: async () => ({ ok: true, value: false }),
};

function outcomeOf(overrides: Partial<MutationOutcome> = {}): MutationOutcome {
  return {
    code: 0,
    scopes: [{ file: "stryker.conf.json", score: 100, breaking: 85, code: 0 }],
    tally: { killed: 1, timeout: 0, survived: 0, noCoverage: 0, runtimeError: 0, compileError: 0 },
    score: 100,
    survivedFiles: [],
    survivedLocations: {},
    survivedCounts: {},
    noCoverageFiles: [],
    reportPath: "reports/x/mutation.json",
    logPath: "reports/x/stryker.log",
    spawnError: null,
    ...overrides,
  };
}

interface HostScene {
  readonly host: Host;
  readonly added: { root: string; sha: string; tree: string }[];
  readonly removed: { root: string; path: string }[];
}

function sceneOf(
  root: string,
  options: {
    readonly kv: KvPort;
    readonly head?: () => string;
    readonly revParse?: (root: string, ref: string) => string;
    readonly changedFiles?: (root: string, base: string) => string[];
    readonly isAncestor?: (root: string, ancestor: string, descendant: string) => boolean;
    readonly addFailure?: string;
    readonly removeFailure?: string;
    readonly treeConfig?: string;
    readonly prepareTree?: (tree: string) => void;
  },
): HostScene {
  const added: { root: string; sha: string; tree: string }[] = [];
  const removed: { root: string; path: string }[] = [];
  let seq = 0;

  const host: Host = {
    root,
    kv: options.kv,
    git: {
      commonDir: () => join(root, ".git"),
      head: options.head ?? (() => HEAD),
      revParse: options.revParse ?? ((_root, ref) => ref),
      isMainWorktree: () => true,
      changedFiles: options.changedFiles ?? (() => ["core/a.ts"]),
      isAncestor: options.isAncestor ?? (() => false),
    },
    worktree: new WorktreePort({
      add: (addRoot, sha) => {
        if (options.addFailure !== undefined) {
          return { ok: false, reason: options.addFailure };
        }

        seq += 1;
        const tree = join(root, `.trees`, `tree-${String(seq)}`);
        mkdirSync(tree, { recursive: true });
        if (options.treeConfig !== undefined) {
          writeFileSync(join(tree, "stryker.conf.json"), options.treeConfig);
        }

        for (const name of readdirSync(root)) {
          if (/^stryker.*\.conf\.json$/u.test(name)) {
            copyFileSync(join(root, name), join(tree, name));
          }
        }

        added.push({ root: addRoot, sha, tree });

        return { ok: true, value: tree };
      },
      remove: (removeRoot, path) => {
        removed.push({ root: removeRoot, path });
        if (options.removeFailure !== undefined) {
          return { ok: false, reason: options.removeFailure };
        }

        rmSync(path, { recursive: true, force: true });

        return { ok: true, value: undefined };
      },
    }),
    ledger: new LedgerPort({
      project: PROJECT,
      findByDedupe: async () => ({ ok: true, value: null }),
      addTask: async () => ({ ok: true, value: "t-1" }),
      statusOf: async () => ({ ok: true, value: null }),
      appendRound: async () => ({ ok: true, value: undefined }),
    }),
    log: { emit: () => undefined },
    ...(options.prepareTree === undefined ? {} : { prepareTree: options.prepareTree }),
  };

  return { host, added, removed };
}

type KickOptionsArg = Parameters<typeof runKick>[1];

function kickOptions(
  root: string,
  overrides: Partial<KickOptionsArg> = {},
): KickOptionsArg {
  return {
    clock: () => 1,
    ticket: logOnlyTicketPorts(() => undefined),
    agentId: null,
    cacheDir: join(root, "cache"),
    logPath: join(root, "cache", "kick.log"),
    note: () => undefined,
    mutate: () => outcomeOf(),
    ...overrides,
  };
}

describe("锁忙入队", () => {
  test("锁忙：主树 HEAD 入队并退 0，不建树", async () => {
    const root = tempRoot();
    const { kv, store } = memoryKv();
    const { host, added } = sceneOf(root, { kv });

    const code = await kickMain(host, {
      now: 0,
      clock: () => 1,
      leasePort: BUSY,
      heartbeat: () => async () => undefined,
      env: {},
      emit: () => undefined,
    });

    expect(code).toBe(0);
    expect(JSON.parse(store.get(PENDING_KEY) ?? "null")).toStrictEqual([HEAD]);
    expect(added).toHaveLength(0);

    // 重复踢同一个 HEAD：去重，不再追加。
    await kickMain(host, {
      now: 0,
      clock: () => 1,
      leasePort: BUSY,
      heartbeat: () => async () => undefined,
      env: {},
      emit: () => undefined,
    });
    expect(JSON.parse(store.get(PENDING_KEY) ?? "null")).toStrictEqual([HEAD]);
    rmSync(root, { recursive: true, force: true });
  });

  test("锁忙：HEAD 已是基线 / 读不到 HEAD 都不入队", async () => {
    const root = tempRoot();
    const baseline = memoryKv({ [BASE_KEY]: HEAD });
    const same = await kickMain(sceneOf(root, { kv: baseline.kv }).host, {
      now: 0,
      clock: () => 1,
      leasePort: BUSY,
      heartbeat: () => async () => undefined,
      env: {},
      emit: () => undefined,
    });
    expect(same).toBe(0);
    expect(baseline.store.has(PENDING_KEY)).toBe(false);

    const empty = memoryKv();
    const none = await kickMain(sceneOf(root, { kv: empty.kv, head: () => "" }).host, {
      now: 0,
      clock: () => 1,
      leasePort: BUSY,
      heartbeat: () => async () => undefined,
      env: {},
      emit: () => undefined,
    });
    expect(none).toBe(0);
    expect(empty.store.has(PENDING_KEY)).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  test("锁忙：队列超上限丢最旧并记一行", async () => {
    const root = tempRoot();
    const full = Array.from({ length: 8 }, (_, index) => String(index).repeat(40));
    const { kv, store } = memoryKv({ [PENDING_KEY]: JSON.stringify(full) });
    const lines: string[] = [];

    await kickMain(sceneOf(root, { kv, head: () => HEAD }).host, {
      now: 0,
      clock: () => 1,
      leasePort: BUSY,
      heartbeat: () => async () => undefined,
      env: {},
      emit: (_root, line) => lines.push(line),
    });

    const queued = JSON.parse(store.get(PENDING_KEY) ?? "null") as string[];
    expect(queued).toHaveLength(8);
    expect(queued[0]).toBe(full[1]);
    expect(queued.at(-1)).toBe(HEAD);
    expect(lines.some((line) => line.includes("丢弃最旧的"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("拿到锁后补跑", () => {
  test("FIFO 跑完队列再跑当前 HEAD，每轮建树删树并出队", async () => {
    const root = tempRoot();
    const config = JSON.stringify({ thresholds: { break: 85 }, mutate: ["core/**/*.ts"] });
    const { kv, store } = memoryKv({
      [PENDING_KEY]: JSON.stringify([HEAD, OTHER]),
    });
    const changedRoots: string[] = [];
    const scene = sceneOf(root, {
      kv,
      head: () => THIRD,
      treeConfig: config,
      changedFiles: (treeRoot) => {
        changedRoots.push(treeRoot);

        return ["core/a.ts"];
      },
    });
    const mutateRoots: string[] = [];

    const code = await runKick(
      scene.host,
      kickOptions(root, {
        mutate: (run: { root: string }) => {
          mutateRoots.push(run.root);

          return outcomeOf();
        },
      }),
    );

    expect(code).toBe(0);
    expect(scene.added.map((item) => item.sha)).toStrictEqual([HEAD, OTHER, THIRD]);
    expect(scene.removed.map((item) => item.path)).toStrictEqual(
      scene.added.map((item) => item.tree),
    );
    expect(mutateRoots).toStrictEqual(scene.added.map((item) => item.tree));
    // 第一轮没有 base，走全量，不列改动；后两轮才用树根算 changedFiles。
    expect(changedRoots).toStrictEqual(scene.added.slice(1).map((item) => item.tree));
    expect(mutateRoots).not.toContain(root);
    expect(JSON.parse(store.get(PENDING_KEY) ?? "[]")).toStrictEqual([]);
    rmSync(root, { recursive: true, force: true });
  });

  test("当前 HEAD 已在待跑队列里：只按队列跑一遍", async () => {
    const root = tempRoot();
    const config = JSON.stringify({ thresholds: { break: 85 }, mutate: ["core/**/*.ts"] });
    const { kv } = memoryKv({ [PENDING_KEY]: JSON.stringify([OTHER, HEAD]) });
    const scene = sceneOf(root, { kv, head: () => HEAD, treeConfig: config });

    await runKick(scene.host, kickOptions(root));

    expect(scene.added.map((item) => item.sha)).toStrictEqual([OTHER, HEAD]);
    rmSync(root, { recursive: true, force: true });
  });

  test("过期 sha 丢弃：revParse 读不出来 / 已被基线覆盖", async () => {
    const root = tempRoot();
    const config = JSON.stringify({ thresholds: { break: 85 }, mutate: ["core/**/*.ts"] });
    const dead = "e".repeat(40);
    const old = "f".repeat(40);
    const { kv, store } = memoryKv({
      [BASE_KEY]: OTHER,
      [PENDING_KEY]: JSON.stringify([dead, old, HEAD]),
    });
    const notes: string[] = [];
    const scene = sceneOf(root, {
      kv,
      head: () => HEAD,
      treeConfig: config,
      revParse: (_root, ref) => (ref === dead ? "" : ref),
      isAncestor: (_root, ancestor, descendant) => ancestor === old && descendant === OTHER,
    });

    const code = await runKick(
      scene.host,
      kickOptions(root, { note: (line: string) => notes.push(line) }),
    );

    expect(code).toBe(0);
    expect(scene.added.map((item) => item.sha)).toStrictEqual([HEAD]);
    expect(JSON.parse(store.get(PENDING_KEY) ?? "[]")).toStrictEqual([]);
    expect(notes.some((line) => line.includes("revParse 读不出来"))).toBe(true);
    expect(notes.some((line) => line.includes("已被基线"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("跑动期间新入队的 sha 也会补跑直到队列清空", async () => {
    const root = tempRoot();
    const config = JSON.stringify({ thresholds: { break: 85 }, mutate: ["core/**/*.ts"] });
    const { kv, store } = memoryKv({ [BASE_KEY]: OTHER });
    const scene = sceneOf(root, { kv, head: () => HEAD, treeConfig: config });

    await runKick(
      scene.host,
      kickOptions(root, {
        mutate: () => {
          if (!store.has("seen-once")) {
            store.set("seen-once", "1");
            store.set(PENDING_KEY, JSON.stringify([OTHER]));
          }

          return outcomeOf();
        },
      }),
    );

    expect(scene.added.map((item) => item.sha)).toStrictEqual([HEAD, OTHER]);
    expect(JSON.parse(store.get(PENDING_KEY) ?? "[]")).toStrictEqual([]);
    rmSync(root, { recursive: true, force: true });
  });

  test("主树跑动期间前进：只跑已固定的 sha，不续跑", async () => {
    const root = tempRoot();
    const config = JSON.stringify({ thresholds: { break: 85 }, mutate: ["core/**/*.ts"] });
    const { kv, store } = memoryKv({ [BASE_KEY]: OTHER });
    let current = HEAD;
    const scene = sceneOf(root, { kv, head: () => current, treeConfig: config });
    let calls = 0;

    const code = await runKick(
      scene.host,
      kickOptions(root, {
        mutate: () => {
          calls += 1;
          current = OTHER;

          return outcomeOf();
        },
      }),
    );

    expect(code).toBe(0);
    expect(calls).toBe(1);
    expect(scene.added.map((item) => item.sha)).toStrictEqual([HEAD]);
    expect(store.get(BASE_KEY)).toBe(HEAD);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("runRound 的固定 sha 与变异树", () => {
  test("通过才写 base，且写的是本轮固定 sha（不是主树当前 HEAD）", async () => {
    const root = tempRoot();
    const passedKv = memoryKv({ [BASE_KEY]: OTHER });
    const passed = sceneOf(root, { kv: passedKv.kv, head: () => THIRD });
    const ok = await runRound({
      host: passed.host,
      sha: HEAD,
      startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      patterns: ["core/**/*.ts"],
      breaking: 85,
      mutate: () => outcomeOf({ code: 0 }),
      note: () => undefined,
    });

    expect(ok.verdict).toBe("passed");
    expect(ok.pushed).toBe(true);
    expect(passedKv.store.get(BASE_KEY)).toBe(HEAD);

    const failedKv = memoryKv({ [BASE_KEY]: OTHER });
    const failed = sceneOf(root, { kv: failedKv.kv, head: () => THIRD });
    const ng = await runRound({
      host: failed.host,
      sha: HEAD,
      startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      patterns: ["core/**/*.ts"],
      breaking: 85,
      mutate: () => outcomeOf({ code: 1 }),
      note: () => undefined,
    });

    expect(ng.verdict).toBe("failed");
    expect(failedKv.store.get(BASE_KEY)).toBe(OTHER);
    rmSync(root, { recursive: true, force: true });
  });

  test("无候选通过：同样按固定 sha 推基线", async () => {
    const root = tempRoot();
    const { kv, store } = memoryKv({ [BASE_KEY]: OTHER });
    const scene = sceneOf(root, { kv, head: () => THIRD, changedFiles: () => [] });

    const outcome = await runRound({
      host: scene.host,
      sha: HEAD,
      startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      patterns: ["core/**/*.ts"],
      breaking: 85,
      mutate: () => {
        throw new Error("不该跑变异");
      },
      note: () => undefined,
    });

    expect(outcome.verdict).toBe("passed");
    expect(store.get(BASE_KEY)).toBe(HEAD);
    expect(scene.removed.map((item) => item.path)).toStrictEqual(
      scene.added.map((item) => item.tree),
    );
    rmSync(root, { recursive: true, force: true });
  });

  test("跑失败也必调 remove；prepareTree / changedFiles / mutate 都吃变异树；报告缓存落主仓", async () => {
    const root = tempRoot();
    const { kv } = memoryKv({ [BASE_KEY]: OTHER });
    let prepared = "";
    let changed = "";
    let mutated = "";
    const notes: string[] = [];
    const scene = sceneOf(root, {
      kv,
      prepareTree: (tree) => {
        prepared = tree;
      },
      changedFiles: (tree) => {
        changed = tree;

        return ["core/a.ts"];
      },
    });

    const outcome = await runRound({
      host: scene.host,
      sha: HEAD,
      startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      patterns: ["core/**/*.ts"],
      breaking: 85,
      note: (line) => notes.push(line),
      clock: () => 1,
      mutate: (run) => {
        mutated = run.root;
        expect(run.reportDir).toBe(
          join(root, "reports", "2026-11-24T11-30-00"),
        );
        writeFileSync(join(run.root, "reports", "stryker-incremental.test.json"), "{}");
        mkdirSync(join(run.root, "reports", "mutation"), { recursive: true });
        writeFileSync(join(run.root, "reports", "mutation", "artifact.html"), "html");
        throw new Error("炸了");
      },
    });

    const tree = scene.added[0]?.tree ?? "";
    expect(outcome.verdict).toBe("error");
    expect(outcome.facts.error).toContain("炸了");
    expect(prepared).toBe(tree);
    expect(changed).toBe(tree);
    expect(mutated).toBe(tree);
    expect(scene.removed.map((item) => item.path)).toStrictEqual([tree]);
    expect(existsSync(join(root, "reports", "stryker-incremental.test.json"))).toBe(true);
    expect(existsSync(join(root, "reports", "mutation", "artifact.html"))).toBe(true);
    expect(readFileSync(join(root, "reports", "mutation", "artifact.html"), "utf8")).toBe("html");
    expect(notes.some((line) => line.includes("本轮没跑成：炸了"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("删树失败只留一行日志；建树失败直接按没跑成收口且不删树", async () => {
    const root = tempRoot();
    const removeFailKv = memoryKv({ [BASE_KEY]: OTHER });
    const removeFail = sceneOf(root, { kv: removeFailKv.kv, removeFailure: "树被锁住" });
    const notes: string[] = [];
    const outcome = await runRound({
      host: removeFail.host,
      sha: HEAD,
      startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      patterns: ["core/**/*.ts"],
      breaking: 85,
      mutate: () => outcomeOf({ code: 0 }),
      note: (line) => notes.push(line),
    });

    expect(outcome.verdict).toBe("passed");
    expect(notes.some((line) => line.includes("删不掉变异树"))).toBe(true);

    const addFailKv = memoryKv({ [BASE_KEY]: OTHER });
    const addFail = sceneOf(root, { kv: addFailKv.kv, addFailure: "目录已存在" });
    let ran = false;
    const broken = await runRound({
      host: addFail.host,
      sha: HEAD,
      startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      patterns: ["core/**/*.ts"],
      breaking: 85,
      mutate: () => {
        ran = true;

        return outcomeOf();
      },
      note: () => undefined,
    });

    expect(ran).toBe(false);
    expect(broken.verdict).toBe("error");
    expect(broken.facts.error).toContain("建树失败：目录已存在");
    expect(addFail.removed).toStrictEqual([]);
    expect(addFailKv.store.get(BASE_KEY)).toBe(OTHER);
    rmSync(root, { recursive: true, force: true });
  });

  test("配置从变异树读：主树没有配置也能跑；树里配置坏掉按没跑成收口", async () => {
    const root = tempRoot();
    const goodKv = memoryKv({ [BASE_KEY]: OTHER });
    const good = sceneOf(root, {
      kv: goodKv.kv,
      treeConfig: JSON.stringify({ thresholds: { break: 85 }, mutate: ["core/**/*.ts"] }),
    });
    let seenOnly: string | undefined;
    const ok = await runRound({
      host: good.host,
      sha: HEAD,
      startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      mutate: (run) => {
        seenOnly = run.only;

        return outcomeOf();
      },
      note: () => undefined,
    });

    expect(ok.verdict).toBe("passed");
    expect(seenOnly).toBe("core/a.ts");
    expect(good.removed.map((item) => item.path)).toStrictEqual([good.added[0]?.tree ?? ""]);

    const badKv = memoryKv({ [BASE_KEY]: OTHER });
    const bad = sceneOf(root, { kv: badKv.kv });
    const notes: string[] = [];
    const failed = await runRound({
      host: bad.host,
      sha: HEAD,
      startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      mutate: () => outcomeOf(),
      note: (line) => notes.push(line),
    });

    expect(failed.verdict).toBe("error");
    expect(notes.some((line) => line.includes("本轮没跑成"))).toBe(true);
    expect(bad.removed.map((item) => item.path)).toStrictEqual([bad.added[0]?.tree ?? ""]);
    expect(badKv.store.get(BASE_KEY)).toBe(OTHER);
    rmSync(root, { recursive: true, force: true });
  });

  test("没给 sha：读主树 HEAD；读不到 HEAD 报错且不建树", async () => {
    const root = tempRoot();
    const { kv } = memoryKv();
    const scene = sceneOf(root, { kv, head: () => "", changedFiles: () => [] });
    const notes: string[] = [];
    const outcome = await runRound({
      host: scene.host,
      startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      patterns: ["core/**/*.ts"],
      breaking: 85,
      mutate: () => outcomeOf(),
      note: (line) => notes.push(line),
    });

    expect(outcome.verdict).toBe("error");
    expect(outcome.facts.head).toBe("");
    expect(scene.added).toStrictEqual([]);
    expect(notes.some((line) => line.includes("读不到 HEAD"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("假变异树等于主树时不动 reports 目录", async () => {
    const root = tempRoot();
    const { kv } = memoryKv({ [BASE_KEY]: OTHER });
    const scene = sceneOf(root, { kv });
    const sameTree = new WorktreePort({
      add: () => ({ ok: true, value: root }),
      remove: () => ({ ok: true, value: undefined }),
    });
    let mutatedRoot = "";
    const outcome = await runRound({
      host: { ...scene.host, worktree: sameTree },
      sha: HEAD,
      startAt: Date.UTC(2026, 10, 24, 3, 30, 0),
      cacheDir: join(root, "cache"),
      logPath: join(root, "cache", "kick.log"),
      patterns: ["core/**/*.ts"],
      breaking: 85,
      mutate: (run) => {
        mutatedRoot = run.root;

        return outcomeOf();
      },
      note: () => undefined,
    });

    expect(outcome.verdict).toBe("passed");
    expect(mutatedRoot).toBe(root);
    expect(existsSync(join(root, "reports"))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  test("kickMain：调度层抛异常也按没跑成开单并释放锁", async () => {
    const root = tempRoot();
    const { kv } = memoryKv();
    let heads = 0;
    const scene = sceneOf(root, {
      kv,
      head: () => {
        heads += 1;
        if (heads === 1) {
          throw new Error("head 炸了");
        }

        return HEAD;
      },
    });
    const mine = serializeLeaseOwner(leaseOwnerNow(process.pid, 0));
    let reads = 0;
    let released = 0;
    const titles: string[] = [];
    const code = await kickMain(scene.host, {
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
      env: {},
      emit: () => undefined,
      ticket: {
        ...logOnlyTicketPorts(() => undefined),
        createLedger: async (input) => {
          titles.push(input.title);

          return { id: "t-1" };
        },
      },
    });

    expect(code).toBe(1);
    expect(titles).toHaveLength(1);
    expect(released).toBe(1);
    rmSync(root, { recursive: true, force: true });
  });

  test("锁忙：待跑队列写不进去只留一行，仍退 0", async () => {
    const root = tempRoot();
    const kv = new KvPort({
      baseUrl: "http://kv.test",
      setUrl: "http://kv.test/set",
      deleteUrl: "http://kv.test/del",
      readUrl: (key) => `http://kv.test/get?key=${key}`,
      read: async () => ({ ok: true, value: null }),
      set: async () => ({ ok: false, reason: "写不动" }),
      del: async () => ({ ok: true, value: true }),
    });
    const lines: string[] = [];
    const scene = sceneOf(root, { kv });

    const code = await kickMain(scene.host, {
      now: 0,
      clock: () => 1,
      leasePort: BUSY,
      heartbeat: () => async () => undefined,
      env: {},
      emit: (_root, line) => lines.push(line),
    });

    expect(code).toBe(0);
    expect(lines.some((line) => line.includes("待跑队列没写进去：写不动"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("kickMain 拿锁后：队列与当前 HEAD 合并补跑并释放锁", async () => {
    const root = tempRoot();
    writeConfig(root);
    const { kv, store } = memoryKv({
      [PENDING_KEY]: JSON.stringify([OTHER]),
      [BASE_KEY]: OTHER,
    });
    const scene = sceneOf(root, { kv, head: () => HEAD });
    let released = 0;
    const heartbeat = () => async () => undefined;
    const mine = serializeLeaseOwner(leaseOwnerNow(process.pid, 0));
    let reads = 0;
    const lease: LeasePort = {
      ...LEASED,
      read: async () => ({ ok: true, value: reads++ === 0 ? null : mine }),
      release: async () => {
        released += 1;

        return { ok: true, value: true };
      },
    };

    const code = await kickMain(scene.host, {
      now: 0,
      clock: () => 1,
      leasePort: lease,
      heartbeat,
      env: {},
      emit: () => undefined,
      ticket: logOnlyTicketPorts(() => undefined),
      mutate: () => outcomeOf(),
    });

    expect(code).toBe(0);
    expect(scene.added.map((item) => item.sha)).toStrictEqual([OTHER, HEAD]);
    expect(JSON.parse(store.get(PENDING_KEY) ?? "[]")).toStrictEqual([]);
    expect(released).toBe(1);
    expect(existsSync(join(root, ".git", "mutate-cache", "kick.log"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });
});
