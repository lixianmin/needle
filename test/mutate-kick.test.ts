import { describe, expect, test } from "bun:test";

import { makeHost } from "../scripts/mutate-host.js";
import {
  CHILD_MARKER,
  type KickChild,
  type KickSpawner,
  runKickChild,
  shouldSpawnChild,
  spawnChild,
  spawnFailureOf,
  startShell,
} from "../scripts/mutate-kick.js";

/** 假副本：记下 `once` / `unref` 调用，`error` 由用例手动触发。 */
function fakeChild(options: { readonly pid?: number } = { pid: 1234 }): {
  readonly child: KickChild;
  readonly listeners: ((error: Error) => void)[];
  readonly unrefs: number;
} {
  const listeners: ((error: Error) => void)[] = [];
  const state = {
    child: {
      pid: options.pid,
      once: (_event: "error", listener: (error: Error) => void) => {
        listeners.push(listener);

        return undefined;
      },
      unref: () => {
        state.unrefs += 1;
      },
    } as KickChild,
    listeners,
    unrefs: 0,
  };

  return state;
}

describe("shouldSpawnChild", () => {
  test("没有标记 / 标记不是 1：起一个副本", () => {
    expect(shouldSpawnChild({})).toBe(true);
    // 只认字面量 "1"：手抄错的标记不能让看护永远停在「起副本」那一层
    expect(shouldSpawnChild({ [CHILD_MARKER]: "0" })).toBe(true);
    expect(shouldSpawnChild({ [CHILD_MARKER]: "" })).toBe(true);
  });

  test("带标记：自己就是副本，不再二次 spawn", () => {
    expect(shouldSpawnChild({ [CHILD_MARKER]: "1" })).toBe(false);
  });
});

describe("spawnChild", () => {
  test("同一个运行时跑同一份脚本：detached + stdio ignore + 打上标记，然后 unref", () => {
    const calls: {
      command: string;
      args: readonly string[];
      options: { detached: true; stdio: "ignore"; env: NodeJS.ProcessEnv };
    }[] = [];
    const spawner: KickSpawner = (command, args, options) => {
      calls.push({ command, args, options });

      return fakeChild().child;
    };

    spawnChild({ spawner, execPath: "/opt/bun", selfPath: "/repo/scripts/mutate-kick.ts", env: { PATH: "/bin" } });

    expect(calls).toStrictEqual([
      {
        command: "/opt/bun",
        args: ["/repo/scripts/mutate-kick.ts"],
        options: {
          detached: true,
          stdio: "ignore",
          env: { PATH: "/bin", [CHILD_MARKER]: "1" },
        },
      },
    ]);
  });

  test("把句柄交回去、并立刻 unref", () => {
    const fake = fakeChild();

    const child = spawnChild({
      spawner: () => fake.child,
      execPath: "/opt/bun",
      selfPath: "/repo/scripts/mutate-kick.ts",
      env: {},
    });

    expect(child).toBe(fake.child);
    expect(fake.unrefs).toBe(1);
  });
});

describe("spawnFailureOf", () => {
  test("没有 pid：当场判失败（资源类失败的当场形态）", async () => {
    const child = fakeChild({ pid: undefined }).child;

    expect(await spawnFailureOf(child)).toBe("spawn 没有返回 pid");
  });

  test("下一拍发 error：收下原因，不能让父进程先退 0", async () => {
    const fake = fakeChild();
    const pending = spawnFailureOf(fake.child);
    fake.listeners[0]?.(new Error("EAGAIN"));

    expect(await pending).toBe("spawn 报错：EAGAIN");
  });

  test("没有 error：一拍之后算起来了", async () => {
    const fake = fakeChild();

    expect(await spawnFailureOf(fake.child)).toBe(null);
    expect(fake.listeners.length).toBe(1);
  });
});

describe("startShell", () => {
  /** 入口里真正被分支的那几件：env / spawner / report / run。execPath 与 selfPath 只是透传。 */
  const base = { execPath: "/opt/bun", selfPath: "/repo/scripts/mutate-kick.ts" } as const;

  test("副本没有 pid：退 1，report 收到原因，不跑 kick", async () => {
    const reports: string[] = [];
    let ran = false;

    const code = await startShell({
      ...base,
      env: {},
      spawner: () => fakeChild({ pid: undefined }).child,
      report: (reason) => reports.push(reason),
      run: () => {
        ran = true;

        return Promise.resolve(0);
      },
    });

    expect(code).toBe(1);
    expect(reports).toStrictEqual(["spawn 没有返回 pid"]);
    expect(ran).toBe(false);
  });

  test("下一拍发 error：退 1，report 收到原因", async () => {
    const fake = fakeChild();
    const reports: string[] = [];

    const code = await startShell({
      ...base,
      env: {},
      spawner: () => {
        queueMicrotask(() => fake.listeners[0]?.(new Error("EAGAIN")));

        return fake.child;
      },
      report: (reason) => reports.push(reason),
      run: () => Promise.resolve(0),
    });

    expect(code).toBe(1);
    expect(reports).toStrictEqual(["spawn 报错：EAGAIN"]);
  });

  test("副本起来了：退 0，不跑 kick", async () => {
    let ran = false;

    const code = await startShell({
      ...base,
      env: {},
      spawner: () => fakeChild().child,
      report: () => undefined,
      run: () => {
        ran = true;

        return Promise.resolve(0);
      },
    });

    expect(code).toBe(0);
    expect(ran).toBe(false);
  });

  test("带标记：不 spawn，退出码来自 run", async () => {
    let spawned = false;

    const code = await startShell({
      ...base,
      env: { [CHILD_MARKER]: "1" },
      spawner: () => {
        spawned = true;

        return fakeChild().child;
      },
      report: () => undefined,
      run: () => Promise.resolve(7),
    });

    expect(code).toBe(7);
    expect(spawned).toBe(false);
  });
});

describe("runKickChild", () => {
  test("副本跑 kick：argv 是 kick，第三个参数只装生产开单口子", async () => {
    const calls: { argv: readonly string[]; deps: Record<string, unknown> }[] = [];
    const code = await runKickChild(makeHost("/tmp/needle-kick-test", {}), (host, argv, deps) => {
      expect(host.root).toBe("/tmp/needle-kick-test");
      calls.push({ argv, deps });

      return Promise.resolve(7);
    });

    expect(code).toBe(7);
    expect(calls.length).toBe(1);
    expect(calls[0]?.argv).toStrictEqual(["kick"]);
    // 只装开单口子：少了它 kick 退回 log-only，跑不成时一条单都不会开
    expect(Object.keys(calls[0]?.deps ?? {})).toStrictEqual(["ticket"]);
    expect(typeof calls[0]?.deps.ticket).toBe("object");
  });
});
