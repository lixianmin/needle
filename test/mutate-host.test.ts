import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  eventLog,
  foremanUrlOf,
  gitPort,
  kvPort,
  ledgerPort,
  makeHost,
  prepareExampleDeps,
  projectOf,
  type Fetcher,
  type GitRunner,
} from "../scripts/mutate-host.js";

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "needle-host-"));
}

/** 记下每次请求，按顺序给回执。 */
function recordingFetcher(
  replies: readonly unknown[],
  status = 200,
): { readonly fetcher: Fetcher; readonly calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  let index = 0;

  return {
    calls,
    fetcher: (url, init) => {
      calls.push({ url, ...(init === undefined ? {} : { init }) });
      const reply = replies[index] ?? {};
      index += 1;

      return Promise.resolve(new Response(JSON.stringify(reply), { status }));
    },
  };
}

describe("foremanUrlOf / projectOf", () => {
  test("配置 → 环境变量 → 缺省值；尾部斜杠去掉", () => {
    const dir = tempRoot();
    mkdirSync(join(dir, ".pi"), { recursive: true });
    writeFileSync(
      join(dir, ".pi", "orch.json"),
      JSON.stringify({ foreman: { url: "http://config.test/", project: "p-1" } }),
    );

    expect(foremanUrlOf(dir, {})).toBe("http://config.test");
    expect(projectOf(dir)).toBe("p-1");
    expect(foremanUrlOf(tempRoot(), { FOREMAN_URL: "http://env.test" })).toBe("http://env.test");
    expect(foremanUrlOf(tempRoot(), {})).toBe("http://127.0.0.1:5011");
    rmSync(dir, { recursive: true, force: true });
  });

  test("配置坏掉 / 缺字段：回落，不抛", () => {
    const dir = tempRoot();
    mkdirSync(join(dir, ".pi"), { recursive: true });
    writeFileSync(join(dir, ".pi", "orch.json"), "{ not json");

    expect(projectOf(dir)).toBe("");
    expect(foremanUrlOf(dir, { FOREMAN_URL: "http://env.test" })).toBe("http://env.test");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("kvPort", () => {
  test("读 / 写 / 删：参数进 query 或 body，回执取出 value / written / deleted", async () => {
    const { fetcher, calls } = recordingFetcher([{ value: "v" }, { written: true }, { deleted: false }]);
    const port = kvPort("http://kv.test", fetcher);

    expect(await port.read("mutation.lock")).toStrictEqual({ ok: true, value: "v" });
    expect(calls[0]?.url).toBe("http://kv.test/api/v1/kv_get?key=mutation.lock");

    expect(await port.set("k", "v2", { nx: true, ttlSeconds: 30 })).toStrictEqual({
      ok: true,
      value: true,
    });
    expect(JSON.parse(String(calls[1]?.init?.body))).toStrictEqual({
      key: "k",
      value: "v2",
      nx: true,
      ttlSeconds: 30,
    });

    expect(await port.del("k")).toStrictEqual({ ok: true, value: false });
    expect(JSON.parse(String(calls[2]?.init?.body))).toStrictEqual({ key: "k" });
  });

  test("回执里没有 value / 没回话 / 非 2xx：false 支带 URL，不抛", async () => {
    const port = kvPort("http://kv.test", recordingFetcher([{}]).fetcher);
    expect(await port.read("k")).toStrictEqual({ ok: true, value: null });

    const refused = kvPort("http://kv.test", recordingFetcher(["denied"], 500).fetcher);
    const reply = await refused.read("k");
    expect(reply.ok).toBe(false);
    expect(reply.ok === false ? reply.reason : "").toContain("HTTP 500");

    const down = kvPort("http://kv.test", () => Promise.reject(new Error("连接被拒")));
    const failed = await down.del("k");
    expect(failed.ok).toBe(false);
    expect(failed.ok === false ? failed.reason : "").toContain("连接被拒");
  });
});

describe("gitPort", () => {
  /** 假 git：按子命令（args 里出现的那个关键词）给输出。 */
  function fakeGit(answers: Readonly<Record<string, string>>): GitRunner {
    return (_root, args) => {
      const key = Object.keys(answers).find((name) => args.includes(name)) ?? "";
      const raw = answers[key] ?? "";
      if (raw === "<fail>") {
        return { ok: false, output: "fatal: boom" };
      }

      return { ok: true, output: raw };
    };
  }

  test("主 worktree：公共目录的上一级等于 --show-toplevel", () => {
    const run = fakeGit({ "rev-parse": "" });
    const withAnswers = (common: string, top: string): GitRunner => (root, args) =>
      args[1] === undefined
        ? run(root, args)
        : { ok: true, output: args[1] === "--git-common-dir" ? common : top };

    expect(gitPort(withAnswers(".git", "/repo")).isMainWorktree("/repo")).toBe(true);
    expect(gitPort(withAnswers("/repo/.git", "/work/repo")).isMainWorktree("/work/repo")).toBe(
      false,
    );
    // 读不出来：不当主树（看护者跳过，不会在别人的树上跑变异）。
    expect(gitPort(fakeGit({ "rev-parse": "<fail>" })).isMainWorktree("/repo")).toBe(false);
  });

  test("HEAD / --verify 读不出来是空串；改动清单按 -z 拆", () => {
    const port = gitPort(fakeGit({ "rev-parse": "abc", "diff": "a.ts\0b.ts\0" }));

    expect(port.head("/repo")).toBe("abc");
    expect(port.revParse("/repo", "main")).toBe("abc");
    expect(port.changedFiles("/repo", "main")).toStrictEqual(["a.ts", "b.ts"]);
    expect(gitPort(fakeGit({ "rev-parse": "<fail>" })).head("/repo")).toBe("");
  });

  test("改动清单读不出来：抛（静默当没改动会把拒绝念成通过）", () => {
    const port = gitPort(fakeGit({ diff: "<fail>" }));

    expect(() => port.changedFiles("/repo", "main")).toThrow(/列不出 main\.\.\.HEAD/u);
  });
});

describe("ledgerPort", () => {
  test("工程没配：四条动作各回一句原因，不发请求", async () => {
    const { fetcher, calls } = recordingFetcher([]);
    const port = ledgerPort("http://f.test", "", fetcher);

    expect(await port.findByDedupe("k")).toStrictEqual({
      ok: false,
      reason: "读不到 .pi/orch.json 的 foreman.project",
    });
    expect(await port.addTask({ title: "t", body: "b", priority: "P2", tags: [], specRef: null })).toStrictEqual({
      ok: false,
      reason: "读不到 .pi/orch.json 的 foreman.project",
    });
    expect(await port.statusOf("t-1")).toStrictEqual({
      ok: false,
      reason: "读不到 .pi/orch.json 的 foreman.project",
    });
    expect(await port.appendRound("t-1", "line")).toStrictEqual({
      ok: false,
      reason: "读不到 .pi/orch.json 的 foreman.project",
    });
    expect(calls).toHaveLength(0);
  });

  test("查重：todo 没有就查 doing，标记行要整行相等", async () => {
    const { fetcher, calls } = recordingFetcher([
      { ledgers: [{ id: "t-0", body: "前缀 <!-- mutate-dedupe: k --> 后缀" }] },
      { ledgers: [{ id: "t-1", body: "x\n\n<!-- mutate-dedupe: k -->" }] },
    ]);
    const port = ledgerPort("http://f.test", "p-1", fetcher);

    expect(await port.findByDedupe("k")).toStrictEqual({ ok: true, value: "t-1" });
    expect(calls[1]?.url).toContain("status=doing");
    expect(calls[1]?.url).toContain("q=k");
  });

  test("查重：回执里没有 ledgers 数组 → 原因", async () => {
    const port = ledgerPort("http://f.test", "p-1", recordingFetcher([{}]).fetcher);

    expect(await port.findByDedupe("k")).toStrictEqual({
      ok: false,
      reason: "回执里没有 ledgers 数组（status=todo）",
    });
  });

  test("开条目：正文写去重标记，幂等键原样进头", async () => {
    const { fetcher, calls } = recordingFetcher([{ ledger: { id: "t-9" } }]);
    const port = ledgerPort("http://f.test", "p-1", fetcher);

    const created = await port.addTask({
      title: "标题",
      body: "正文",
      priority: "P1",
      tags: ["mutation"],
      specRef: "docs/specs/x/spec.md",
      dedupeKey: "score:abc",
      idempotencyKey: "p-p-1:5d5b024507962bbf",
    });

    expect(created).toStrictEqual({ ok: true, value: "t-9" });
    const headers = calls[0]?.init?.headers as Record<string, string>;
    // 头里的值由包里的 `idempotencyKeyOf` 生成：宿主不再自己拼前缀。
    expect(headers["Idempotency-Key"]).toBe("p-p-1:5d5b024507962bbf");
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    // 正文标记仍是原始去重键：`findByDedupe` 靠它，换了会让既有条目失联。
    expect(body["body"]).toBe("正文\n\n<!-- mutate-dedupe: score:abc -->");
    expect(body["specRef"]).toBe("docs/specs/x/spec.md");
  });

  test("往返：addTask 写的标记能被 findByDedupe 用原始去重键命中", async () => {
    const dedupeKey = "dryrun:core/x.test.ts > 算得对";
    const { fetcher, calls } = recordingFetcher([{ ledger: { id: "t-9" } }]);
    const port = ledgerPort("http://f.test", "p-1", fetcher);

    await port.addTask({
      title: "标题",
      body: "正文",
      priority: "P1",
      tags: ["mutation"],
      specRef: null,
      dedupeKey,
      idempotencyKey: "p-p-1:5d5b024507962bbf",
    });

    // 上一轮真写出去的正文，原样当成第二轮的台账回执艰回来。
    const written = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    const next = recordingFetcher([{ ledgers: [{ id: "t-9", body: written["body"] }] }]);
    const again = ledgerPort("http://f.test", "p-1", next.fetcher);

    expect(await again.findByDedupe(dedupeKey)).toStrictEqual({ ok: true, value: "t-9" });
    expect(next.calls[0]?.url).toContain("status=todo");
  });

  test("读状态 / 追加一轮：终态拒写，未终态把旧正文接上", async () => {
    const terminal = ledgerPort(
      "http://f.test",
      "p-1",
      recordingFetcher([
        { ledger: { status: "succeeded", body: "old" } },
        { ledger: { status: "succeeded", body: "old" } },
      ]).fetcher,
    );
    expect(await terminal.appendRound("t-1", "line")).toStrictEqual({
      ok: false,
      reason: "台账 t-1 已关闭（succeeded），不再追加",
    });
    expect(await terminal.statusOf("t-1")).toStrictEqual({ ok: true, value: "succeeded" });

    const { fetcher, calls } = recordingFetcher([
      { ledger: { status: "doing", body: "old\n" } },
      { ledger: { id: "t-1" } },
    ]);
    const open = ledgerPort("http://f.test", "p-1", fetcher);

    expect(await open.appendRound("t-1", "新的一行")).toStrictEqual({ ok: true, value: undefined });
    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({
      id: "t-1",
      body: "old\n新的一行",
    });
  });
});

describe("eventLog 与 makeHost", () => {
  test("链路日志追加进 .worktree/.orch/mutate.log", () => {
    const dir = tempRoot();
    const log = eventLog(dir);
    log.emit("kick", { lane: "info", kind: "kick", data: { line: "看护者启动" } });

    const text = readFileSync(join(dir, ".worktree", ".orch", "mutate.log"), "utf8");
    expect(text).toContain("kick info");
    expect(text).toContain("看护者启动");
    rmSync(dir, { recursive: true, force: true });
  });

  test("日志目录建不出来：不抛", () => {
    const dir = tempRoot();
    writeFileSync(join(dir, ".worktree"), "我是文件");

    expect(() => eventLog(dir).emit("kick", { lane: "info" })).not.toThrow();
    rmSync(dir, { recursive: true, force: true });
  });

  test("prepareTree：示例 app 没有 lockfile / 已装依赖时什么都不做", () => {
    const dir = tempRoot();
    expect(() => prepareExampleDeps(dir)).not.toThrow();

    mkdirSync(join(dir, "examples", "honox-app", "node_modules"), { recursive: true });
    writeFileSync(join(dir, "examples", "honox-app", "bun.lock"), "");
    expect(() => prepareExampleDeps(dir)).not.toThrow();
    rmSync(dir, { recursive: true, force: true });
  });

  test("makeHost：四个口子都绑在给的根上", () => {
    const dir = tempRoot();
    const host = makeHost(dir, { FOREMAN_URL: "http://f.test" });

    expect(host.root).toBe(dir);
    expect(host.kv.baseUrl).toBe("http://f.test");
    expect(host.ledger.project).toBe("");
    expect(host.prepareTree).toBe(prepareExampleDeps);
    expect(host.git.isMainWorktree(dir)).toBe(false);
    expect(existsSync(join(dir, ".worktree"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});
