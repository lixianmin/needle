import { describe, expect, test } from "bun:test";

import { type Host, KvPort, LedgerPort, WorktreePort } from "../src/host.js";
import {
  appendedPending,
  dequeuePending,
  enqueuePending,
  parsePending,
  PENDING_KEY,
  PENDING_MAX,
  pendingKeyOf,
  readPending,
  writePending,
} from "../src/pending.js";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);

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

function hostOf(kv: KvPort): Host {
  return {
    root: "/tmp/does-not-matter",
    kv,
    git: {
      commonDir: () => "/tmp/.git",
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

describe("pending 键与解析", () => {
  test("pendingKeyOf：键带工程 id", () => {
    expect(pendingKeyOf("p-test")).toBe(`${PENDING_KEY}.p-test`);
    expect(pendingKeyOf("p-test")).toBe("mutation.pending.p-test");
  });

  test("parsePending：空值算空队列，形状不对算失败", () => {
    expect(parsePending(null)).toStrictEqual({ ok: true, shas: [] });
    expect(parsePending("   ")).toStrictEqual({ ok: true, shas: [] });
    expect(parsePending("[bad")).toStrictEqual({ ok: false, reason: "不是 JSON" });
    expect(parsePending("{}")).toStrictEqual({ ok: false, reason: "不是字符串数组" });
    expect(parsePending("[1]")).toStrictEqual({ ok: false, reason: "不是字符串数组" });
  });

  test("parsePending：去重并忽略空串", () => {
    expect(parsePending(JSON.stringify([HEAD, "", OTHER, HEAD]))).toStrictEqual({
      ok: true,
      shas: [HEAD, OTHER],
    });
  });
});

describe("appendedPending", () => {
  test("去重与空串不入队", () => {
    expect(appendedPending([HEAD], HEAD)).toStrictEqual({
      shas: [HEAD],
      added: false,
      dropped: [],
    });
    expect(appendedPending([], "")).toStrictEqual({ shas: [], added: false, dropped: [] });
    expect(appendedPending([HEAD], OTHER)).toStrictEqual({
      shas: [HEAD, OTHER],
      added: true,
      dropped: [],
    });
  });

  test("超过上限丢最旧", () => {
    const full = Array.from({ length: PENDING_MAX }, (_, index) => String(index).repeat(40));
    const added = appendedPending(full, OTHER);

    expect(added.added).toBe(true);
    expect(added.shas).toHaveLength(PENDING_MAX);
    expect(added.dropped).toStrictEqual([full[0]!]);
    expect(added.shas[0]).toBe(full[1]!);
    expect(added.shas.at(-1)).toBe(OTHER);
  });
});

describe("KV 读写", () => {
  test("readPending：KV 读失败 / 形状不对都落原因", async () => {
    expect(
      await readPending(
        hostOf(kvOf({ read: async () => ({ ok: false, reason: "KV 不可达" }) })),
      ),
    ).toStrictEqual({
      ok: false,
      reason: "mutation.pending.p-test 读不出来：KV 不可达",
    });
    expect(
      await readPending(hostOf(kvOf({ read: async () => ({ ok: true, value: "{}" }) }))),
    ).toStrictEqual({
      ok: false,
      reason: "mutation.pending.p-test 不是字符串数组",
    });
  });

  test("writePending：成功回 null，失败回原因", async () => {
    expect(await writePending(hostOf(kvOf()), [HEAD])).toBe(null);
    expect(
      await writePending(
        hostOf(kvOf({ set: async () => ({ ok: false, reason: "写不动" }) })),
        [HEAD],
      ),
    ).toBe("写不动");
    expect(
      await writePending(
        hostOf(kvOf({ set: async () => ({ ok: true, value: false }) })),
        [HEAD],
      ),
    ).toBe("foreman KV 没写进去");
  });

  test("enqueuePending：读失败不覆盖既有队列，写失败不入队", async () => {
    const readFail = await enqueuePending(
      hostOf(kvOf({ read: async () => ({ ok: false, reason: "读不动" }) })),
      HEAD,
    );
    expect(readFail).toStrictEqual({
      added: false,
      dropped: [],
      shas: [],
      failure: "mutation.pending.p-test 读不出来：读不动",
    });

    const writeFail = await enqueuePending(
      hostOf(kvOf({ set: async () => ({ ok: false, reason: "写不动" }) })),
      HEAD,
    );
    expect(writeFail).toStrictEqual({
      added: false,
      dropped: [],
      shas: [],
      failure: "写不动",
    });
  });

  test("enqueuePending：已存在不写；新 sha 写入并报告丢弃项", async () => {
    const writes: string[] = [];
    const kv = kvOf({
      read: async () => ({ ok: true, value: JSON.stringify([HEAD]) }),
      set: async (key, value) => {
        writes.push(`${key}=${value}`);

        return { ok: true, value: true };
      },
    });
    const same = await enqueuePending(hostOf(kv), HEAD);
    expect(same.added).toBe(false);
    expect(writes).toStrictEqual([]);

    const added = await enqueuePending(hostOf(kv), OTHER);
    expect(added.added).toBe(true);
    expect(added.shas).toStrictEqual([HEAD, OTHER]);
    expect(writes).toStrictEqual([`${pendingKeyOf("p-test")}=${JSON.stringify([HEAD, OTHER])}`]);
  });

  test("enqueuePending：满队列丢最旧", async () => {
    const full = Array.from({ length: PENDING_MAX }, (_, index) => String(index).repeat(40));
    let written = "";
    const kv = kvOf({
      read: async () => ({ ok: true, value: JSON.stringify(full) }),
      set: async (_key, value) => {
        written = value;

        return { ok: true, value: true };
      },
    });

    const result = await enqueuePending(hostOf(kv), OTHER);
    expect(result.added).toBe(true);
    expect(result.dropped).toStrictEqual([full[0]!]);
    expect(JSON.parse(written)).toStrictEqual(result.shas);
  });

  test("dequeuePending：读失败 / 不在队列 / 写失败", async () => {
    expect(
      await dequeuePending(
        hostOf(kvOf({ read: async () => ({ ok: false, reason: "读不动" }) })),
        HEAD,
      ),
    ).toStrictEqual({
      removed: false,
      failure: "mutation.pending.p-test 读不出来：读不动",
    });

    let writes = 0;
    const missing = await dequeuePending(
      hostOf(
        kvOf({
          read: async () => ({ ok: true, value: JSON.stringify([OTHER]) }),
          set: async () => {
            writes += 1;

            return { ok: true, value: true };
          },
        }),
      ),
      HEAD,
    );
    expect(missing).toStrictEqual({ removed: false, failure: null });
    expect(writes).toBe(0);

    const writeFail = await dequeuePending(
      hostOf(
        kvOf({
          read: async () => ({ ok: true, value: JSON.stringify([HEAD, OTHER]) }),
          set: async () => ({ ok: false, reason: "写不动" }),
        }),
      ),
      HEAD,
    );
    expect(writeFail).toStrictEqual({ removed: true, failure: "写不动" });

    const removed = await dequeuePending(
      hostOf(kvOf({ read: async () => ({ ok: true, value: JSON.stringify([HEAD, OTHER]) }) })),
      HEAD,
    );
    expect(removed).toStrictEqual({ removed: true, failure: null });
  });
});
