/**
 * 开单的副作用层：按「去重 → 铸目录 → 写两份文件 → 建台账 → 通知编排者」走。
 *
 * **任何一步失败都只留痕**（fail-open）：看护者是旁路，开单失败不该把合并的退出码改掉。
 * 要写什么（标题 / 正文 / spec / tasks / 通知那一行）全在纯函数层 `mutation-ticket.ts`。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changeIdOf } from "./change-id.js";
import { dedupeKeyOf, notifyPromptOf, roundLineOf, specTextOf, tasksTextOf, ticketBodyOf, ticketPriorityOf, ticketSlugOf, ticketTagsOf, ticketTitleOf, } from "./mutation-ticket.js";
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
function notOpened(step, reason) {
    return { opened: false, changeId: null, specPath: null, ledgerId: null, step, reason };
}
/** foreman-server 的幂等键上限（`Idempotency-Key` 头，超了整条 ledger.add 被拒 422）。 */
const IDEMPOTENCY_KEY_MAX = 200;
/**
 * 台账的幂等键：去重键在长度上限内原样用，超了就换成稳定的短指纹。
 *
 * 为什么必须有这一步：`dryrun:` 键带失败用例名，实测有超过 200 字符的，整条 `ledger.add`
 * 回 `invalid_idempotency_key`——目录建了、台账没条目（2026-12-07 foreman 侧实测）。
 * 短指纹用 sha256 前 32 位十六进制：同一个去重键恒得同一个键，重放仍幂等。
 * **正文里的 `<!-- mutate-dedupe: … -->` 标记不动**，去重查询靠它，不靠幂等键。
 */
export function idempotencyKeyOf(dedupeKey) {
    if (dedupeKey.length <= IDEMPOTENCY_KEY_MAX) {
        return dedupeKey;
    }
    return `sha256:${createHash("sha256").update(dedupeKey).digest("hex").slice(0, 32)}`;
}
/** 开一张单（或往既有单追加一轮）。 */
export async function openTicket(request) {
    const { facts, ports } = request;
    const key = dedupeKeyOf(facts);
    let existing;
    try {
        existing = await ports.seenKey(key);
    }
    catch (error) {
        request.note(`开单去重读不到（${messageOf(error)}）：本轮不开单`);
        return notOpened("ledger", messageOf(error));
    }
    if (existing !== null) {
        const appended = await ports.appendRound({
            ledgerId: existing,
            round: roundLineOf(facts, request.now),
        });
        request.note(appended.ok
            ? `同一去重键已有条目 ${existing}：本轮追加一行，不另开单`
            : `追加轮次失败（${appended.reason}）：条目 ${existing} 未更新`);
        return {
            opened: false,
            changeId: null,
            specPath: null,
            ledgerId: existing,
            step: appended.ok ? null : "ledger",
            reason: appended.ok ? null : appended.reason,
        };
    }
    const changeId = changeIdOf(request.now, ticketSlugOf(facts));
    const specPath = join(hostSpecsDir(request), changeId, "spec.md");
    const wrote = ports.writeDocs({
        specPath,
        tasksPath: join(hostSpecsDir(request), changeId, "tasks.md"),
        specText: specTextOf({ facts, id: changeId, now: request.now }),
        tasksText: tasksTextOf({ facts, id: changeId }),
    });
    if (wrote !== null) {
        return notOpened("docs", wrote);
    }
    const created = await ports.createLedger({
        title: ticketTitleOf(facts),
        body: ticketBodyOf({ facts, specPath }),
        specRef: specPath,
        key: idempotencyKeyOf(key),
        priority: ticketPriorityOf(facts),
        tags: ticketTagsOf(facts),
    });
    if (created.id === null) {
        return notOpened("ledger", created.failure ?? "台账没回 id");
    }
    if (request.agentId !== null) {
        const failure = ports.notify(request.agentId, notifyPromptOf({ facts, specPath, changeId, ledgerId: created.id }));
        if (failure !== null) {
            request.note(`通知编排者失败（${failure}）：条目 ${created.id} 已开`);
            return {
                opened: true,
                changeId,
                specPath,
                ledgerId: created.id,
                step: "notify",
                reason: failure,
            };
        }
    }
    request.note(`已开单 ${changeId}（台账 ${created.id}）`);
    return { opened: true, changeId, specPath, ledgerId: created.id, step: null, reason: null };
}
/** 规格目录：宿主没配就用 `docs/specs`（与 teacher / foreman 一致）。 */
function hostSpecsDir(request) {
    return request.specsDir ?? "docs/specs";
}
/**
 * 生产口子：去重与开单走宿主的台账，文件落到仓库里，通知走 `paseo send`。
 *
 * `paseo` 不在时通知失败只留痕：看护者是旁路，不该因为 CLI 缺失整轮报错。
 */
export function ticketPorts(host) {
    return {
        async seenKey(key) {
            const reply = await host.ledger.findByDedupe(key);
            return reply.ok ? reply.value : null;
        },
        writeDocs(input) {
            try {
                mkdirSync(join(host.root, input.specPath, ".."), { recursive: true });
                writeFileSync(join(host.root, input.specPath), input.specText);
                writeFileSync(join(host.root, input.tasksPath), input.tasksText);
                return null;
            }
            catch (error) {
                return `写文件失败：${messageOf(error)}`;
            }
        },
        async createLedger(input) {
            const reply = await host.ledger.addTask({
                title: input.title,
                body: input.body,
                priority: input.priority,
                tags: input.tags,
                specRef: input.specRef,
                dedupeKey: input.key,
            });
            return reply.ok
                ? { id: reply.value }
                : { id: null, failure: reply.reason };
        },
        async appendRound(input) {
            const reply = await host.ledger.appendRound(input.ledgerId, input.round);
            return reply.ok ? { ok: true } : { ok: false, reason: reply.reason };
        },
        notify(agentId, prompt) {
            const result = spawnSync("paseo", ["send", agentId, "--no-wait", "--prompt", prompt], {
                encoding: "utf8",
            });
            return result.status === 0 ? null : `paseo send 退出码 ${String(result.status)}`;
        },
    };
}
