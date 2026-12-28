/**
 * 待跑队列：锁忙时记下主树 HEAD，锁释放后按 FIFO 补跑。
 *
 * 键是 `mutation.pending.<project>`，值是 JSON 字符串数组（sha）；去重、上限
 * {@link PENDING_MAX}，超限丢最旧。队列只存都不存在的历史 sha 靠调度侧按
 * `revParse` 与基线祖先关系丢弃，这里只管读写与容量。
 */
import type { Host } from "./host.js";

/** KV 里待跑队列键名前缀。完整键带工程 id：同一个 foreman 服务上多个仓共用一份 KV。 */
export const PENDING_KEY = "mutation.pending";

/** 待跑队列上限：再多说明 main 推得比看护跑得快，留最近 8 个够追。 */
export const PENDING_MAX = 8;

/** 某个仓的待跑队列键：`mutation.pending.<project>`。 */
export function pendingKeyOf(project: string): string {
  return `${PENDING_KEY}.${project}`;
}

/** 读队列的结果：解析失败也落 reason，不抛。 */
export type PendingRead =
  | { readonly ok: true; readonly shas: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** 入队的结果：added 表示真写进去了；dropped 是因超限被丢的最旧 sha。 */
export interface PendingAdd {
  readonly added: boolean;
  readonly dropped: readonly string[];
  readonly shas: readonly string[];
  readonly failure: string | null;
}

/** 出队的结果：removed 表示队列里原来有它。 */
export interface PendingRemove {
  readonly removed: boolean;
  readonly failure: string | null;
}

/** 把 KV 里的原文解析成 sha 数组：空值算空队列，形状不对算失败。 */
export function parsePending(raw: string | null): PendingRead {
  if (raw === null || raw.trim() === "") {
    return { ok: true, shas: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { ok: false, reason: "不是 JSON" };
  }

  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
    return { ok: false, reason: "不是字符串数组" };
  }

  const seen = new Set<string>();
  const shas: string[] = [];
  for (const sha of parsed as readonly string[]) {
    if (sha !== "" && !seen.has(sha)) {
      seen.add(sha);
      shas.push(sha);
    }
  }

  return { ok: true, shas };
}

/** 读待跑队列。 */
export async function readPending(host: Host): Promise<PendingRead> {
  const key = pendingKeyOf(host.ledger.project);
  const reply = await host.kv.read(key);
  if (!reply.ok) {
    return { ok: false, reason: `${key} 读不出来：${reply.reason}` };
  }

  const parsed = parsePending(reply.value);

  return parsed.ok ? parsed : { ok: false, reason: `${key} ${parsed.reason}` };
}

/** 写待跑队列；成功返回 `null`，失败返回原因。 */
export async function writePending(host: Host, shas: readonly string[]): Promise<string | null> {
  const key = pendingKeyOf(host.ledger.project);
  const reply = await host.kv.set(key, JSON.stringify(shas), {});
  if (!reply.ok) {
    return reply.reason;
  }

  return reply.value ? null : "foreman KV 没写进去";
}

/** 纯计算：把 sha 追加进队列（去重；超限丢最旧，可能一次丢多个）。 */
export function appendedPending(
  shas: readonly string[],
  sha: string,
): { readonly shas: readonly string[]; readonly added: boolean; readonly dropped: readonly string[] } {
  if (sha === "" || shas.includes(sha)) {
    return { shas, added: false, dropped: [] };
  }

  const next = [...shas, sha];
  const dropped: string[] = [];
  while (next.length > PENDING_MAX) {
    const oldest = next.shift();
    if (oldest !== undefined) {
      dropped.push(oldest);
    }
  }

  return { shas: next, added: true, dropped };
}

/** 读 → 追加 → 写；读失败时不覆盖既有队列（免得把待跑项抹掉）。 */
export async function enqueuePending(host: Host, sha: string): Promise<PendingAdd> {
  const read = await readPending(host);
  if (!read.ok) {
    return { added: false, dropped: [], shas: [], failure: read.reason };
  }

  const appended = appendedPending(read.shas, sha);
  if (!appended.added) {
    return { added: false, dropped: [], shas: read.shas, failure: null };
  }

  const failure = await writePending(host, appended.shas);
  if (failure !== null) {
    return { added: false, dropped: [], shas: read.shas, failure };
  }

  return { added: true, dropped: appended.dropped, shas: appended.shas, failure: null };
}

/** 读 → 移除指定 sha → 写；队列里本来没有它就不写。 */
export async function dequeuePending(host: Host, sha: string): Promise<PendingRemove> {
  const read = await readPending(host);
  if (!read.ok) {
    return { removed: false, failure: read.reason };
  }

  if (!read.shas.includes(sha)) {
    return { removed: false, failure: null };
  }

  const remaining = read.shas.filter((item) => item !== sha);

  return { removed: true, failure: await writePending(host, remaining) };
}
