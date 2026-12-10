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
 * 台账的幂等键：`p-<project>:<sha256(project + "\0" + 原始去重键 + "\0" + 正文) 前 16 位>`，
 * **唯一一处**拼键的地方。
 *
 * 为什么必须把原始键换成指纹：`dryrun:` 键带失败用例名（中文 / 空格 / 冒号），实测 HTTP 头层直接
 * 回 `Header 'idempotency-key' has invalid value`，整条 `ledger.add` 没发出去（2026-12-10 三个仓实测）。
 * 超长键同样被拒（`invalid_idempotency_key`）；指纹把所有原始键压成固定长度的 ASCII。
 *
 * 为什么正文也进指纹：服务端把「同键、不同正文」当成重放冲突，回 422。去重键跨 head 稳定，
 * 而正文每轮都变（spec 路径里的 changeId 带时间戳），只由去重键派生就会在首单关闭后必然 422
 * （`seenKey` 只查 `todo`/`doing`，终态条目查不到）。绑定正文之后两头都对：
 * 同正文重放仍同键（崩溃重试幂等），新正文自然换键（同一存活集能开下一张单）。
 *
 * 同一原始键恒得同一个键（重放仍幂等），不同键不因截断相撞（16 位十六进制为下限）。
 * 工程 id 也进指纹：它只是可读前缀，`工程 1` 与 `工程-1` 都会被换成 `工程-1`，
 * 不带进指纹就会让两个工程撞成同一个键（评审第 1 轮 nit）。
 * **正文里的 `<!-- mutate-dedupe: … -->` 标记不动**：去重查询靠它，不靠幂等键，
 * 所以从旧口径换过来时既有条目仍能被 `findByDedupe` 找到。
 */
export declare function idempotencyKeyOf(project: string, dedupeKey: string, body: string): string;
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
