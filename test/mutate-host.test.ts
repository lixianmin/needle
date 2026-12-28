import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openTicket, type TicketFacts, ticketPorts } from "@needle/mutate";
import { describe, expect, test } from "bun:test";

import { runStryker } from "../packages/mutate/src/run.js";
import {
  eventLog,
  type Fetcher,
  foremanUrlOf,
  gitPort,
  type GitRunner,
  guardPlanOf,
  kvPort,
  ledgerPort,
  makeHost,
  prepareExampleDeps,
  prepareTree,
  projectOf,
  worktreePort,
} from "../scripts/mutate-host.js";

const HEAD = "a".repeat(40);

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

  test("isAncestor：merge-base --is-ancestor 退出 0 才是祖先，失败为 false", () => {
    const calls: string[][] = [];
    const run: GitRunner = (_root, args) => {
      calls.push([...args]);

      return args.includes("no-such") ? { ok: false, output: "fatal" } : { ok: true, output: "" };
    };

    const port = gitPort(run);

    expect(port.isAncestor("/repo", "main", "HEAD")).toBe(true);
    expect(calls[0]).toStrictEqual(["merge-base", "--is-ancestor", "main", "HEAD"]);
    expect(port.isAncestor("/repo", "no-such", "HEAD")).toBe(false);
  });

  test("改动清单读不出来：抛（静默当没改动会把拒绝念成通过）", () => {
    const port = gitPort(fakeGit({ diff: "<fail>" }));

    expect(() => port.changedFiles("/repo", "main")).toThrow(/列不出 main\.\.\.HEAD/u);
  });
});

describe("worktreePort", () => {
  test("add：在 common-dir/needle-mutation 下建 detached 树并回路径", () => {
    const dir = tempRoot();
    const calls: string[][] = [];
    const run: GitRunner = (root, args) => {
      calls.push([...args]);
      if (args.includes("--git-common-dir")) {
        return { ok: true, output: join(root, ".git") };
      }

      if (args[0] === "worktree" && args[1] === "add") {
        mkdirSync(args[3] ?? "", { recursive: true });
      }

      return { ok: true, output: "" };
    };

    const port = worktreePort(run);
    const added = port.add(dir, HEAD);

    expect(added.ok).toBe(true);
    if (!added.ok) {
      throw new Error("应该建树成功");
    }

    expect(added.value).toStartWith(join(dir, ".git", "needle-mutation", HEAD.slice(0, 12)));
    expect(added.value).not.toBe(dir);
    const addCall = calls.find((args) => args[1] === "add") ?? [];
    expect(addCall[0]).toBe("worktree");
    expect(addCall[2]).toBe("--detach");
    expect(addCall.slice(3)).toStrictEqual([added.value, HEAD]);

    const removed = port.remove(dir, added.value);
    expect(removed).toStrictEqual({ ok: true, value: undefined });
    const removeCall = calls.find((args) => args[1] === "remove") ?? [];
    expect(removeCall).toStrictEqual(["worktree", "remove", "--force", added.value]);
    expect(calls.some((args) => args.join(" ") === "worktree prune")).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test("add：读不到 common-dir / worktree add 失败都落 reason，不抛", () => {
    const noCommon = worktreePort(() => ({ ok: false, output: "fatal" }));
    expect(noCommon.add("/repo", HEAD)).toStrictEqual({
      ok: false,
      reason: "读不到 git-common-dir",
    });

    const dir = tempRoot();
    const failed = worktreePort((root, args) => {
      if (args.includes("--git-common-dir")) {
        return { ok: true, output: join(root, ".git") };
      }

      return { ok: false, output: "fatal: bad revision" };
    });
    expect(failed.add(dir, HEAD)).toStrictEqual({
      ok: false,
      reason: "fatal: bad revision",
    });
    rmSync(dir, { recursive: true, force: true });
  });

  test("remove：树已不在也算成功（只 prune）；删除 / prune 失败落 reason", () => {
    const dir = tempRoot();
    const absentCalls: string[][] = [];
    const absent = worktreePort((_root, args) => {
      absentCalls.push([...args]);

      return { ok: true, output: "" };
    });
    expect(absent.remove(dir, join(dir, "gone"))).toStrictEqual({ ok: true, value: undefined });
    expect(absentCalls.map((args) => args.join(" "))).toStrictEqual(["worktree prune"]);

    const tree = join(dir, "tree");
    mkdirSync(tree, { recursive: true });
    const removeFail = worktreePort((_root, args) =>
      args.includes("remove") ? { ok: false, output: "fatal: 删不掉" } : { ok: true, output: "" },
    );
    expect(removeFail.remove(dir, tree)).toStrictEqual({ ok: false, reason: "fatal: 删不掉" });

    const pruneFail = worktreePort((_root, args) =>
      args.includes("prune") ? { ok: false, output: "fatal: prune 失败" } : { ok: true, output: "" },
    );
    expect(pruneFail.remove(dir, join(dir, "gone"))).toStrictEqual({
      ok: false,
      reason: "fatal: prune 失败",
    });
    rmSync(dir, { recursive: true, force: true });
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

describe("首单已关闭后同一存活集再开单", () => {
  interface FakeEntry {
    readonly id: string;
    readonly key: string;
    readonly body: string;
    open: boolean;
  }

  /**
   * 只做开单路径必需三件事的假 foreman：查重（按正文标记行）、开条目、同键不同正文回 422。
   *
   * 第三个行为是服务端的真实口径：`Idempotency-Key` 重放时正文必须一致。键只由去重键派生时，
   * 首单关闭后同键、新正文（changeId 带新时间戳）会当场被这一条吐 422。
   */
  function fakeForeman(): { readonly fetcher: Fetcher; readonly entries: FakeEntry[] } {
    const entries: FakeEntry[] = [];

    return {
      entries,
      fetcher: (url, init) => {
        const reply = (body: unknown, status = 200): Promise<Response> =>
          Promise.resolve(new Response(JSON.stringify(body), { status }));

        if (init?.method !== "POST") {
          const query = new URL(url).searchParams.get("q") ?? "";
          const marker = `<!-- mutate-dedupe: ${query} -->`;
          const rows = entries
            .filter((entry) => entry.open && entry.body.split("\n").includes(marker))
            .map((entry) => ({ id: entry.id, body: entry.body }));

          return reply({ ledgers: rows });
        }

        const posted = JSON.parse(String(init.body)) as { body: string };
        const headers = init.headers as Record<string, string>;
        const key = headers["Idempotency-Key"] ?? "";
        // 没带键也算一个键（空串）：两次不带键的请求同样属于「重放」。
        const same = entries.find((entry) => entry.key === key);
        if (same !== undefined) {
          return same.body === posted.body
            ? reply({ ledger: { id: same.id } })
            : reply({ message: "idempotency_key_reused" }, 422);
        }

        const entry: FakeEntry = {
          id: `t-${String(entries.length + 1)}`,
          key,
          body: posted.body,
          open: true,
        };
        entries.push(entry);

        return reply({ ledger: { id: entry.id } });
      },
    };
  }

  function factsOf(): TicketFacts {
    return {
      base: "a".repeat(40),
      head: "a".repeat(40),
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

  test("首单关闭（查重只查未关闭）后同一存活集重来：换键开新条目，不再 422", async () => {
    const dir = tempRoot();
    const foreman = fakeForeman();
    const host = {
      ...makeHost(dir, {}),
      ledger: ledgerPort("http://f.test", "p-1", foreman.fetcher),
    };
    const ports = ticketPorts(host);
    const notes: string[] = [];

    const first = await openTicket({
      facts: factsOf(),
      now: 1_000,
      agentId: null,
      ports,
      note: (line) => notes.push(line),
    });
    expect(first.opened).toBe(true);

    // 关闭首单：`findByDedupe` 只看 todo / doing，终态条目因此查不到。
    for (const entry of foreman.entries) {
      entry.open = false;
    }

    // 隔一分钟再来：changeId 带新时间戳，正文跟着变。
    const reopened = await openTicket({
      facts: factsOf(),
      now: 61_000,
      agentId: null,
      ports,
      note: (line) => notes.push(line),
    });

    expect(reopened.opened).toBe(true);
    expect(reopened.step).toBeNull();
    expect(reopened.ledgerId).not.toBe(first.ledgerId);
    expect(foreman.entries).toHaveLength(2);
    // 两次的幂等键不同：正文（spec 路径里的 changeId）进了键。
    expect(foreman.entries[0]?.key).not.toBe(foreman.entries[1]?.key);
    // 一个孤儿目录都没有：两次都开了条目，两次都写了文件。
    for (const entry of foreman.entries) {
      const changeId = /docs\/specs\/([^/]+)\/spec\.md/u.exec(entry.body)?.[1] ?? "";
      expect(existsSync(join(dir, "docs", "specs", changeId, "spec.md"))).toBe(true);
    }

    rmSync(dir, { recursive: true, force: true });
  });
  test("崩溃重放（同正文同键）：只一条条目", async () => {
    const dir = tempRoot();
    const foreman = fakeForeman();
    const ports = ticketPorts({
      ...makeHost(dir, {}),
      ledger: ledgerPort("http://f.test", "p-1", foreman.fetcher),
    });
    const input = {
      title: "t",
      body: "spec：docs/specs/12-10T20-35-a/spec.md",
      specRef: "docs/specs/12-10T20-35-a/spec.md",
      key: "survivors:abc",
      priority: "P2",
      tags: ["mutation"],
    };

    const first = await ports.createLedger(input);
    const again = await ports.createLedger(input);

    expect(again).toStrictEqual(first);
    expect(foreman.entries).toHaveLength(1);
    rmSync(dir, { recursive: true, force: true });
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

  test("prepareTree：根没有 node_modules 时在传入路径上跑 bun install --frozen-lockfile", () => {
    const dir = tempRoot();
    const calls: { cwd: string; args: readonly string[] }[] = [];

    prepareTree(dir, (cwd, args) => {
      calls.push({ cwd, args });

      return { status: 0, stderr: "" };
    });

    expect(calls).toStrictEqual([{ cwd: dir, args: ["install", "--frozen-lockfile"] }]);
    rmSync(dir, { recursive: true, force: true });
  });

  test("prepareTree：根已有 node_modules 时不重复跑，示例 app 仍按自己的条件装", () => {
    const dir = tempRoot();
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    mkdirSync(join(dir, "examples", "honox-app"), { recursive: true });
    writeFileSync(join(dir, "examples", "honox-app", "bun.lock"), "");
    const calls: { cwd: string; args: readonly string[] }[] = [];

    prepareTree(dir, (cwd, args) => {
      calls.push({ cwd, args });

      return { status: 0, stderr: "" };
    });

    expect(calls).toStrictEqual([
      { cwd: join(dir, "examples", "honox-app"), args: ["install", "--frozen-lockfile"] },
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  test("prepareTree：装失败抛原因，带 stderr 片段", () => {
    const dir = tempRoot();

    expect(() =>
      prepareTree(dir, () => ({ status: 1, stderr: "error: lockfile 不一致\n更多细节" })),
    ).toThrow(/工作区依赖装不进去[\s\S]*lockfile 不一致/u);
    rmSync(dir, { recursive: true, force: true });
  });

  test("makeHost：五个口子都绑在给的根上", () => {
    const dir = tempRoot();
    const host = makeHost(dir, { FOREMAN_URL: "http://f.test" });

    expect(host.root).toBe(dir);
    expect(host.kv.baseUrl).toBe("http://f.test");
    expect(host.ledger.project).toBe("");
    expect(typeof host.worktree.add).toBe("function");
    expect(typeof host.worktree.remove).toBe("function");
    // 环境变量没设：rssMb 用宿主缺省 12288，stallMs 不传字段（走包里的 1200000 ms）。
    expect(host.guardPlan).toStrictEqual({ rssMb: 12288 });
    expect(host.prepareTree).toBe(prepareTree);
    expect(host.git.isMainWorktree(dir)).toBe(false);
    expect(existsSync(join(dir, ".worktree"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("guardPlanOf（NEEDLE_MUTATE_RSS_MB / NEEDLE_MUTATE_STALL_MS）", () => {
  test("未设：rssMb 给宿主缺省 12288，stallMs 不传字段（走包里的 1200000 ms）", () => {
    expect(guardPlanOf({})).toStrictEqual({ rssMb: 12288 });
  });

  test("设了合法值：转成数字，只带设了的那几个", () => {
    expect(
      guardPlanOf({ NEEDLE_MUTATE_RSS_MB: "16384", NEEDLE_MUTATE_STALL_MS: "3600000" }),
    ).toStrictEqual({ rssMb: 16384, stallMs: 3_600_000 });
    expect(guardPlanOf({ NEEDLE_MUTATE_RSS_MB: "16384" })).toStrictEqual({ rssMb: 16384 });
    expect(guardPlanOf({ NEEDLE_MUTATE_STALL_MS: "3600000" })).toStrictEqual({
      rssMb: 12288,
      stallMs: 3_600_000,
    });
  });

  test("设了非法值：跑轮时抛，消息含字段名（不静默回落）", () => {
    for (const bad of ["0", "-1", "1.5"]) {
      expect(() =>
        runStryker("/nonexistent", ["--version"], "guard.ts", guardPlanOf({ NEEDLE_MUTATE_RSS_MB: bad })),
      ).toThrow(/guardPlan\.rssMb/u);
      expect(() =>
        runStryker("/nonexistent", ["--version"], "guard.ts", guardPlanOf({ NEEDLE_MUTATE_STALL_MS: bad })),
      ).toThrow(/guardPlan\.stallMs/u);
    }
  });

  test("环境变量写成非数字：整句钉住，印出的是 NaN 而不是 null", () => {
    // `Number("abc")` 是 NaN：用 `JSON.stringify` 会印成 `null`，读者看不出自己设的是 `abc`。
    expect(() =>
      runStryker(
        "/nonexistent",
        ["--version"],
        "guard.ts",
        guardPlanOf({ NEEDLE_MUTATE_RSS_MB: "abc" }),
      ),
    ).toThrow("guardPlan.rssMb 需要正整数，收到 NaN");
  });
});
