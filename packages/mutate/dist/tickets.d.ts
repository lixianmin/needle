import type { Host } from "./host.js";
import { type TicketFacts } from "./mutation-ticket.js";
/** 开单要用的全部副作用口子。用例逐项注入替身，`openTicket` 自己不碰网络与进程。 */
export interface TicketPorts {
    /** 这个去重键已经开过条目时返回它的 id，没有返回 `null`。 */
    seenKey(key: string): Promise<string | null>;
    /** 写两份文件；成功返回 `null`，否则原因。 */
    writeDocs(input: {
        readonly specPath: string;
        readonly tasksPath: string;
        readonly specText: string;
        readonly tasksText: string;
    }): string | null;
    createLedger(input: {
        readonly title: string;
        readonly body: string;
        readonly specRef: string;
        readonly key: string;
        readonly priority: string;
        readonly tags: readonly string[];
    }): Promise<{
        readonly id: string | null;
        readonly failure?: string;
    }>;
    /** 往同一键的既有条目正文追加一轮。 */
    appendRound(input: {
        readonly ledgerId: string;
        readonly round: string;
    }): Promise<{
        readonly ok: true;
    } | {
        readonly ok: false;
        readonly reason: string;
    }>;
    /** 通知编排者；成功返回 `null`，否则原文。 */
    notify(agentId: string, prompt: string): string | null;
}
export interface TicketResult {
    readonly opened: boolean;
    readonly changeId: string | null;
    readonly specPath: string | null;
    readonly ledgerId: string | null;
    /** 卡住的步骤；`null` = 没失败（含去重跳过）。 */
    readonly step: "change" | "docs" | "ledger" | "notify" | "unknown" | null;
    readonly reason: string | null;
}
interface TicketRequest {
    readonly facts: TicketFacts;
    readonly now: number;
    /** `PASEO_AGENT_ID`：拿不到就是 `null`，**不编 id**。 */
    readonly agentId: string | null;
    readonly ports: TicketPorts;
    readonly note: (line: string) => void;
    /** 规格目录（仓库相对）；缺省 `docs/specs`。 */
    readonly specsDir?: string;
}
/**
 * 台账的幂等键：去重键在长度上限内原样用，超了就换成稳定的短指纹。
 *
 * 为什么必须有这一步：`dryrun:` 键带失败用例名，实测有超过 200 字符的，整条 `ledger.add`
 * 回 `invalid_idempotency_key`——目录建了、台账没条目（2026-12-07 foreman 侧实测）。
 * 短指纹用 sha256 前 32 位十六进制：同一个去重键恒得同一个键，重放仍幂等。
 * **正文里的 `<!-- mutate-dedupe: … -->` 标记不动**，去重查询靠它，不靠幂等键。
 */
export declare function idempotencyKeyOf(dedupeKey: string): string;
/** 开一张单（或往既有单追加一轮）。 */
export declare function openTicket(request: TicketRequest): Promise<TicketResult>;
/**
 * 生产口子：去重与开单走宿主的台账，文件落到仓库里，通知走 `paseo send`。
 *
 * `paseo` 不在时通知失败只留痕：看护者是旁路，不该因为 CLI 缺失整轮报错。
 */
export declare function ticketPorts(host: Host): TicketPorts;
/**
 * 缺注入时的开单口子：**只把动作记进 `kick.log`，不 spawn、不写文件**。
 *
 * 为什么不复用 {@link ticketPorts}：那里会 `spawnSync paseo send`、会往仓库里写 spec 与 tasks。
 * 用例跑 kick 时漏了注入，等于让测试真的发通知、真的开单（2026-12-07 实测发了十几条）。
 * 护栏必须是「默认拿不到外发口子」这种构造性质：变异体翻的正是 `if (isTest)` 那类运行期判断。
 */
export declare function logOnlyTicketPorts(note: (line: string) => void): TicketPorts;
export {};
