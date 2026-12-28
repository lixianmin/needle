/** KV 里待跑队列键名前缀。完整键带工程 id：同一个 foreman 服务上多个仓共用一份 KV。 */
export const PENDING_KEY = "mutation.pending";
/** 待跑队列上限：再多说明 main 推得比看护跑得快，留最近 8 个够追。 */
export const PENDING_MAX = 8;
/** 某个仓的待跑队列键：`mutation.pending.<project>`。 */
export function pendingKeyOf(project) {
    return `${PENDING_KEY}.${project}`;
}
/** 把 KV 里的原文解析成 sha 数组：空值算空队列，形状不对算失败。 */
export function parsePending(raw) {
    if (raw === null || raw.trim() === "") {
        return { ok: true, shas: [] };
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        return { ok: false, reason: "不是 JSON" };
    }
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
        return { ok: false, reason: "不是字符串数组" };
    }
    const seen = new Set();
    const shas = [];
    for (const sha of parsed) {
        if (sha !== "" && !seen.has(sha)) {
            seen.add(sha);
            shas.push(sha);
        }
    }
    return { ok: true, shas };
}
/** 读待跑队列。 */
export async function readPending(host) {
    const key = pendingKeyOf(host.ledger.project);
    const reply = await host.kv.read(key);
    if (!reply.ok) {
        return { ok: false, reason: `${key} 读不出来：${reply.reason}` };
    }
    const parsed = parsePending(reply.value);
    return parsed.ok ? parsed : { ok: false, reason: `${key} ${parsed.reason}` };
}
/** 写待跑队列；成功返回 `null`，失败返回原因。 */
export async function writePending(host, shas) {
    const key = pendingKeyOf(host.ledger.project);
    const reply = await host.kv.set(key, JSON.stringify(shas), {});
    if (!reply.ok) {
        return reply.reason;
    }
    return reply.value ? null : "foreman KV 没写进去";
}
/** 纯计算：把 sha 追加进队列（去重；超限丢最旧，可能一次丢多个）。 */
export function appendedPending(shas, sha) {
    if (sha === "" || shas.includes(sha)) {
        return { shas, added: false, dropped: [] };
    }
    const next = [...shas, sha];
    const dropped = [];
    while (next.length > PENDING_MAX) {
        const oldest = next.shift();
        if (oldest !== undefined) {
            dropped.push(oldest);
        }
    }
    return { shas: next, added: true, dropped };
}
/** 读 → 追加 → 写；读失败时不覆盖既有队列（免得把待跑项抹掉）。 */
export async function enqueuePending(host, sha) {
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
export async function dequeuePending(host, sha) {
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
