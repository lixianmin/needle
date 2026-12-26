/**
 * `sag_search`：把通用 SAG 知识检索包成 pi 工具，供 agent loop 调用。
 *
 * 这个包只拿到「一组 query → 一次检索」的函数与最小结果形状，不依赖任何业务检索实现；
 * 检索范围与索引由调用方绑定（知识库 / 文档 / 笔记 / 代码等）。
 * - 一次调用收 1–8 条 query，一次交出去；
 * - 返回给模型的是标识、位置、评判分与正文（正文按码点截 512 字）；
 * - 一次调用有 15s 总时限（`SAG_DEADLINE_MS`）：到点不再开新 hop，已有结果按部分结果交出去；
 * - 检索不可用（评判失败 / 缺 key）回错误文本，不抛。
 */
import { type ToolRegistration } from "@earendil-works/pi-durable";
import { SAG_TOOL_NAME } from "./names.js";
export { SAG_TOOL_NAME };
/** 8 条：一次调用覆盖 5–8 个方向已经够；再多候选预算会被摊薄，评判也拖长。 */
export declare const MAX_QUERIES = 8;
/** 200 字：一条检索句的长度上限，超了基本是被拆坏的整段问题。 */
export declare const MAX_QUERY_CHARS = 200;
/** 512 字：一段证据进模型上下文的上限，够判断相关性，又不让几段正文吃掉整窗。 */
export declare const MAX_EVIDENCE_CHARS = 512;
/**
 * 15000ms：单次 `sag_search` 的总时限。
 *
 * 评分请求超时重试 3 次（每次 5s）叠 `rounds=2` 理论上能拖到 40s，用户不会等；
 * 到点就不开新 hop，已有结果按部分结果交出去。
 */
export declare const SAG_DEADLINE_MS = 15000;
/** 跑几轮：2 = 首轮 + 扩展词第二轮（缺省）；1 = 只跑首轮。 */
export type SagRounds = 1 | 2;
/** 检索内部三段计时。 */
export interface SagInnerTiming {
    readonly beforeJudgeMs: number;
    readonly judgeMs: number;
    readonly judgeCalls: number;
    readonly afterJudgeMs?: number;
}
/** 检索层的一条命中（最小公开形状）。 */
export interface SagSearchHit {
    readonly documentId: string;
    readonly position?: string;
    readonly score: number;
    readonly content: string;
}
/** 检索层的一次结果（最小公开形状）。 */
export interface SagSearchResult {
    readonly hits: readonly SagSearchHit[];
    readonly trace?: unknown;
    readonly truncated: boolean;
    readonly timing?: SagInnerTiming;
}
/** 一次检索调用：作用域已经钉好，只差一组查询与轮数。 */
export type SagSearch = (queries: readonly string[], rounds: SagRounds, 
/** 总时限的截止时刻（`Date.now()` 口径）：到点不再开新 hop。 */
deadlineAt?: number) => Promise<SagSearchResult>;
/** 评判失败：整轮检索不可用。`cause` 留着给日志与错误文案。 */
export declare class SearchUnavailableError extends Error {
    readonly cause: unknown;
    constructor(cause: unknown);
}
/** 候选的位置：`position` 可存页码或位置标识，能解析为数字时当页码，解析不出来按 0。 */
export declare function pageOf(position: string | undefined): number;
/** 给模型的一段证据。 */
export interface SagHit {
    readonly unitId: string;
    readonly page: number;
    readonly score: number;
    /** 正文：命中段落的原文（已按 `MAX_EVIDENCE_CHARS` 截断），不是命中的那一片。 */
    readonly text: string;
}
/** 失败的两类：检索不可用（评判 / 缺 key）与其它失败，loop 收尾时分别给文案。 */
export type SagFailure = "unavailable" | "error";
/** 一次 `sag_search` 的结果：给模型的文本 + 调用方要的 trace 与 id。 */
export interface SagOutcome {
    readonly queries: readonly string[];
    readonly rounds: SagRounds;
    readonly ok: boolean;
    readonly durationMs: number;
    readonly hits: readonly SagHit[];
    /** 给模型的文本：命中列表或一条错误说明。 */
    readonly text: string;
    /** 成功时的检索 trace。 */
    readonly trace?: unknown;
    readonly error?: string;
    readonly failure?: SagFailure;
    /** 检索内部三段计时（`sag_search` 专用；校验失败 / 闸拦下 / 检索抛错时没有）。 */
    readonly inner?: SagInnerTiming;
    /**
     * 被预算 / 计划闸拦下、没真正跑检索（回给模型的是 `BUDGET_TEXT`）。
     *
     * loop 靠它区分「闸拦下的空结果」与「真跑了但 0 命中」：后者要退还计划额度，
     * 前者没有占过额度、不能退。
     */
    readonly withheld?: boolean;
}
/** 多条 query 在文本里的写法：前端标题、`tool` 事件的 `query` 字段与审计共用一份。 */
export declare function queryLabelOf(queries: readonly string[]): string;
/** 一段命中 → 给模型看的文本：标识、位置（页码）、评判分、正文。 */
export declare function hitText(index: number, hit: SagHit): string;
/**
 * 跑一次 `sag_search`。校验与检索失败都回文本、不抛：
 * 空数组 / 超过 8 条 / 有空串 / 单条超 200 字 / rounds 越界 / 检索不可用。
 */
export declare function runSagSearch(search: SagSearch, rawQueries: readonly string[], rawRounds?: number, deadlineMs?: number): Promise<SagOutcome>;
export interface SagToolOptions {
    readonly search: SagSearch;
    /** 每次调用（含校验失败）回调一次：loop 用它发 `tool` 事件、写 `chat.tool` 审计。 */
    readonly onCall?: (outcome: SagOutcome) => void;
    /** 返回 false 时不执行检索、直接回 `BUDGET_TEXT`（loop 用来给最后一次模型调用留作答）。 */
    readonly canSearch?: () => boolean;
}
/** 预算用完时回给模型的文本：loop 用它把最后一次模型调用留给作答。 */
export declare const BUDGET_TEXT = "\u68C0\u7D22\u8F6E\u6B21\u5DF2\u7528\u5B8C\uFF0C\u8BF7\u57FA\u4E8E\u5DF2\u68C0\u7D22\u5230\u7684\u8BC1\u636E\u76F4\u63A5\u4F5C\u7B54\u3002";
declare const PARAMETERS: import("@earendil-works/pi-schema").Schema<{
    queries: string[];
    rounds?: 1 | 2 | undefined;
}>;
export declare function createSagTool(options: SagToolOptions): ToolRegistration<typeof PARAMETERS>;
//# sourceMappingURL=sag.d.ts.map