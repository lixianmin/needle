/**
 * `scripts/eval/judge-ab.ts` 的用例：取消息、读 key、会话头、单请求计时、两侧跑一轮、按 hop 标定、
 * 开库守卫、入口装配。检索用 `:memory:` 的 FTS 库 + 假评判，与 `app/sag/search.test.ts` 同一套办法，不联网。
 */
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { nextId } from "@needle/got";
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { insertBook, insertChapters } from "../../app/dao/book.ts";
import { migrate, openDb } from "../../app/dao/db.ts";
import { queryUnits } from "../../app/dao/unit.ts";
import { syncBook } from "../../app/sag/index.ts";
import { SearchUnavailableError } from "../../app/sag/search.ts";
import type { Candidate, Judge, JudgeResult } from "@needle/ai/node";
import { FtsStore } from "@needle/ai/node";
import type { MessageReport, ScoredCandidate } from "./ab-report.ts";
import {
  buildJudges,
  calibrate,
  errorTextOf,
  hopGroupsOf,
  main,
  openExistingDb,
  openExistingStore,
  readOpencodeKey,
  recentUserMessages,
  reportOf,
  runAb,
  STORE_SCHEMA_VERSION,
  timingFetch,
} from "./judge-ab.ts";

/** 假候选：只填标定要用到的字段（id 是 scoreMap 的键，缺了就丢分）。 */
function synthCandidate(id: string): Candidate {
  return { id, documentId: `u-${id}`, content: id } as Candidate;
}

/** 两单元的书 + 一条会话 + 三条用户消息。 */
function fixture(): { db: Database; store: FtsStore; bookId: string } {
  const db = openDb(":memory:");
  migrate(db);
  const bookId = nextId();
  insertBook(db, {
    id: bookId,
    sourceKind: "md",
    sourcePath: "/tmp/上下文工程.md",
    fileHash: "hash-judge-ab",
    pageCount: 2,
    fileCount: 1,
    language: "zh-Hans",
    importedAt: "2026-12-08T00:00:00.000+08:00",
    title: "上下文工程",
  });
  const chapterIds = insertChapters(
    db,
    bookId,
    [{ title: "第一章 窗口", level: 1, startPage: 1, parent: null }],
    nextId,
  );
  insertUnitsOf(db, bookId, chapterIds[0] as string);
  db.run(
    "INSERT INTO chat (id, book_id, scope, title, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [
      "chat-1",
      bookId,
      JSON.stringify({ kind: "book" }),
      "会话",
      "key-1",
      "2026-12-08T00:00:00.000+08:00",
    ],
  );
  insertMessages(db, [
    ["m-1", "user", "上下文窗口是什么", "2026-12-08T01:00:00.000+08:00"],
    ["m-2", "user", "提示词怎么管", "2026-12-08T02:00:00.000+08:00"],
    ["m-3", "user", "窗口越大越好吗", "2026-12-08T03:00:00.000+08:00"],
    ["m-4", "assistant", "回答不是用户消息", "2026-12-08T04:00:00.000+08:00"],
  ]);

  return { db, store: new FtsStore({ path: ":memory:" }), bookId };
}

/** 两个单元：一次插完，省得多写一遍表结构。 */
function insertUnitsOf(db: Database, bookId: string, chapterId: string): void {
  const rows = [
    ["窗口越大，一次能放进的内容越多。", 1],
    ["提示词工程把提示词当代码管。", 1],
  ] as const;
  for (const [text, pageOrder] of rows) {
    db.run(
      "INSERT INTO unit (id, book_id, chapter_id, page, page_order, kind, text, source_path, line_start, line_end) VALUES (?, ?, ?, 1, ?, 'body', ?, 'a.md', 1, 1)",
      [nextId(), bookId, chapterId, pageOrder, text],
    );
  }
}

/** 批量插入 chat_message：列顺序固定，省得每行写一遍 SQL。 */
function insertMessages(
  db: Database,
  rows: readonly (readonly [string, string, string, string])[],
): void {
  for (const [id, role, body, createdAt] of rows) {
    db.run(
      "INSERT INTO chat_message (id, chat_id, role, body, citations, usage, created_at) VALUES (?, 'chat-1', ?, ?, '[]', '{}', ?)",
      [id, role, body, createdAt],
    );
  }
}

/** 假评判：按正文关键词给分，不联网。 */
function keywordJudge(hit: string, high: number, low: number): Judge {
  return {
    judge(_query: string, candidates: readonly Candidate[]): Promise<JudgeResult> {
      return Promise.resolve({
        candidates: candidates.map((candidate) => ({
          ...candidate,
          score: candidate.content.includes(hit) ? high : low,
        })),
        skipped: [],
      });
    },
  };
}

/** 一条固定的对比行：断言不依赖检索。 */
function fixedReport(): MessageReport {
  return {
    message: { id: "m-1", chatId: "chat-1", bookId: "b-1", text: "问题" },
    kev: {
      durationMs: 1234,
      error: null,
      hits: ["a"],
      scored: [
        {
          id: "c1",
          score: 0.6,
          candidate: synthCandidate("c1"),
          evidence: [],
          hop: 0,
        },
        {
          id: "c2",
          score: 0.4,
          candidate: synthCandidate("c2"),
          evidence: [synthCandidate("e1")],
          hop: 1,
        },
      ],
    },
    jev: { durationMs: 391, error: null, hits: ["a"], scored: [] },
    overlap: 1,
  };
}

let env: { db: Database; store: FtsStore; bookId: string };

beforeEach(async () => {
  env = fixture();
  await syncBook(env.store, env.db, env.bookId);
});

afterEach(() => {
  env.db.close();
  env.store.close();
});

describe("recentUserMessages", () => {
  test("只取用户消息，按时间倒序，limit 生效", () => {
    const messages = recentUserMessages(env.db, 2);

    expect(messages.map((message) => message.id)).toStrictEqual(["m-3", "m-2"]);
    expect(messages[0]?.bookId).toBe(env.bookId);
    expect(messages[0]?.chatId).toBe("chat-1");
  });

  test("库里不足 limit 条时返回实际条数", () => {
    expect(recentUserMessages(env.db, 20)).toHaveLength(3);
  });
});

describe("readOpencodeKey", () => {
  test("读 opencode-go.key", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "judge-ab-")), "auth.json");
    await Bun.write(path, JSON.stringify({ "opencode-go": { key: " sk-abc " } }));

    expect(await readOpencodeKey(path)).toBe("sk-abc");
  });

  test("文件不在也报同一句话（不让 ENOENT 冒出去）", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "judge-ab-")), "nope.json");

    await expect(readOpencodeKey(path)).rejects.toThrow("没有 opencode-go.key");
  });

  test("缺段、空 key、非字符串都报错（不拿空 key 去打接口）", async () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-ab-"));
    for (const body of [{}, { "opencode-go": { key: "  " } }, { "opencode-go": { key: 7 } }]) {
      const path = join(dir, `${String(Math.random())}.json`);
      await Bun.write(path, JSON.stringify(body));

      await expect(readOpencodeKey(path)).rejects.toThrow("没有 opencode-go.key");
    }
  });
});

describe("timingFetch", () => {
  test("成功与失败都计时，并记 ok", async () => {
    const sink: { durationMs: number; ok: boolean }[] = [];
    const okFetch = (() => Promise.resolve(new Response("{}"))) as unknown as typeof fetch;
    const badFetch = (() => Promise.reject(new Error("超时"))) as unknown as typeof fetch;

    const first = timingFetch(sink, okFetch);
    const second = timingFetch(sink, badFetch);
    await first("https://x/v1");
    await expect(second("https://x/v1")).rejects.toThrow("超时");

    expect(sink).toHaveLength(2);
    expect(sink.map((timing) => timing.ok)).toStrictEqual([true, false]);
    expect(sink.every((timing) => timing.durationMs >= 0)).toBe(true);
  });
});

describe("errorTextOf", () => {
  test("拆出 SearchUnavailableError 的真原因", () => {
    expect(errorTextOf(new SearchUnavailableError(new Error("超时 3000ms")))).toBe("超时 3000ms");
    expect(errorTextOf(new Error("直接失败"))).toBe("直接失败");
    expect(errorTextOf("字符串原因")).toBe("字符串原因");
  });
});

describe("开库守卫：只开既有的库，不新建", () => {
  test("主库文件不存在就抛错", () => {
    const missing = join(mkdtempSync(join(tmpdir(), "judge-ab-")), "nope.db");

    expect(() => openExistingDb(missing)).toThrow("库不存在");
  });

  test("主库以 query_only 打开：写入被拒", () => {
    const path = join(mkdtempSync(join(tmpdir(), "judge-ab-")), "ok.db");
    const seed = openDb(path);
    migrate(seed);
    seed.close();

    const db = openExistingDb(path);
    try {
      expect(() => db.run("CREATE TABLE 不该有的表 (x INTEGER)")).toThrow();
    } finally {
      db.close();
    }
  });

  test("索引库文件不存在就抛错；存在就打开", () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-ab-"));
    const missing = join(dir, "nope.db");
    expect(() => openExistingStore(missing)).toThrow("索引库不存在");

    const path = join(dir, "rag.db");
    new FtsStore({ path }).close();
    const store = openExistingStore(path);
    try {
      expect(store.chunkIdsOf([])).toStrictEqual(new Set());
    } finally {
      store.close();
    }
  });

  test("索引库 schema 版本不符：两个方向都报错退出、都不清表", () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-ab-"));
    /** 建一个带一条文档的索引库，再把 `user_version` 改成指定版本。 */
    const seeded = (name: string, version: number): string => {
      const path = join(dir, name);
      const seed = new FtsStore({ path });
      seed.writeBatch(
        seed.prepareBatch([{ docKey: "keep", title: "Keep", chunks: [{ body: "keep" }] }]),
        {
          bookKey: "b-1",
          signature: "sig-1",
          totalUnits: 1,
          doneUnits: 1,
          status: "done",
          updatedAt: "2026-12-08T00:00:00.000+08:00",
        },
      );
      seed.close();

      const db = new Database(path, { create: false });
      db.exec(`PRAGMA user_version = ${String(version)}`);
      db.close();

      return path;
    };

    const docCountOf = (path: string): number => {
      const db = new Database(path, { create: false });
      try {
        const row = db.query("SELECT COUNT(*) AS n FROM documents").get() as { n: number };

        return row.n;
      } finally {
        db.close();
      }
    };

    // 库比代码旧：打开它会被 `openSchema` 清表重建，所以这里拦下
    const older = seeded("old.db", STORE_SCHEMA_VERSION - 1);
    expect(() => openExistingStore(older)).toThrow("索引库 schema 版本");
    expect(() => openExistingStore(older)).toThrow("打开它会把旧表清掉重建");

    // 库比代码新：打开它会直接抛错，文案指路升级代码
    const newer = seeded("new.db", STORE_SCHEMA_VERSION + 1);
    expect(() => openExistingStore(newer)).toThrow("索引库 schema 版本");
    expect(() => openExistingStore(newer)).toThrow("库比代码新，打开它会直接抛错");

    // 两个方向都没清表：数据还在
    expect([docCountOf(older), docCountOf(newer)]).toStrictEqual([1, 1]);
  });
});

describe("buildJudges", () => {
  test("缺 siliconflow key 时 kev 为 null，两侧的计时桶都是空数组", () => {
    const bundle = buildJudges({ kevApiKey: "  ", jevApiKey: "sk-jev" });

    expect(bundle.kev).toBeNull();
    expect(bundle.kevTimings).toStrictEqual([]);
    expect(bundle.jevTimings).toStrictEqual([]);
    expect(bundle.jev).toBeDefined();
  });

  test("两把 key 齐了就有 kev（生产装配，候选上限照配置）", () => {
    const bundle = buildJudges({ kevApiKey: "sk-kev", jevApiKey: "sk-jev" });

    expect(bundle.kev?.kind).toBe("systemone");
    expect(bundle.kev?.candidateK).toBe(24);
  });
});

describe("runAb", () => {
  test("两侧各跑一次，记录命中、证据分与重合", async () => {
    const reports = await runAb(recentUserMessages(env.db, 2), {
      store: env.store,
      judges: {
        kev: keywordJudge("窗口", 0.9, 0.1),
        jev: keywordJudge("提示词", 0.9, 0.1),
      },
      // 一轮只留 1 条：候选池里只有同一段；扩展轮按 sag-wiki 口径只收含扩展词的段，
      // 本例扩展词全在种子正文里、另一段只在标题里命中 query，hop 1 召回为空直接收束，
      // 所以两侧命中同一段：重合是 1，scored 全在 hop 0。
      candidateK: 1,
      unitsOf: () => queryUnits(env.db, { bookId: env.bookId }),
    });

    expect(reports).toHaveLength(2);
    const first = reports[0] as MessageReport;
    expect(first.message.id).toBe("m-3");
    expect(first.kev.error).toBeNull();
    expect(first.jev.error).toBeNull();
    expect(first.kev.durationMs).toBeGreaterThanOrEqual(0);
    expect(first.kev.hits).toHaveLength(1);
    expect(first.jev.hits).toHaveLength(1);
    expect(first.overlap).toBe(1);
    expect(first.kev.hits).toStrictEqual(first.jev.hits);
    expect(first.kev.scored.length).toBeGreaterThan(0);
    // 扩展轮召回为空后收束：两侧都只发了 hop 0 那一次评判
    expect(new Set(first.kev.scored.map((entry) => entry.hop))).toStrictEqual(new Set([0]));
  });

  test("一侧失败：记原因，hits 为空", async () => {
    const failing: Judge = {
      judge(): Promise<JudgeResult> {
        return Promise.reject(new Error("systemone 请求失败：超时"));
      },
    };
    const reports = await runAb(recentUserMessages(env.db, 1), {
      store: env.store,
      judges: { kev: failing, jev: keywordJudge("窗口", 0.9, 0.1) },
      candidateK: 10,
      unitsOf: () => queryUnits(env.db, { bookId: env.bookId }),
    });

    expect(reports[0]?.kev.error).toBe("systemone 请求失败：超时");
    expect(reports[0]?.kev.hits).toStrictEqual([]);
    expect(reports[0]?.overlap).toBe(0);
  });
});

describe("hopGroupsOf", () => {
  test("同一 hop 的候选归一组，evidence 取那一轮的", () => {
    const groups = hopGroupsOf(fixedReport().kev.scored);

    expect(groups.map((group) => group.entries.map((entry) => entry.id))).toStrictEqual([
      ["c1"],
      ["c2"],
    ]);
    expect(groups.map((group) => group.evidence.map((entry) => entry.id))).toStrictEqual([
      [],
      ["e1"],
    ]);
  });
});

describe("calibrate", () => {
  test("按 hop 分组重判，每批带那一轮的同一份 evidence", async () => {
    const seen: { query: string; evidence: readonly string[] }[] = [];
    const judge: Judge = {
      judge(query: string, candidates: readonly Candidate[], evidence: readonly Candidate[]) {
        seen.push({ query, evidence: evidence.map((entry) => entry.id) });

        return Promise.resolve({
          candidates: candidates.map((candidate) => ({ ...candidate, score: 0.25 })),
          skipped: [],
        });
      },
    };
    const samples = await calibrate(judge, [fixedReport()]);

    expect(seen).toStrictEqual([
      { query: "问题", evidence: [] },
      { query: "问题", evidence: ["e1"] },
    ]);
    expect(samples).toStrictEqual([
      { kevScore: 0.6, jevScore: 0.25 },
      { kevScore: 0.4, jevScore: 0.25 },
    ]);
  });

  test(" hop 0 与 hop 1 的 evidence 不串（同一 hop 的候选共用那份 evidence）", async () => {
    const evidences: (readonly string[])[] = [];
    const judge: Judge = {
      judge(_query: string, candidates: readonly Candidate[], evidence: readonly Candidate[]) {
        evidences.push(evidence.map((entry) => entry.id));

        return Promise.resolve({
          candidates: candidates.map((candidate) => ({ ...candidate, score: 0.3 })),
          skipped: [],
        });
      },
    };
    const report = fixedReport();
    // 真实检索里同一 hop 的所有候选共用一份 evidence，所以这里两条 hop 1 候选都用 [e1, e2]
    const withEvidence = [synthCandidate("e1"), synthCandidate("e2")];
    const hopOne: ScoredCandidate[] = [
      { ...(report.kev.scored[1] as ScoredCandidate), evidence: withEvidence },
      {
        id: "c3",
        score: 0.8,
        candidate: synthCandidate("c3"),
        evidence: withEvidence,
        hop: 1,
      },
    ];
    await calibrate(judge, [
      {
        ...report,
        kev: { ...report.kev, scored: [report.kev.scored[0] as ScoredCandidate, ...hopOne] },
      },
    ]);

    expect(evidences).toStrictEqual([[], ["e1", "e2"]]);
  });
});

describe("reportOf", () => {
  test("拼出表格 + 汇总 + 单请求三段", async () => {
    const text = await reportOf({
      db: env.db,
      store: env.store,
      messages: recentUserMessages(env.db, 1),
      candidateK: 2,
      judges: { kev: keywordJudge("窗口", 0.9, 0.1), jev: keywordJudge("窗口", 0.8, 0.1) },
      kevTimings: [{ durationMs: 900, ok: true }],
      jevTimings: [{ durationMs: 100, ok: true }],
    });

    expect(text).toContain(" # ms_kev ms_jev h_kev h_jev ev_kev ev_jev ev@thr top8 q err");
    expect(text).toContain("单请求 Kev-4b: 1 次请求");
    expect(text).toContain("单请求 jev   : 1 次请求");
    expect(text).toContain("标定样本");
  });
});

describe("main", () => {
  /** 入口依赖盒：库与索引都指向内存夹具，配置与 key 全用假值。 */
  function depsOf(overrides: Partial<Parameters<typeof main>[0]> = {}) {
    const written: string[] = [];
    const errors: string[] = [];
    const config: Record<string, string> = {
      "db.path": "/tmp/ab.db",
      "sag.db_path": "/tmp/ab-rag.db",
      "siliconflow.api_key": "sk-kev",
    };

    return {
      written,
      errors,
      deps: {
        write: (text: string) => {
          written.push(text);
        },
        writeError: (text: string) => {
          errors.push(text);
        },
        readConfig: (key: string, fallback: string) => config[key] ?? fallback,
        readJevKey: () => Promise.resolve("sk-jev"),
        judgesOf: () => ({
          kev: { kind: "systemone" as const, judge: keywordJudge("窗口", 0.9, 0.1), candidateK: 2 },
          jev: keywordJudge("窗口", 0.8, 0.1),
          kevTimings: [],
          jevTimings: [],
        }),
        openDb: () => env.db,
        openStore: () => env.store,
        ...overrides,
      },
    };
  }

  test("正常一轮：打印库信息与三段报告，退出码 0", async () => {
    const { written, deps } = depsOf();
    const code = await main(deps);

    expect(code).toBe(0);
    expect(written[0]).toContain("库 /tmp/ab.db：3 条用户消息，最长 8 字");
    expect(written[1]).toContain("# ms_kev");
  });

  test("缺 siliconflow key：报错退出 1，不碰库", async () => {
    let opened = 0;
    const { deps, errors } = depsOf({
      judgesOf: () => ({
        kev: null,
        jev: keywordJudge("窗口", 0.9, 0.1),
        kevTimings: [],
        jevTimings: [],
      }),
      openDb: () => {
        opened += 1;

        return env.db;
      },
    });

    expect(await main(deps)).toBe(1);
    expect(opened).toBe(0);
    expect(errors[0]).toContain("缺 siliconflow.api_key");
  });

  test("两把 key 都缺：先报 siliconflow，不碰 jev 的 key 文件", async () => {
    let readJev = 0;
    const { deps, errors } = depsOf({
      readConfig: (key: string, fallback: string) =>
        key === "siliconflow.api_key" ? "" : fallback,
      readJevKey: () => {
        readJev += 1;

        return Promise.reject(new Error("没有 opencode-go.key：/tmp/x/auth.json"));
      },
    });

    expect(await main(deps)).toBe(1);
    expect(readJev).toBe(0);
    expect(errors[0]).toContain("缺 siliconflow.api_key");
    expect(errors[0]).not.toContain("opencode-go.key");
  });

  test("siliconflow key 有了才查 jev 的 key：缺它时报 opencode 那一段", async () => {
    const { deps, errors } = depsOf({
      readJevKey: () => Promise.reject(new Error("没有 opencode-go.key：/tmp/x/auth.json")),
    });

    expect(await main(deps)).toBe(1);
    expect(errors[0]).toContain("没有 opencode-go.key");
  });

  test("库不存在：把守卫的原话打出来，退出码 1", async () => {
    const { deps, errors } = depsOf({
      openDb: () => {
        throw new Error("库不存在：/tmp/ab.db（本脚本不新建库）");
      },
    });

    expect(await main(deps)).toBe(1);
    expect(errors[0]).toContain("库不存在：/tmp/ab.db");
  });

  test("库里没有用户消息：打印 0 条并退出 0，不跑检索", async () => {
    const empty = openDb(":memory:");
    migrate(empty);
    try {
      const { deps, written } = depsOf({ openDb: () => empty });

      expect(await main(deps)).toBe(0);
      expect(written).toStrictEqual(["库 /tmp/ab.db：0 条用户消息，最长 0 字\n"]);
    } finally {
      empty.close();
    }
  });

  test("当命令行跑：没有 auth.json 时退出码非 0，stderr 说缺 opencode-go.key", async () => {
    const home = mkdtempSync(join(tmpdir(), "judge-ab-home-"));
    // 钉死配置侧：cwd 指向只带 `siliconflow.api_key` 的临时配置目录，于是本机有没有
    // `res/config/secrets.local.yml` 都走到读 auth.json 那一步，断言只剩一侧
    const root = mkdtempSync(join(tmpdir(), "judge-ab-cwd-"));
    mkdirSync(join(root, "res", "config"), { recursive: true });
    await Bun.write(
      join(root, "res", "config", "app_dev.yml"),
      "auth:\n  secret: test-secret\nserver:\n  web_port: 1\nsiliconflow:\n  api_key: sk-pinned\n",
    );
    const proc = Bun.spawnSync(["bun", "run", join(process.cwd(), "scripts/eval/judge-ab.ts")], {
      cwd: root,
      env: { ...process.env, HOME: home, ENV: "dev" },
      stderr: "pipe",
      stdout: "pipe",
    });

    expect(proc.exitCode).toBe(1);
    expect(proc.stderr.toString()).toContain("没有 opencode-go.key");
  });
});
