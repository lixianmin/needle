/**
 * 启动前自愈的用例：三支（还原 / 无备份 / 干净树）各一条，外加接线进 `kickMain` 的一条。
 *
 * 断言的是「判定 + 覆盖」这两层；真实 stryker 产物结构在模块注释里核过，用例按同构造。
 */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, test } from "bun:test";

import { type Host, KvPort, LedgerPort, WorktreePort } from "../src/host.js";
import {
  healInplace,
  healNotices,
  isPolluted,
  nodeHealIo,
  pickLatestBackup,
  planHeal,
} from "../src/inplace-heal.js";
import { kickMain } from "../src/kick.js";
import type { LeasePort } from "../src/mutate-lease.js";
import type { MutationOutcome } from "../src/run.js";
import { logOnlyTicketPorts } from "../src/tickets.js";

/** stryker 写进变异源码的三个辅助函数前缀（后缀 `_9fa48`；拼出来避免自引用假阳性）。 */
const MARKER = ["stryMutAct", "9fa48"].join("_");
const COVER_MARKER = ["stryCov", "9fa48"].join("_");
const NAMESPACE_MARKER = ["stryNS", "9fa48"].join("_");

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "needle-heal-"));
}

function put(root: string, rel: string, text: string): void {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** 注入式 IO：写调用记下来，「干净树不许写」才有得断。 */
function recordingIo(): {
  readonly io: typeof nodeHealIo;
  readonly writes: string[];
} {
  const writes: string[] = [];

  return {
    writes,
    io: {
      ...nodeHealIo,
      writeText: (file, text) => {
        writes.push(file);
        nodeHealIo.writeText(file, text);
      },
    },
  };
}

const CLEAN = "export const answer = 42;\n";
const POLLUTED = `function ${MARKER}(id) { return false; }\n${CLEAN}`;

describe("isPolluted", () => {
  test("三个辅助函数里的任意一个都算污染（后缀不绑 stryker 版本）", () => {
    expect(isPolluted(POLLUTED)).toBe(true);
    expect(isPolluted(`function ${COVER_MARKER}() {}\n`)).toBe(true);
    expect(isPolluted(`function ${NAMESPACE_MARKER}() {}\n`)).toBe(true);
  });

  test("干净源码不算污染", () => {
    expect(isPolluted(CLEAN)).toBe(false);
  });
});

describe("pickLatestBackup", () => {
  test("只认 backup- 目录，取 mtime 最大的那份", () => {
    expect(
      pickLatestBackup([
        { name: "backup-old", mtimeMs: 1 },
        { name: "backup-new", mtimeMs: 2 },
        { name: "sandbox-x", mtimeMs: 3 },
      ]),
    ).toBe("backup-new");
  });

  test("同一 mtime：按名字降序取，结果与入参顺序无关", () => {
    const entries = [
      { name: "backup-a", mtimeMs: 5 },
      { name: "backup-b", mtimeMs: 5 },
    ];

    expect(pickLatestBackup(entries)).toBe("backup-b");
    expect(pickLatestBackup([...entries].reverse())).toBe("backup-b");
  });

  test("没有备份目录：null", () => {
    expect(pickLatestBackup([{ name: "sandbox-x", mtimeMs: 1 }])).toBeNull();
  });
});

describe("planHeal", () => {
  test("备份里有同路径 → 还原；没有 → 人工核对", () => {
    expect(
      planHeal({
        polluted: ["core/a.ts", "core/b.ts"],
        backupFiles: new Set(["core/a.ts"]),
      }),
    ).toStrictEqual({ restored: ["core/a.ts"], orphaned: ["core/b.ts"] });
  });
});

describe("healInplace", () => {
  test("污染 + 同名备份：工作树文件被备份内容覆盖", () => {
    const root = tempRoot();
    put(root, "core/a.ts", POLLUTED);
    put(root, ".stryker-tmp/backup-aaa/core/a.ts", CLEAN);

    const report = healInplace({ root });

    expect(report.restored).toStrictEqual(["core/a.ts"]);
    expect(report.orphaned).toStrictEqual([]);
    expect(readFileSync(join(root, "core/a.ts"), "utf8")).toBe(CLEAN);
    rmSync(root, { recursive: true, force: true });
  });

  test("污染但无备份：文件不动，产出「需人工核对」清单", () => {
    const root = tempRoot();
    put(root, "core/a.ts", POLLUTED);
    // 有备份目录，但缺这条路径。
    put(root, ".stryker-tmp/backup-aaa/core/other.ts", CLEAN);

    const report = healInplace({ root });

    expect(report.restored).toStrictEqual([]);
    expect(report.orphaned).toStrictEqual(["core/a.ts"]);
    expect(report.tainted).toStrictEqual([]);
    expect(readFileSync(join(root, "core/a.ts"), "utf8")).toBe(POLLUTED);
    rmSync(root, { recursive: true, force: true });
  });

  test("连 .stryker-tmp 都没有：文件不动，全部归「无备份」", () => {
    const root = tempRoot();
    put(root, "core/a.ts", POLLUTED);

    const report = healInplace({ root });

    expect(report.restored).toStrictEqual([]);
    expect(report.orphaned).toStrictEqual(["core/a.ts"]);
    expect(report.tainted).toStrictEqual([]);
    expect(readFileSync(join(root, "core/a.ts"), "utf8")).toBe(POLLUTED);
    rmSync(root, { recursive: true, force: true });
  });

  test("备份自己也带标记（上轮自愈失败后 stryker 在污染树上起的备份）：不覆盖，归人工核对", () => {
    const root = tempRoot();
    put(root, "core/a.ts", POLLUTED);
    put(root, ".stryker-tmp/backup-aaa/core/a.ts", POLLUTED);
    const { io, writes } = recordingIo();

    const report = healInplace({ root, io });

    expect(report.restored).toStrictEqual([]);
    expect(report.orphaned).toStrictEqual([]);
    expect(report.tainted).toStrictEqual(["core/a.ts"]);
    expect(writes).toStrictEqual([]);
    expect(readFileSync(join(root, "core/a.ts"), "utf8")).toBe(POLLUTED);
    rmSync(root, { recursive: true, force: true });
  });

  test("干净树 + 有备份（正常跑完没清理）：一个字节都不写", () => {
    const root = tempRoot();
    put(root, "core/a.ts", CLEAN);
    put(root, ".stryker-tmp/backup-aaa/core/a.ts", CLEAN);
    const { io, writes } = recordingIo();

    const report = healInplace({ root, io });

    expect(report.restored).toStrictEqual([]);
    expect(report.orphaned).toStrictEqual([]);
    expect(report.tainted).toStrictEqual([]);
    expect(writes).toStrictEqual([]);
    rmSync(root, { recursive: true, force: true });
  });

  test("多个备份：用最新那份还原", () => {
    const root = tempRoot();
    put(root, "core/a.ts", POLLUTED);
    put(root, ".stryker-tmp/backup-old/core/a.ts", "export const old = 1;\n");
    put(root, ".stryker-tmp/backup-new/core/a.ts", "export const fresh = 2;\n");
    const oldAt = new Date(2026, 0, 1);
    const newAt = new Date(2026, 0, 2);
    utimesSync(join(root, ".stryker-tmp/backup-old"), oldAt, oldAt);
    utimesSync(join(root, ".stryker-tmp/backup-new"), newAt, newAt);

    healInplace({ root });

    expect(readFileSync(join(root, "core/a.ts"), "utf8")).toBe("export const fresh = 2;\n");
    rmSync(root, { recursive: true, force: true });
  });
});

describe("healNotices", () => {
  test("还原支：一行带数量和前几个路径", () => {
    expect(
      healNotices({ restored: ["a.ts", "b.ts"], orphaned: [], tainted: [] }),
    ).toStrictEqual(["已还原 2 个文件（a.ts, b.ts）"]);
  });

  test("无备份支：一行列出需人工核对的路径", () => {
    expect(healNotices({ restored: [], orphaned: ["a.ts"], tainted: [] })).toStrictEqual([
      "无备份，需人工核对：a.ts",
    ]);
  });

  test("备份也污染支：单独一行，不能说成「已还原」", () => {
    expect(healNotices({ restored: [], orphaned: [], tainted: ["a.ts"] })).toStrictEqual([
      "备份亦含标记，需人工核对：a.ts",
    ]);
  });

  test("干净树：一行「无需还原」", () => {
    expect(healNotices({ restored: [], orphaned: [], tainted: [] })).toStrictEqual(["无需还原"]);
  });
});

const HEAD = "a".repeat(40);

const LEASED: LeasePort = {
  read: async () => ({ ok: true, value: null }),
  take: async () => ({ ok: true, value: true }),
  renew: async () => ({ ok: true, value: true }),
  release: async () => ({ ok: true, value: true }),
};

function hostOf(root: string): Host {
  return {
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
      add: (_root, sha) => {
        const tree = join(root, `.tree-${sha.slice(0, 12)}-${String(Date.now())}`);
        mkdirSync(tree, { recursive: true });
        for (const name of readdirSync(root)) {
          if (/^stryker.*\.conf\.json$/u.test(name)) {
            copyFileSync(join(root, name), join(tree, name));
          }
        }

        return { ok: true, value: tree };
      },
      remove: (_root, path) => {
        rmSync(path, { recursive: true, force: true });

        return { ok: true, value: undefined };
      },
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

function outcomeOf(): MutationOutcome {
  return {
    code: 0,
    scopes: [{ file: "stryker.conf.json", score: 100, breaking: 0, code: 0 }],
    tally: { killed: 1, timeout: 0, survived: 0, noCoverage: 0, runtimeError: 0, compileError: 0 },
    score: 100,
    survivedFiles: [],
    survivedLocations: {},
    survivedCounts: {},
    noCoverageFiles: [],
    reportPath: "reports/x/mutation.json",
    logPath: "reports/x/stryker.log",
    spawnError: null,
  };
}

describe("kickMain 接线", () => {
  test("跑轮之前先还原：mutate 口子看到的已是备份内容，kick.log 有还原行", async () => {
    const root = tempRoot();
    put(root, "stryker.conf.json", JSON.stringify({ mutate: ["core/**/*.ts"] }));
    put(root, "core/a.ts", POLLUTED);
    put(root, ".stryker-tmp/backup-aaa/core/a.ts", CLEAN);
    const lines: string[] = [];
    let tree = "";

    const code = await kickMain(hostOf(root), {
      now: 0,
      clock: () => 1,
      leasePort: LEASED,
      heartbeat: () => async () => undefined,
      ticket: logOnlyTicketPorts(() => undefined),
      env: {},
      emit: (_root, line) => lines.push(line),
      mutate: (run) => {
        tree = run.root;

        return outcomeOf();
      },
    });

    expect(code).toBe(0);
    expect(tree).not.toBe(root);
    expect(readFileSync(join(root, "core/a.ts"), "utf8")).toBe(CLEAN);
    expect(lines.some((line) => line === "已还原 1 个文件（core/a.ts）")).toBe(true);
    expect(readFileSync(join(root, ".git", "mutate-cache", "kick.log"), "utf8")).toContain(
      "已还原 1 个文件（core/a.ts）",
    );
    rmSync(root, { recursive: true, force: true });
  });
});
