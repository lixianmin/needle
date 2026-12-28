/**
 * 宿主口子：包里只放判定、文案与 CLI 流程，碰外部世界的那点事从这里进。
 *
 * 三个口子对应三种事实：KV 里那把单槽锁与基线、仓里的 git 状态、台账里的条目。
 * 为什么是口子而不是包里自己连 foreman：包要同时被 foreman 与 teacher 用，
 * 两者的传输层（`webx` / fetch）与身份来源不一样；流程留在包里，传输留给宿主。
 */

/** 一次 KV 动作的回执：要么带值，要么带一句能照抄排查的原因。不抛。 */
export type KvReply<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

/** KV 的最小面：读、写（可选 nx / ttl）、删。地址只用于回执里的排查提示。 */
export class KvPort {
  private readonly _baseUrl: string | null;
  private readonly _setUrl: string;
  private readonly _deleteUrl: string;
  private readonly _readUrl: (key: string) => string;
  private readonly _read: (key: string) => Promise<KvReply<string | null>>;
  private readonly _set: (
    key: string,
    value: string,
    options: { readonly nx?: boolean; readonly ttlSeconds?: number },
  ) => Promise<KvReply<boolean>>;
  private readonly _del: (key: string) => Promise<KvReply<boolean>>;

  public constructor(options: {
    /** foreman KV 的根地址；`null` = 读不到（`.pi/orch.json` 没有 `foreman.url`，也没有环境变量）。 */
    readonly baseUrl: string | null;
    readonly setUrl: string;
    readonly deleteUrl: string;
    readonly readUrl: (key: string) => string;
    readonly read: (key: string) => Promise<KvReply<string | null>>;
    readonly set: (
      key: string,
      value: string,
      options: { readonly nx?: boolean; readonly ttlSeconds?: number },
    ) => Promise<KvReply<boolean>>;
    readonly del: (key: string) => Promise<KvReply<boolean>>;
  }) {
    this._baseUrl = options.baseUrl;
    this._setUrl = options.setUrl;
    this._deleteUrl = options.deleteUrl;
    this._readUrl = options.readUrl;
    this._read = options.read;
    this._set = options.set;
    this._del = options.del;
  }

  public get baseUrl(): string | null {
    return this._baseUrl;
  }

  public get setUrl(): string {
    return this._setUrl;
  }

  public get deleteUrl(): string {
    return this._deleteUrl;
  }

  public readUrl(key: string): string {
    return this._readUrl(key);
  }

  public read(key: string): Promise<KvReply<string | null>> {
    return this._read(key);
  }

  public set(
    key: string,
    value: string,
    options: { readonly nx?: boolean; readonly ttlSeconds?: number },
  ): Promise<KvReply<boolean>> {
    return this._set(key, value, options);
  }

  public del(key: string): Promise<KvReply<boolean>> {
    return this._del(key);
  }
}

/** git 的最小面：公共目录、HEAD、基线校验、是不是主工作树、相对基线改过的文件、祖先判定。 */
export interface GitPort {
  commonDir(root: string): string;
  head(root: string): string;
  /** `git rev-parse --verify <ref>`；读不出来返回空串。 */
  revParse(root: string, ref: string): string;
  isMainWorktree(root: string): boolean;
  changedFiles(root: string, base: string): string[];
  /** `ancestor` 是不是 `descendant` 的祖先；读不出来返回 `false`。 */
  isAncestor(root: string, ancestor: string, descendant: string): boolean;
}

/** 变异树操作的回执：要么带值，要么带一句能照抄排查的原因。不抛。 */
export type TreeReply<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

/** 建 / 删 detached 变异 worktree 的口子；宿主决定路径，但不得是主 worktree。 */
export class WorktreePort {
  private readonly _add: (root: string, sha: string) => TreeReply<string>;
  private readonly _remove: (root: string, path: string) => TreeReply<void>;

  public constructor(options: {
    /** 在 root 仓建一棵 detached worktree 检出 sha；返回这棵树的绝对路径。失败落 reason，不抛。 */
    readonly add: (root: string, sha: string) => TreeReply<string>;
    /** 删掉 add 建出的那棵树；幂等（树已不在也算成功）。失败落 reason，不抛。 */
    readonly remove: (root: string, path: string) => TreeReply<void>;
  }) {
    this._add = options.add;
    this._remove = options.remove;
  }

  public add(root: string, sha: string): TreeReply<string> {
    return this._add(root, sha);
  }

  public remove(root: string, path: string): TreeReply<void> {
    return this._remove(root, path);
  }
}

/** 一条链路日志事件：宿主的 sink 决定落到哪里（文件 / spool / no-op）。 */
export interface EventLogPort {
  emit(proc: string, event: { readonly lane: string } & Readonly<Record<string, unknown>>): void;
}

/** 台账操作的回执：失败带原因，不抛。 */
export type LedgerReply<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

/** 台账的最小面：按去重键查、开条目、读状态、追加一轮。 */
export class LedgerPort {
  private readonly _project: string;
  private readonly _findByDedupe: (dedupeKey: string) => Promise<LedgerReply<string | null>>;
  private readonly _addTask: (input: {
    readonly title: string;
    readonly body: string;
    readonly priority: string;
    readonly tags: readonly string[];
    readonly specRef: string | null;
    /** 原始去重键：写进正文标记，`findByDedupe` 按它查。 */
    readonly dedupeKey?: string;
    /** 幂等键：包里的 `idempotencyKeyOf` 生成，宿主原样放进 `Idempotency-Key` 头。 */
    readonly idempotencyKey?: string;
  }) => Promise<LedgerReply<string>>;
  private readonly _statusOf: (id: string) => Promise<LedgerReply<string | null>>;
  private readonly _appendRound: (id: string, line: string) => Promise<LedgerReply<void>>;

  public constructor(options: {
    /** 本仓在 foreman 上的工程 id；回执与幂等键要用。 */
    readonly project: string;
    /** 同一去重键已经开过条目时返回它的 id（未关闭的才算），没有返回 `null`。 */
    readonly findByDedupe: (dedupeKey: string) => Promise<LedgerReply<string | null>>;
    readonly addTask: (input: {
      readonly title: string;
      readonly body: string;
      readonly priority: string;
      readonly tags: readonly string[];
      readonly specRef: string | null;
      /** 原始去重键：写进正文标记，`findByDedupe` 按它查。 */
      readonly dedupeKey?: string;
      /** 幂等键：包里的 `idempotencyKeyOf` 生成，宿主原样放进 `Idempotency-Key` 头。 */
      readonly idempotencyKey?: string;
    }) => Promise<LedgerReply<string>>;
    readonly statusOf: (id: string) => Promise<LedgerReply<string | null>>;
    readonly appendRound: (id: string, line: string) => Promise<LedgerReply<void>>;
  }) {
    this._project = options.project;
    this._findByDedupe = options.findByDedupe;
    this._addTask = options.addTask;
    this._statusOf = options.statusOf;
    this._appendRound = options.appendRound;
  }

  public get project(): string {
    return this._project;
  }

  public findByDedupe(dedupeKey: string): Promise<LedgerReply<string | null>> {
    return this._findByDedupe(dedupeKey);
  }

  public addTask(input: {
    readonly title: string;
    readonly body: string;
    readonly priority: string;
    readonly tags: readonly string[];
    readonly specRef: string | null;
    readonly dedupeKey?: string;
    readonly idempotencyKey?: string;
  }): Promise<LedgerReply<string>> {
    return this._addTask(input);
  }

  public statusOf(id: string): Promise<LedgerReply<string | null>> {
    return this._statusOf(id);
  }

  public appendRound(id: string, line: string): Promise<LedgerReply<void>> {
    return this._appendRound(id, line);
  }
}

/** 包要的全部宿主能力。 */
export interface Host {
  /** 仓库根（绝对路径）。 */
  readonly root: string;
  readonly kv: KvPort;
  readonly git: GitPort;
  /** 派生独立 detached worktree 的口子；必填，不静默回落到主树。 */
  readonly worktree: WorktreePort;
  readonly ledger: LedgerPort;
  readonly log: EventLogPort;
  /** 建变异树之后的准备步骤（传新建的树路径；foreman 要装插件依赖；别的仓没有这一步）。缺省什么都不做。 */
  readonly prepareTree?: (worktreePath: string) => void;
  /** 一轮变异的护栏脚本（超时 + 内存上限）；缺省不套护栏，直接 `bunx`。 */
  readonly guardScript?: string;
  /**
   * stryker 车道的护栏门限覆盖（RSS 与「无进展」两条判据）；不给就取包里的缺省。
   *
   * 为什么不由包里按测试规模换算：突变体数 / 测试数不是可靠的 RSS 预测输入（同一个突变体数下
   * fixture 差异巨大），换算出来的阈值看似合理、实则危险。要更大规模时由宿主显式给值。
   */
  readonly guardPlan?: GuardPlanOverride;
}

/**
 * stryker 车道的门限覆盖：只换 `rssMb` / `stallMs` 这两个字段，不改 `GUARD_DEFAULT_PLAN` 本身。
 *
 * 缺省是 8192 MB / 1200000 ms（8 GB / 20 分钟）；非法值由包里在跑之前抛，宿主不要自己吞。
 */
export interface GuardPlanOverride {
  /** 整棵进程树 RSS 的上限（MB）。 */
  readonly rssMb?: number;
  /** 多久没有任何新输出就杀树（毫秒）。 */
  readonly stallMs?: number;
}
