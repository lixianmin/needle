/**
 * SAG 检索内核的数据形状：候选、扩展词、待灌文档与检索参数。
 *
 * 对外行为由具体类提供，这里的类型只描述数据形状。
 */
/** 一条检索候选：一个片段（chunk）。 */
export type Candidate = {
    /** 片段的稳定 id：库里 `chunks.id` 的字符串形式。 */
    id: string;
    /** 文档 id：对外的文档标识。 */
    documentId: string;
    /** 这一片所属的 unit：按父 unit 去重时以它为准。 */
    parentUnitId: string;
    title: string;
    heading: string;
    content: string;
    /** 可选来源（文档 meta 里的 `source`）。 */
    source?: string;
    /** 可选位置（片段自己的 `position`）。 */
    position?: string;
    /** FTS5 `bm25(chunk_fts,2,2,1)` 的原分：越负越相关。 */
    bm25: number;
    /** 证据分：来自 `noul` 概率，0～1。 */
    score: number;
    /** 上一轮证据分：第二轮评判时放进 state。 */
    previousScore?: number;
    /** 本轮排序里的原始位次：同分时的第二关键字。 */
    order: number;
    /** 文档指纹：调用方判缓存失效用。 */
    hash: string;
};
/** 扩展词：从种子片段里抽出来的候选查询词。 */
export type Term = {
    term: string;
    kind: "word" | "name_phrase";
    score: number;
};
/** 文档片段：`body` 是原文，索引用 Tokenizer 另外归一。 */
export type ChunkInput = {
    heading?: string;
    body: string;
    ord?: number;
    position?: string;
};
/** 一篇待灌入的文档。 */
export type DocumentInput = {
    docKey: string;
    title: string;
    hash?: string;
    meta?: Readonly<Record<string, unknown>>;
    chunks: readonly ChunkInput[];
};
/** 检索参数：缺省值照抄 sag-wiki 的 `Retrieval::default()`。 */
export type RetrievalOptions = {
    candidateK: number;
    seedK: number;
    expansionTermLimit: number;
    maxHops: number;
    topK: number;
    /**
     * 灌库时的切片目标字符数：切片器按它切片段（范围 400～12000）。
     * 消费者是 `chunker.ts` 的 `chunkOf`（缺省 512）。
     */
    chunkChars: number;
};
/** 缺省组合：50 / 10 / 20 / 1（两轮）/ 10 / 512。 */
export declare const DEFAULT_RETRIEVAL: RetrievalOptions;
/**
 * 一轮为什么没拿到判定结果：到点不开新轮 / 到点被掐 / 评判失败。
 * 正常轮次不写这个键——缺键是「这一轮跑完了」，不是「这一轮没事」。
 */
export type HopFailure = "deadline" | "timeout" | "error";
/**
 * 检索内部三段计时（毫秒整数）：
 * - `beforeJudgeMs`：进入检索 → 第一次 judge 调用开始（切词 / FTS 召回等）；
 * - `judgeMs`：judge 调用实际耗时累加（多次则累加，次数看 `judgeCalls`）；
 * - `afterJudgeMs`：judge 之后到工具返回的剩余时间（含轮次间的整理与结果组装）。
 * 三段相加等于工具 durationMs；没有 judge 调用时全段都记在 `beforeJudgeMs`。
 */
export type SagInnerTiming = {
    readonly beforeJudgeMs: number;
    readonly judgeMs: number;
    readonly afterJudgeMs: number;
    readonly judgeCalls: number;
};
/** 一条 System One 请求里的问题。 */
export type SystemOneQuestion = {
    type: "noul" | "choice" | "score";
    instructions?: Readonly<Record<string, unknown>>;
    criteria?: {
        readonly true: string;
        readonly false: string;
    };
    choices?: readonly string[];
};
/** 一批问题：键是答案的键（`answers.<key>`）。 */
export type SystemOneQuestions = Readonly<Record<string, SystemOneQuestion>>;
/** `noul` 的结果：键与「是」的概率。 */
export type NoulAnswer = {
    key: string;
    truth: number;
};
/** 一次评判请求的可选控制项。 */
export type SystemOneRequestOptions = {
    readonly deadlineAt?: number;
    readonly onAttempt?: () => void;
    readonly requestId?: string;
};
/** 一轮检索的 trace。 */
export type HopTrace = {
    hop: number;
    candidates: readonly string[];
    /** 本轮候选的快照（已带评判分）。 */
    details: readonly Candidate[];
    terms: readonly Term[];
    evidence: readonly string[];
    /** 超出单条上下文预算、被跳过评判的候选 id：这些 id 不会进 `hits`。 */
    skipped: readonly string[];
    /** 这一轮从开始评到结束的毫秒数。 */
    durationMs: number;
    /** 这一轮没拿到判定结果的原因；正常轮次不写。 */
    reason?: HopFailure;
    /** 这一轮实际发出的评判请求数。 */
    attempts?: number;
};
//# sourceMappingURL=types.d.ts.map