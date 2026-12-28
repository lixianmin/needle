/**
 * 本仓的 `@needle/mutate` 宿主：把包要的五个口子（KV / git / worktree / 台账 / 日志）接到本仓的传输层。
 *
 * 分工：流程与判定全在包里（`mutateMain` / `kickMain` 与它们调的那一堆纯函数），本文件只碰
 * 外部世界——读配置、拼请求、起进程、写日志。这里一行判定都不许留。
 *
 * 地址口径：`.pi/orch.json` 的 `foreman.url` → `FOREMAN_URL` → `http://127.0.0.1:5011`。
 * worker worktree 里没有 `.pi/orch.json`，所以缺省值必须能兜住（本机 foreman-server 的口）。
 * 台账的工程 id 读 `.pi/orch.json` 的 `foreman.project`；读不到就是空串，四条台账动作各回一句原因。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  EventLogPort,
  GitPort,
  GuardPlanOverride,
  Host,
  LedgerReply,
} from "@needle/mutate";
import { KvPort, LedgerPort, WorktreePort } from "@needle/mutate";

/** REST 版本前缀：foreman-server 的所有接口都挂在它下面。 */
const API_PREFIX = "/api/v1";

/** 本机 foreman-server 的缺省地址（配置与环境变量都没有时用它）。 */
const DEFAULT_FOREMAN_URL = "http://127.0.0.1:5011";

/** 去重键在正文里的标记行前缀（`q` 搜到的条目再按这一行确认是同一张单）。 */
const DEDUPE_PREFIX = "<!-- mutate-dedupe: ";

/** 查重只看未关闭的两个状态：已关闭的条目是一张已经定过结论的单。 */
const OPEN_STATUSES = ["todo", "doing"] as const;

/** 终态：服务端对终态条目的 `ledger.update` 回 409，这里先拦住，不白跑一趟。 */
const TERMINAL_STATUSES = ["succeeded", "canceled", "failed"] as const;

/** 回执正文最多留这么多字符：够定位，不把整页内容倒进回执。 */
const CLIP_CHARS = 200;

/** 本仓没有 foreman 的事件 sink，链路日志就落这个文件（仓库相对路径）。 */
const LOG_FILE = join(".worktree", ".orch", "mutate.log");

/** 示例 app：自带 `package.json` + `bun.lock`，不在 workspace 里，依赖只装在它自己的 node_modules。 */
const EXAMPLE_DIR = join("examples", "honox-app");

/** 示例 app 的 lockfile：它在，才说明这棵树里有那个包、才有要装的东西。 */
const EXAMPLE_LOCKFILE = "bun.lock";

/** 仓库根：本文件在 `scripts/` 下。 */
const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** 工程没配出来时的说法（四条台账动作共用一句）。 */
const MISSING_PROJECT = "读不到 .pi/orch.json 的 foreman.project";

/** stryker 车道护栏的 RSS 上限（单位 MB）：设了以它为准，未设用宿主缺省。 */
const ENV_RSS_MB = "NEEDLE_MUTATE_RSS_MB";

/** `NEEDLE_MUTATE_RSS_MB` 未设时的宿主缺省（单位 MB）：12288（12 GB），24GB+ 机器上留足余量。 */
const DEFAULT_RSS_MB = 12288;

/** stryker 车道护栏的「无进展」阈值（单位毫秒）：设了才覆盖，缺省 1200000（20 分钟）。 */
const ENV_STALL_MS = "NEEDLE_MUTATE_STALL_MS";

/** 错误对象的一句话（口子不抛，抛了也要落成原因）。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 是不是一个一层对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 一个对象的字段；不是对象就是 `undefined`（回执形状不对时不猜）。 */
function fieldOf(value: unknown, name: string): unknown {
  return isRecord(value) ? value[name] : undefined;
}

/** 回执正文压成一行再进原因：错误原文要能读，不把整页内容倒出来。 */
function clip(text: string): string {
  const oneLine = text.replaceAll(/\s+/gu, " ").trim();

  return oneLine.length > CLIP_CHARS ? `${oneLine.slice(0, CLIP_CHARS)}…` : oneLine;
}

/** 去掉尾部斜杠：拼路径时不再关心配置里有没有写 `/`。 */
function trimSlash(url: string): string {
  let base = url;
  while (base.endsWith("/")) {
    base = base.slice(0, -1);
  }

  return base;
}

/** 一个仓库的 `.pi/orch.json` 里的 `foreman` 段；文件没有 / 解析不了就是空对象。 */
function foremanSectionOf(root: string): Record<string, unknown> {
  const file = join(root, ".pi", "orch.json");
  if (!existsSync(file)) {
    return {};
  }

  try {
    const section = fieldOf(JSON.parse(readFileSync(file, "utf8")) as unknown, "foreman");

    return isRecord(section) ? section : {};
  } catch {
    return {};
  }
}

/** foreman-server 的地址：配置 → 环境变量 → 缺省值，**总能拿到值**。 */
export function foremanUrlOf(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const configured = fieldOf(foremanSectionOf(root), "url");
  const fromConfig = typeof configured === "string" && configured.trim() !== "" ? configured : "";
  const fromEnv = (env["FOREMAN_URL"] ?? "").trim();
  const raw = fromConfig !== "" ? fromConfig : fromEnv !== "" ? fromEnv : DEFAULT_FOREMAN_URL;

  return trimSlash(raw.trim());
}

/** 本仓在 foreman 上的工程 id；没配就是空串（不编一个 id）。 */
export function projectOf(root: string): string {
  const project = fieldOf(foremanSectionOf(root), "project");

  return typeof project === "string" ? project.trim() : "";
}

/* ----------------------------------------------------------------- HTTP --- */

/** 网络口子：生产是全局 `fetch`，用例注入替身。 */
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** 一次请求的结果：正文，或者一句能照抄排查的原因。 */
type Fetched =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly reason: string };

/** 发一次请求并解析 JSON：没回话、非 2xx、非 JSON 都变成原因，不抛。 */
async function fetchJson(
  fetcher: Fetcher,
  url: string,
  init: RequestInit,
  what: string,
): Promise<Fetched> {
  try {
    const response = await fetcher(url, init);
    const text = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        reason: `${what} 被拒（HTTP ${String(response.status)}）：${clip(text)}（${url}）`,
      };
    }

    try {
      return { ok: true, body: JSON.parse(text) as unknown };
    } catch {
      return { ok: false, reason: `${what} 的回执不是 JSON：${clip(text)}（${url}）` };
    }
  } catch (error) {
    return { ok: false, reason: `${what} 没回话：${messageOf(error)}（${url}）` };
  }
}

/** POST 一段 JSON；`idempotencyKey` 有值时带 `Idempotency-Key` 头（同键重放不重复写）。 */
function postJson(
  fetcher: Fetcher,
  url: string,
  body: unknown,
  what: string,
  idempotencyKey?: string,
): Promise<Fetched> {
  return fetchJson(
    fetcher,
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(idempotencyKey === undefined ? {} : { "Idempotency-Key": idempotencyKey }),
      },
      body: JSON.stringify(body),
    },
    what,
  );
}

/* ------------------------------------------------------------------ KV --- */

/**
 * KV 口子：单槽锁与基线都在这里。
 *
 * 失败一律返回 `KvReply` 的 `false` 支（带 URL 与原文），不抛：锁问不到时要由包 fail-closed 处置。
 */
export function kvPort(baseUrl: string, fetcher: Fetcher = fetch): KvPort {
  const setUrl = `${baseUrl}${API_PREFIX}/kv_set`;
  const deleteUrl = `${baseUrl}${API_PREFIX}/kv_delete`;
  const readUrl = (key: string): string =>
    `${baseUrl}${API_PREFIX}/kv_get?key=${encodeURIComponent(key)}`;

  return new KvPort({
    baseUrl,
    setUrl,
    deleteUrl,
    readUrl,
    async read(key) {
      const fetched = await fetchJson(fetcher, readUrl(key), { method: "GET" }, "读 KV");
      if (!fetched.ok) {
        return { ok: false, reason: fetched.reason };
      }

      const value = fieldOf(fetched.body, "value");

      return { ok: true, value: typeof value === "string" ? value : null };
    },
    async set(key, value, options) {
      const fetched = await postJson(
        fetcher,
        setUrl,
        {
          key,
          value,
          nx: options.nx === true,
          ...(options.ttlSeconds === undefined ? {} : { ttlSeconds: options.ttlSeconds }),
        },
        "写 KV",
      );

      return fetched.ok
        ? { ok: true, value: fieldOf(fetched.body, "written") === true }
        : { ok: false, reason: fetched.reason };
    },
    async del(key) {
      const fetched = await postJson(fetcher, deleteUrl, { key }, "删 KV");

      return fetched.ok
        ? { ok: true, value: fieldOf(fetched.body, "deleted") === true }
        : { ok: false, reason: fetched.reason };
    },
  });
}

/* ----------------------------------------------------------------- git --- */

/** 一次 `git` 调用的窄面（用例换成假实现）。`output` 原样返回，不 trim（`-z` 输出要自己拆）。 */
export type GitRunner = (
  root: string,
  args: readonly string[],
) => { readonly ok: boolean; readonly output: string };

/** 生产实现：`execFileSync` 调 git，失败落成 `ok: false` 与原文。 */
export function gitRun(root: string, args: readonly string[]): {
  readonly ok: boolean;
  readonly output: string;
} {
  try {
    return { ok: true, output: execFileSync("git", args, { cwd: root, encoding: "utf8" }) };
  } catch (error) {
    return { ok: false, output: messageOf(error) };
  }
}

/** 一行输出（`rev-parse` 用）；读不出来是空串。 */
function lineOf(run: GitRunner, root: string, args: readonly string[]): string {
  const reply = run(root, args);

  return reply.ok ? reply.output.trim() : "";
}

/**
 * git 口子：只读查询。
 *
 * 主 worktree 的判据是 `dirname(--git-common-dir) === --show-toplevel`：
 * 主树上 common-dir 是 `<根>/.git`（相对，按根 resolve），链接树上是主仓的 `.git` 绝对路径，
 * 所以只有主树的「公共目录的上一级」等于自己的工作树根。
 *
 * `changedFiles` 读不出来就抛：静默当「没改动」会把一次拒绝念成一次通过。
 */
export function gitPort(run: GitRunner = gitRun): GitPort {
  const commonDirOf = (root: string): string => {
    const raw = lineOf(run, root, ["rev-parse", "--git-common-dir"]);

    return raw === "" ? "" : isAbsolute(raw) ? raw : resolve(root, raw);
  };

  return {
    commonDir: commonDirOf,
    isMainWorktree(root) {
      const common = commonDirOf(root);
      const top = lineOf(run, root, ["rev-parse", "--show-toplevel"]);

      return common !== "" && top !== "" && dirname(common) === resolve(root, top);
    },
    head(root) {
      return lineOf(run, root, ["rev-parse", "HEAD"]);
    },
    revParse(root, ref) {
      return lineOf(run, root, ["rev-parse", "--verify", "--quiet", ref]);
    },
    isAncestor(root, ancestor, descendant) {
      return run(root, ["merge-base", "--is-ancestor", ancestor, descendant]).ok;
    },
    changedFiles(root, base) {
      const reply = run(root, [
        "-c",
        "core.quotePath=false",
        "diff",
        "--name-only",
        "-z",
        "--no-renames",
        // 删掉的路径不交给 stryker：`--mutate <删掉的文件>` 只会白跑一趟。
        "--diff-filter=d",
        `${base}...HEAD`,
      ]);
      if (!reply.ok) {
        throw new Error(`列不出 ${base}...HEAD 的改动：${reply.output.trim()}`);
      }

      return reply.output.split("\0").filter((path) => path !== "");
    },
  };
}

/** 变异树根：建在 `<git-common-dir>/needle-mutation/` 下，不落在主 worktree 里。 */
const WORKTREE_DIR = "needle-mutation";

/**
 * detached worktree 口子：`git worktree add --detach` 建树，`worktree remove --force` + `prune` 删树。
 *
 * 路径由宿主定，取 `<common-dir>/needle-mutation/<短 sha>-<随机>`：common-dir 在各 worktree 共享，
 * 也不会撞上主 worktree 的目录。两个动作都不抛，失败落成回执的原因。
 */
export function worktreePort(run: GitRunner = gitRun): WorktreePort {
  const git = gitPort(run);

  return new WorktreePort({
    add(root, sha) {
      const common = git.commonDir(root);
      if (common === "") {
        return { ok: false, reason: "读不到 git-common-dir" };
      }

      const parent = join(common, WORKTREE_DIR);
      mkdirSync(parent, { recursive: true });
      const path = join(parent, `${sha.slice(0, 12)}-${randomUUID().slice(0, 8)}`);
      const reply = run(root, ["worktree", "add", "--detach", path, sha]);
      if (!reply.ok) {
        return { ok: false, reason: reply.output.trim() || "git worktree add 失败" };
      }

      return { ok: true, value: path };
    },
    remove(root, path) {
      const existed = existsSync(path);
      if (existed) {
        const reply = run(root, ["worktree", "remove", "--force", path]);
        if (!reply.ok) {
          return { ok: false, reason: reply.output.trim() || "git worktree remove 失败" };
        }
      }

      const pruned = run(root, ["worktree", "prune"]);
      if (!pruned.ok) {
        return { ok: false, reason: pruned.output.trim() || "git worktree prune 失败" };
      }

      return { ok: true, value: undefined };
    },
  });
}

/* -------------------------------------------------------------- ledger --- */

/** 正文里有没有这一张单的去重标记：整行严格相等，不判「正文含这个键」（键会互为前缀）。 */
function hasMarker(body: string, dedupeKey: string): boolean {
  const marker = `${DEDUPE_PREFIX}${dedupeKey} -->`;

  return body.split("\n").some((line) => line === marker);
}

/** 正文末尾的标记行：`findByDedupe` 靠它确认 `q` 搜到的那条就是同一张单。 */
function bodyWithMarker(body: string, dedupeKey: string | undefined): string {
  return dedupeKey === undefined ? body : `${body}\n\n${DEDUPE_PREFIX}${dedupeKey} -->`;
}

/** 追加一轮的幂等键：同一条 + 同一轮内容 → 同一个键（重试不追加两遍）。 */
function roundKeyOf(ledgerId: string, line: string): string {
  const hash = createHash("sha256").update(`${ledgerId}\n${line}`).digest("hex").slice(0, 16);

  return `mutation-round:${hash}`;
}

/**
 * 台账口子：查重、开条目、读状态、追加一轮。
 *
 * 工程没配出来（`project` 为空）时四条动作各回一句原因、不发请求：包按 fail-open 处置
 * （变异是旁路，开不出单不该把跑轮弄挂）。
 */
export function ledgerPort(
  baseUrl: string,
  project: string,
  fetcher: Fetcher = fetch,
): LedgerPort {
  const missing: LedgerReply<never> = { ok: false, reason: MISSING_PROJECT };
  const ledgersUrl = `${baseUrl}${API_PREFIX}/projects/${encodeURIComponent(project)}/ledgers`;
  const ledgerUrl = (id: string): string =>
    `${baseUrl}${API_PREFIX}/ledgers/${encodeURIComponent(id)}`;

  const listUrl = (status: string, query: string): string => {
    const url = new URL(ledgersUrl);
    url.searchParams.set("status", status);
    url.searchParams.set("q", query);

    return url.toString();
  };

  /** 在某个未关闭状态里按去重键找条目。 */
  async function findIn(status: string, dedupeKey: string): Promise<LedgerReply<string | null>> {
    const fetched = await fetchJson(fetcher, listUrl(status, dedupeKey), { method: "GET" }, "查台账");
    if (!fetched.ok) {
      return { ok: false, reason: fetched.reason };
    }

    const ledgers = fieldOf(fetched.body, "ledgers");
    if (!Array.isArray(ledgers)) {
      return { ok: false, reason: `回执里没有 ledgers 数组（status=${status}）` };
    }

    const hit = ledgers.find((row) => {
      const body = fieldOf(row, "body");

      return typeof body === "string" && hasMarker(body, dedupeKey);
    });
    const id = fieldOf(hit, "id");

    return { ok: true, value: typeof id === "string" ? id : null };
  }

  /** 读一条（追加前置：服务端对终态 `update` 回 409）。 */
  async function readOne(id: string): Promise<LedgerReply<Record<string, unknown>>> {
    const fetched = await fetchJson(fetcher, ledgerUrl(id), { method: "GET" }, "读台账条目");
    if (!fetched.ok) {
      return { ok: false, reason: fetched.reason };
    }

    const ledger = fieldOf(fetched.body, "ledger");

    return isRecord(ledger)
      ? { ok: true, value: ledger }
      : { ok: false, reason: "回执里没有 ledger" };
  }

  return new LedgerPort({
    project,
    async findByDedupe(dedupeKey) {
      if (project === "") {
        return missing;
      }

      for (const status of OPEN_STATUSES) {
        const found = await findIn(status, dedupeKey);
        if (!found.ok || found.value !== null) {
          return found;
        }
      }

      return { ok: true, value: null };
    },
    async addTask(input) {
      if (project === "") {
        return missing;
      }

      const dedupeKey = input.dedupeKey;
      const fetched = await postJson(
        fetcher,
        ledgersUrl,
        {
          title: input.title,
          body: bodyWithMarker(input.body, dedupeKey),
          priority: input.priority,
          tags: [...input.tags],
          ...(input.specRef === null ? {} : { specRef: input.specRef }),
          actor: "orch",
        },
        "开台账条目",
        // 与服务端同口径：同键重放拿回同一个 id。键的形态由包里的 `idempotencyKeyOf`
        // （`p-<project>:<指纹>`）决定，宿主不再自己拼前缀——两处拼键就会只修好一处。
        input.idempotencyKey,
      );
      if (!fetched.ok) {
        return { ok: false, reason: fetched.reason };
      }

      const id = fieldOf(fieldOf(fetched.body, "ledger"), "id");

      return typeof id === "string"
        ? { ok: true, value: id }
        : { ok: false, reason: "回执里没有 ledger.id" };
    },
    async statusOf(id) {
      if (project === "") {
        return missing;
      }

      const found = await readOne(id);
      if (!found.ok) {
        return found;
      }

      const status = found.value["status"];

      return { ok: true, value: typeof status === "string" ? status : null };
    },
    async appendRound(id, line) {
      if (project === "") {
        return missing;
      }

      const found = await readOne(id);
      if (!found.ok) {
        return found;
      }

      const status = found.value["status"];
      if (typeof status === "string" && TERMINAL_STATUSES.some((item) => item === status)) {
        return { ok: false, reason: `台账 ${id} 已关闭（${status}），不再追加` };
      }

      const previous = typeof found.value["body"] === "string" ? found.value["body"] : "";
      const trimmed = previous.trimEnd();
      const fetched = await postJson(
        fetcher,
        `${baseUrl}${API_PREFIX}/ledgers/update`,
        {
          id,
          body: trimmed === "" ? line : `${trimmed}\n${line}`,
          actor: "orch",
        },
        "追加一轮",
        roundKeyOf(id, line),
      );

      return fetched.ok ? { ok: true, value: undefined } : { ok: false, reason: fetched.reason };
    },
  });
}

/* ----------------------------------------------------------------- log --- */

/**
 * 日志口子：一条链路事件追加进 `.worktree/.orch/mutate.log`。
 *
 * 本仓没有 foreman 的事件 sink（没有 lane 白名单、没有 spool），所以写文件、失败不抛：
 * 日志不是判定，写不进去不该把一轮变异弄挂。
 */
export function eventLog(root: string): EventLogPort {
  return {
    emit(proc, event) {
      const { lane, ...rest } = event;
      const line = `${new Date().toISOString()} ${proc} ${lane} ${JSON.stringify(rest)}`;

      try {
        const file = join(root, LOG_FILE);
        mkdirSync(dirname(file), { recursive: true });
        appendFileSync(file, `${line}\n`);
      } catch {
        // 日志写不进去不影响判定。
      }
    },
  };
}

/* --------------------------------------------------------------- 装配 --- */

/** 一次 `bun install` 的窄面（用例换成假实现）。 */
export type BunInstallRunner = (
  cwd: string,
  args: readonly string[],
) => { readonly status: number | null; readonly stderr: string };

/** 生产实现：`spawnSync` 调 bun，失败把退出码与 stderr 原样交回。 */
function runBunInstall(cwd: string, args: readonly string[]): {
  readonly status: number | null;
  readonly stderr: string;
} {
  const spawned = spawnSync("bun", args, { cwd, encoding: "utf8" });

  return { status: spawned.status, stderr: spawned.stderr ?? "" };
}

/**
 * 跑变异前的准备：在传入的树路径上把示例 app 的依赖装进它的 `node_modules`（spec C2）。
 *
 * 已经装过就什么都不做；装不上就抛——跳过只会让 `stryker.example.conf.json` 的
 * `cd examples/honox-app && bun test` 整轮丢报告，读者还得从 `stryker.log` 里倒推真因。
 */
export function prepareExampleDeps(root: string, run: BunInstallRunner = runBunInstall): void {
  const dir = join(root, EXAMPLE_DIR);
  if (!existsSync(join(dir, EXAMPLE_LOCKFILE)) || existsSync(join(dir, "node_modules"))) {
    return;
  }

  const spawned = run(dir, ["install", "--frozen-lockfile"]);
  if (spawned.status !== 0) {
    throw new Error(
      `示例 app 依赖装不进去（bun install --frozen-lockfile @ ${EXAMPLE_DIR}）：` +
        `${spawned.stderr.trim()}`,
    );
  }
}

/**
 * 跑变异前的准备：先装工作区根的依赖（detached worktree 没有 `node_modules`），再装示例 app 的。
 *
 * 根目录已有 `node_modules` 就不重复跑；装不上就抛并带上 stderr 片段。
 */
export function prepareTree(root: string, run: BunInstallRunner = runBunInstall): void {
  if (!existsSync(join(root, "node_modules"))) {
    const spawned = run(root, ["install", "--frozen-lockfile"]);
    if (spawned.status !== 0) {
      throw new Error(
        `工作区依赖装不进去（bun install --frozen-lockfile @ ${root}）：${spawned.stderr.trim()}`,
      );
    }
  }

  prepareExampleDeps(root, run);
}

/**
 * stryker 车道的门限覆盖：`NEEDLE_MUTATE_RSS_MB`（MB）/ `NEEDLE_MUTATE_STALL_MS`（毫秒）。
 *
 * `rssMb` 未设给宿主缺省 12288（包里的缺省 8192 在 24GB+ 机器上不够）；`stallMs` 未设不传字段
 * （走包里的 1200000 ms）。设了但坏掉的值交给包里的校验抛：这里不重复判一遍——两处判定到头来
 * 只会修好一处，而静默回落成缺省比抛更坏。
 */
export function guardPlanOf(env: NodeJS.ProcessEnv = process.env): GuardPlanOverride {
  const rssMb = env[ENV_RSS_MB];
  const stallMs = env[ENV_STALL_MS];

  return {
    rssMb: rssMb === undefined ? DEFAULT_RSS_MB : Number(rssMb),
    ...(stallMs === undefined ? {} : { stallMs: Number(stallMs) }),
  };
}

/** 装配：五个口子 + 示例依赖的准备步骤，绑到一棵仓库根上。 */
export function makeHost(root: string = REPO_ROOT, env: NodeJS.ProcessEnv = process.env): Host {
  const baseUrl = foremanUrlOf(root, env);

  return {
    root,
    kv: kvPort(baseUrl),
    git: gitPort(),
    worktree: worktreePort(),
    ledger: ledgerPort(baseUrl, projectOf(root)),
    log: eventLog(root),
    prepareTree,
    guardPlan: guardPlanOf(env),
  };
}

export default makeHost;
