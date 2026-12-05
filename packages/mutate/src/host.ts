/**
 * 宿主口子：包里只放判定与文案，碰外部世界的那点事从这里进。
 *
 * 三个口子对应三种事实：KV 里那把单槽锁、仓里的 git 状态、台账里的条目。
 * 为什么要口子而不是「包里自己连 foreman」：包要同时被 foreman 与 teacher 用，
 * 两者的传输层（`webx` / fetch）与身份来源不一样；判定留在包里，传输留给宿主。
 */

/** 一次 KV 动作的回执：要么带值，要么带一句能照抄排查的原因。不抛。 */
export type KvReply<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

/** KV 的最小面：读、写（可选 nx / ttl）、删。地址只用于回执里的排查提示。 */
export interface KvPort {
  readonly setUrl: string;
  readonly deleteUrl: string;
  readUrl(key: string): string;
  read(key: string): Promise<KvReply<string | null>>;
  set(
    key: string,
    value: string,
    options: { readonly nx?: boolean; readonly ttlSeconds?: number },
  ): Promise<KvReply<boolean>>;
  del(key: string): Promise<KvReply<boolean>>;
}

/** git 的最小面：公共目录、HEAD、是不是主工作树、相对基线改过的文件。 */
export interface GitPort {
  commonDir(root: string): string;
  head(root: string): string;
  isMainWorktree(root: string): boolean;
  changedFiles(root: string, base: string): string[];
}

/** 一条链路日志事件：宿主的 sink 决定落到哪里（文件 / spool / no-op）。 */
export interface EventLogPort {
  emit(proc: string, event: { readonly lane: string } & Readonly<Record<string, unknown>>): void;
}

/** 台账条目的最小面：按幂等键查重、开一条、追加一轮。 */
export interface LedgerPort {
  /** 这个键当初那条记录；`null` = 没记过或读不到。 */
  seenKey(key: string): boolean;
  lookup(key: string): { readonly id: string | null; readonly status?: string | null } | null;
  add(input: {
    readonly title: string;
    readonly body: string;
    readonly priority: string;
    readonly tags: readonly string[];
    readonly specRef: string | null;
  }): { readonly id: string | null; readonly failure?: string };
  updateStatus?(
    id: string,
    status: string,
  ): { readonly ok: boolean; readonly reason?: string };
  readonly project: string;
}

/** 起单骨架：宿主写 `docs/specs/<id>/spec.md` 与 `tasks.md`，返回 id。 */
export interface ChangeNewPort {
  run(slug: string, options: { readonly root: string; readonly now: number }): {
    readonly id: string | null;
    readonly failure?: string;
  };
}

/** 包要的全部宿主能力。 */
export interface Host {
  /** 仓库根（绝对路径）。 */
  readonly root: string;
  readonly kv: KvPort;
  readonly git: GitPort;
  readonly ledger: LedgerPort;
  readonly log: EventLogPort;
  readonly changeNew: ChangeNewPort;
}
