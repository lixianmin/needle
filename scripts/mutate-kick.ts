/**
 * `mutate:kick` 的入口：合并落地后由 foreman 的合并作业 detach 起一轮变异看护。
 *
 * **文件名与路径不能改**：foreman 的 `assertMutationKickRunnable` 同步检查的就是
 * `scripts/mutate-kick.ts` 在不在。
 *
 * **为什么必须自我脱钩**（spec `12-11T10-16-mutate-kick-self-detach`）：合并作业收尾时会把它自己的
 * 那棵进程树一起收掉，而 foreman 起的看护虽然 `detached`，`ppid` 仍挂在合并作业上——按树收尾照样
 * 打到它。2026-12-10 两轮实测：四份快配置都出了报告，只有最慢的 `stryker.mutate.conf.json` 每次都在
 * 变异阶段 4–13 秒被 `SIGINT` / `SIGTERM` 砍掉（stryker 自己打印 `Saved a partial incremental report
 * … after an unexpected interrupt`）。手动起的同一命令（pid 98155）跑了 2 小时没事，差别就在父进程
 * 活不活着。所以这里先「重新起一个自己」：新副本 `detached` 起在新会话、`stdio: "ignore"`，父进程
 * 立刻退 0；父进程一死副本就被 init 收养，既不在合并作业的进程组里，`ppid` 也不再指向那棵树，
 * `kill(-pgid)` 与按 ppid 扫树两种收尾都打不到它。副本带 {@link CHILD_MARKER} 标记，才真跑看护。
 */
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cli, type Host, mutateCacheDir, type TicketPorts, ticketPorts } from "@needle/mutate";

import { makeHost } from "./mutate-host.js";

/** 副本的标记：只有带它（值为 `"1"`）的实例才真跑看护，没有它的实例只负责起副本。 */
export const CHILD_MARKER = "NEEDLE_MUTATE_KICK_CHILD";

/** 本脚本的绝对路径：副本跑的必须是同一份代码，不能靠 cwd 去拼相对路径。 */
const SELF = fileURLToPath(import.meta.url);

/** 看护自己的流水文件名：与 `packages/mutate/src/kick.ts` 的 `LOG_FILE` 同一个文件。 */
const KICK_LOG = "kick.log";

/** 副本的窄面：只取 `pid` / `once("error")` / `unref` 三件，用例可注假实现。 */
export class KickChild {
  private readonly _pid: number | undefined;
  private readonly _once: (event: "error", listener: (error: Error) => void) => unknown;
  private readonly _unref: () => void;

  public constructor(options: {
    readonly pid?: number;
    readonly once: (event: "error", listener: (error: Error) => void) => unknown;
    readonly unref: () => void;
  }) {
    this._pid = options.pid;
    this._once = options.once;
    this._unref = options.unref;
  }

  public get pid(): number | undefined {
    return this._pid;
  }

  public once(event: "error", listener: (error: Error) => void): unknown {
    return this._once(event, listener);
  }

  public unref(): void {
    this._unref();
  }
}

/** 起副本的窄面：只取 `detached` / `stdio` / `env` 三件，用例可注假实现。 */
export type KickSpawner = (
  command: string,
  args: readonly string[],
  options: {
    readonly detached: true;
    readonly stdio: "ignore";
    readonly env: NodeJS.ProcessEnv;
  },
) => KickChild;

export interface SpawnChildInput {
  readonly spawner: KickSpawner;
  /** `process.execPath`：用同一个运行时跑，不依赖 PATH 上先找到哪个 `bun`。 */
  readonly execPath: string;
  readonly selfPath: string;
  readonly env: NodeJS.ProcessEnv;
}

/**
 * 该不该再起一个自己：没有标记 → 起（返回 true）；带 `"1"` → 说明自己就是副本，直接干活。
 *
 * 只认字面量 `"1"`：env 里有别的值（空串 / `"0"`）按「没有标记」处理，免得手抄错的标记让看护
 * 永远停在「起副本」那一层、一轮变异都跑不起来。
 */
export function shouldSpawnChild(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[CHILD_MARKER] !== "1";
}

/**
 * 起一个脱离当前会话的副本：`detached` 让它成为新会话 / 新进程组的 leader，`stdio: "ignore"`
 * 让父进程的管道不拖住它，标记进 `env` 防止副本再起副本（否则就是 fork 炸弹）。
 *
 * 立刻 `unref()`：父进程要马上退 0，不能等副本的 handle 被回收。句柄返回给调用方查起没起来。
 */
export function spawnChild(input: SpawnChildInput): KickChild {
  const child = input.spawner(input.execPath, [input.selfPath], {
    detached: true,
    stdio: "ignore",
    env: { ...input.env, [CHILD_MARKER]: "1" },
  });

  child.unref();

  return child;
}

/**
 * 副本起来了没有：起不来给一句原因，起来了返回 `null`。
 *
 * 为什么不能起完就退 0：`spawn` 的资源类失败（EAGAIN / EMFILE / ENOMEM）不一定当场体现在 `pid` 上，
 * 它的 `error` 事件可能晚一拍才发；父进程这时若已经 `process.exit(0)`，这一轮变异就无声无息地
 * 没了——`kick.log` 一行没有，合并照记成功，只有 `reports/` 少产物。所以既查 `pid`，也**尽力**在
 * 下一拍（`setImmediate`）把 `error` 收下来再放行。
 *
 * 残留窗口：`error` 若比这一拍更晚到，父进程已经退 0，仍会静默一次。`spawn` 没有提供「同步确认
 * 起来」的口子，要彻底堵住只能靠副本自己在 `kick.log` 里留启动行（那是副本的流水，不是这里的事）。
 */
export function spawnFailureOf(child: KickChild): Promise<string | null> {
  if (child.pid === undefined) {
    return Promise.resolve("spawn 没有返回 pid");
  }

  return new Promise((resolve) => {
    child.once("error", (error) => {
      resolve(`spawn 报错：${error.message}`);
    });
    setImmediate(() => {
      resolve(null);
    });
  });
}

/**
 * 副本没起来时说一句：`stdio` 是 ignore，父进程又不写这一行的话整条链路一点痕迹都没有。
 * 落 `kick.log`（看护自己的流水就在那儿），同时写 stderr，前台跑的人立刻能看见。
 *
 * 落盘包 try/catch：`git commonDir` 读不到时路径会退化成相对路径，写失败不能把「副本没起来」的原
 * 因冲成一段堆栈：stderr 那一行已经先发出去了。
 */
function reportStartFailure(reason: string): void {
  const line = `${new Date().toISOString()} 看护副本没起来：${reason}`;
  process.stderr.write(`${line}\n`);

  try {
    const logPath = join(mutateCacheDir(makeHost()), KICK_LOG);
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${line}\n`);
  } catch (error) {
    process.stderr.write(`写 ${KICK_LOG} 也失败了：${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/**
 * 副本跑的那一步：`cli` 与本仓的 argv，第三个参数装生产开单口子（与 `bin.ts` 的 `main` 同一份）。
 *
 * 为什么不直接调 `main`：`main` 不在包的对外面上，而 worktree 的 `node_modules` 是共享软链（指向哪个
 * worktree 取决最后谁跑了 `bun install`），壳不能把门禁赌在解析面上。所以这里自己装同一份，并用注入
 * 的 `run` 把第三个参数钉在用例里（少了它 kick 退回 log-only）。
 */
export type KickRunner = (
  host: Host,
  argv: readonly string[],
  deps: { readonly ticket: TicketPorts },
) => Promise<number>;

export async function runKickChild(host: Host, run: KickRunner = cli): Promise<number> {
  return run(host, ["kick"], { ticket: ticketPorts(host) });
}

export interface ShellInput {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly spawner: KickSpawner;
  readonly execPath: string;
  readonly selfPath: string;
  /** 副本没起来时把原因记下来（生产是 stderr + `kick.log`）；由入口注入是为了用例能看。 */
  readonly report: (reason: string) => void;
  /** 带标记的副本真正跑的那一步（生产是 {@link runKickChild}）。 */
  readonly run: () => Promise<number>;
}

/**
 * 入口的全部判断：没有标记就起副本并看它起没起来，有标记就自己干活。返回退出码，**不做 `process.exit`**。
 *
 * 抽出来是因为上一轮的真实缺陷（无条件退 0）就发生在这一段接线里：零件各自有用例，接线没有。
 * 入口现在只剩 `process.exit(await startShell(…))` 一行，单测不跑的就只有真正 `spawn` 那一行。
 */
export async function startShell(input: ShellInput): Promise<number> {
  if (!shouldSpawnChild(input.env)) {
    return input.run();
  }

  const child = spawnChild({
    spawner: input.spawner,
    execPath: input.execPath,
    selfPath: input.selfPath,
    env: input.env,
  });
  const failure = await spawnFailureOf(child);
  if (failure !== null) {
    input.report(failure);

    return 1;
  }

  return 0;
}

function defaultSpawner(): KickSpawner {
  return (command, args, options) => {
    const child = spawn(command, args, options);

    return new KickChild({
      pid: child.pid,
      once: (event, listener) => child.once(event, listener),
      unref: () => {
        child.unref();
      },
    });
  };
}

if (import.meta.main) {
  // 单测不跑这一行：真跑就真起一个脱离当前会话的副本（或直跑一轮看护），单测用注入的 spawner / run 钉同一段。
  process.exit(
    await startShell({
      env: process.env,
      spawner: defaultSpawner(),
      execPath: process.execPath,
      selfPath: SELF,
      report: reportStartFailure,
      run: () => runKickChild(makeHost()),
    }),
  );
}
