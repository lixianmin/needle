/**
 * SAG2 全语料复现的检索运行器：建索引、两种检索臂（SAG2 / shallow-2）与 token 估量。
 *
 * 纯逻辑尽量放这里，CLI 在 `run.ts`；测试用内存 `FtsStore` 与假评判器直接跑两臂。
 */
import { createHash } from "node:crypto";

import {
  AgenticSearch,
  CRITERION,
  type Candidate,
  chunkOf,
  FALSE_CRITERION,
  FtsStore,
  type IndexProgress,
  type Judge,
  rank,
  type RetrievalOptions,
  SAG_DEADLINE_MS,
  SCORE_NOTE,
  TRUE_CRITERION,
} from "@needle/ai/node";
import type { LlmClient } from "../../../core/llm/client.ts";
import type { Sag2Dataset } from "./data.ts";

/** 论文口径的检索参数：candidateK 100 / seedK 10 / expansion 20 / maxHops 2 / chunk 2200。 */
export const SAG2_PROTOCOL: RetrievalOptions = {
  candidateK: 100,
  seedK: 10,
  expansionTermLimit: 20,
  maxHops: 2,
  topK: 100,
  chunkChars: 2200,
};

/** 生产 `retrieval.systemone.max_candidates` 缺省 24：shallow-2 每次单轮检索按这个召回上限。 */
export const PRODUCTION_CANDIDATE_K = 24;

/** shallow-2：最多两次单轮检索，每次 maxHops=0；召回上限按生产配置 24。 */
export const SHALLOW2_PROTOCOL: RetrievalOptions = {
  ...SAG2_PROTOCOL,
  candidateK: PRODUCTION_CANDIDATE_K,
  topK: PRODUCTION_CANDIDATE_K,
  maxHops: 0,
};

export type Sag2Arm = "sag2" | "shallow-2" | "shallow-2-rewrite";

/** 改写用聊天模型：固定 deepseek-flash，temperature 0，短输出。 */
export const REWRITE_MODEL = "deepseek-flash";
export const REWRITE_MAX_QUERY_CHARS = 200;
/** 交给模型的是第一轮 top-10 证据（与生产 sag_search 返回给模型的 hits 数一致）。 */
export const REWRITE_EVIDENCE_LIMIT = 10;
/** 每条证据正文截断到 512 字（与生产 sag_search 返回给模型的正文截断同口径）。 */
export const REWRITE_EVIDENCE_TEXT_CHARS = 512;
/** 输出上限 256 token：够写 JSON 包裹的一条 ≤200 字 query，又不让模型长篇解释。 */
export const REWRITE_MAX_TOKENS = 256;
export const REWRITE_PROMPT_VERSION = "shallow2-rewrite-v1";

/** 固定的系统提示词：判断是否已有完整答案；否则指代消解 + 桥接实体/术语，输出一条 query。 */
export const REWRITE_SYSTEM_PROMPT =
  "你是检索查询改写器。根据原始问题和第一轮检索到的证据片段，判断证据是否已经完整回答原始问题。" +
  '如果证据已经完整回答问题：输出 {"query": ""}。' +
  "如果证据不完整：做指代消解，并从证据的标题、小标题和正文里提取桥接实体或关键术语（可做同义或跨语言改写），" +
  "把原始问题改写成一条适合下一跳检索的查询。" +
  '只输出一个 JSON 对象，格式为 {"query": "..."}；query 不超过 200 个字符，不要输出多条，不要解释。';

export interface MeterStats {
  inputTokens: number;
  outputTokens: number;
  calls: number;
  candidates: number;
}

export interface MeteredJudge {
  readonly judge: Judge;
  readonly stats: MeterStats;
}

export interface QuestionRun {
  readonly arm: Sag2Arm;
  readonly id: string;
  readonly question: string;
  readonly retrievedDocs: readonly string[];
  readonly elapsedMs: number;
  readonly truncated: boolean;
  readonly sagSearchCalls: number;
  readonly hopCount: number;
  readonly judgeCalls: number;
  readonly judgeAttempts: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly rewriteCalls: number;
  readonly rewriteInputTokens: number;
  readonly rewriteOutputTokens: number;
  readonly rewriteFallback: boolean;
  readonly rewriteUsageEstimated: boolean;
  readonly rewrittenQuery: string;
  readonly rewriteError?: string;
  readonly error?: string;
}

/** 一次 LLM 改写的结果：回退时 query 是原问题，calls/token 仍记账。 */
export interface RewriteOutcome {
  readonly query: string;
  readonly fallback: boolean;
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly usageEstimated: boolean;
  readonly error?: string;
}

export type QueryRewriter = (
  question: string,
  evidence: readonly Candidate[],
) => Promise<RewriteOutcome>;

/** 与 `prompt-lang-ab.ts` 同口径的加权 token 估算：ASCII 记 1/4，非 ASCII 记 1。 */
export function weightedTokenCount(text: string): number {
  let total = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    total += codePoint <= 0x7f ? 0.25 : 1;
  }

  return Math.ceil(total);
}

/** 构造与 `judge.ts` 同形的 state 文本（token 估算用）。 */
function stateTextOf(query: string, evidence: readonly Candidate[]): string {
  const passages = evidence.map((candidate) => {
    const passage: Record<string, unknown> = {
      title: candidate.title,
      passage: candidate.content,
    };
    if (candidate.heading !== "") {
      passage.heading = candidate.heading;
    }

    // Stryker disable next-line ConditionalExpression: JSON.stringify 丢弃 undefined 值，多塞 previous_jev_score: undefined 不改序列化，下游 some 按同值判，等价
    if (candidate.previousScore !== undefined) {
      passage.previous_jev_score = candidate.previousScore;
    }

    return passage;
  });
  const state: Record<string, unknown> = {
    original_question: query,
    previously_retrieved_evidence: passages,
  };
  if (passages.some((passage) => passage.previous_jev_score !== undefined)) {
    state.evidence_score_note = SCORE_NOTE;
  }

  return JSON.stringify(state);
}

/** 估一次 judge 调用的输入/输出 token（按与生产同形的请求体算）。 */
export function estimateJudgeTokens(
  model: string,
  query: string,
  candidates: readonly Candidate[],
  evidence: readonly Candidate[],
): { input: number; output: number; state: number } {
  const state = stateTextOf(query, evidence);
  const questions: Record<string, unknown> = {};
  for (const candidate of candidates) {
    const instructions: Record<string, unknown> = {
      question: CRITERION,
      candidate_title: candidate.title,
      candidate_passage: candidate.content,
    };
    if (candidate.heading !== "") {
      instructions.candidate_heading = candidate.heading;
    }

    questions[`candidate_${candidate.id}`] = {
      type: "noul",
      instructions,
      criteria: { true: TRUE_CRITERION, false: FALSE_CRITERION },
    };
  }

  const text = JSON.stringify({ model, state, questions });
  return {
    input: weightedTokenCount(text),
    // 每条响应是一个很小的 `{type,noul}` 对象，按 16 token 估算（与提示词 A/B 报告同口径）。
    output: 16 * candidates.length,
    state: weightedTokenCount(state),
  };
}

/** 包一层 judge：记每次判定的估算 token 与尝试次数，不改请求与返回。 */
export function meteredJudge(inner: Judge, model = "jev-1.14"): MeteredJudge {
  const stats: MeterStats = { inputTokens: 0, outputTokens: 0, calls: 0, candidates: 0 };
  const judge: Judge = {
    async judge(query, candidates, evidence, options) {
      const estimate = estimateJudgeTokens(model, query, candidates, evidence);
      try {
        const result = await inner.judge(query, candidates, evidence, options);
        const attempts = result.attempts ?? 1;
        // 分批评判时题库文本只算一遍，额外的 HTTP 尝试只重复 state（不重复乘整批候选）。
        stats.inputTokens += estimate.input + Math.max(0, attempts - 1) * estimate.state;
        stats.outputTokens += estimate.output;
        stats.calls += attempts;
        stats.candidates += candidates.length;
        return result;
      } catch (error) {
        const attempts = (error as { readonly attempts?: unknown } | null)?.attempts;
        // Stryker disable next-line ConditionalExpression: 左支 typeof 已把类型兜住，isFinite 恒真侧为等价突变；&&→|| 侧由 NaN / "x" 用例杀死
        const count = typeof attempts === "number" && Number.isFinite(attempts) ? attempts : 1;
        stats.inputTokens += estimate.input + Math.max(0, count - 1) * estimate.state;
        stats.outputTokens += estimate.output;
        stats.calls += count;
        stats.candidates += candidates.length;
        throw error;
      }
    },
  };

  return { judge, stats };
}

/** 候选 → 去重后的全文档串（评测单位，与上游 `unique_documents` 同口径）。 */
export function uniqueDocsOf(
  candidates: readonly Candidate[],
  docByKey: ReadonlyMap<string, string>,
): string[] {
  const seen = new Set<string>();
  const docs: string[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.documentId)) {
      continue;
    }

    seen.add(candidate.documentId);
    const fullDoc = docByKey.get(candidate.documentId);
    if (fullDoc !== undefined) {
      docs.push(fullDoc);
    }
  }

  return docs;
}

/** 建或复用 FtsStore 索引：签名一致就跳过；不同就把旧文档清掉重建。 */
export async function buildIndex(
  dataset: Sag2Dataset,
  path: string,
  options: { readonly chunkChars?: number; readonly log?: (line: string) => void } = {},
): Promise<FtsStore> {
  const chunkChars = options.chunkChars ?? SAG2_PROTOCOL.chunkChars;
  const log = options.log ?? (() => undefined);
  const store = new FtsStore({ path, language: "en" });
  const hash = createHash("sha256");
  for (const doc of dataset.docs) {
    hash.update(doc.docKey);
    hash.update("\0");
    hash.update(doc.fullDoc);
    hash.update("\0");
  }

  hash.update(`chunkChars=${String(chunkChars)}`);
  const signature = hash.digest("hex");
  const progress = store.progressOf(dataset.name);
  if (progress !== null && progress.status === "done" && progress.signature === signature) {
    log(`${dataset.name}: 复用已有索引 ${path}`);
    return store;
  }

  const total = dataset.docs.length;
  const batchSize = 200;
  let done = 0;
  for (let start = 0; start < total; start += batchSize) {
    const batch = dataset.docs.slice(start, start + batchSize);
    const documents = batch.map((doc) => ({
      docKey: doc.docKey,
      title: doc.title,
      hash: signature,
      chunks: chunkOf({ text: doc.text, chunkChars }),
    }));
    const prepared = store.prepareBatch(documents);
    done += batch.length;
    const progressRow: IndexProgress = {
      bookKey: dataset.name,
      signature,
      totalUnits: total,
      doneUnits: done,
      // Stryker disable next-line StringLiteral: building 是构建中状态，构建结束后必被末尾 saveProgress("done") 覆盖，外部不可观测
      status: "building",
      updatedAt: new Date().toISOString(),
    };
    store.writeBatch(prepared, progressRow);
    if (done === total || Math.floor(done / batchSize) % 20 === 0) {
      log(`${dataset.name}: 索引 ${String(done)}/${String(total)} 篇`);
    }
  }

  store.removeStale(dataset.docs.map((doc) => doc.docKey));
  store.saveProgress({
    bookKey: dataset.name,
    signature,
    totalUnits: total,
    doneUnits: total,
    status: "done",
    updatedAt: new Date().toISOString(),
  });
  log(`${dataset.name}: 索引完成，${String(store.chunkCount())} 个片段`);
  return store;
}

/** 跑一题的 SAG2（两轮扩展；参数按 protocol）。 */
export async function runSag2Question(
  store: FtsStore,
  judge: Judge,
  question: string,
  id: string,
  docByKey: ReadonlyMap<string, string>,
  protocol: RetrievalOptions = SAG2_PROTOCOL,
  options: { readonly deadlineMs?: number; readonly model?: string } = {},
): Promise<QuestionRun> {
  const started = performance.now();
  const meter = meteredJudge(judge, options.model);
  const deadlineAt = Date.now() + (options.deadlineMs ?? SAG_DEADLINE_MS);
  const result = await new AgenticSearch({
    store,
    judge: meter.judge,
    retrieval: protocol,
    deadlineAt,
  }).search([question]);
  const docs = uniqueDocsOf(result.hits, docByKey).slice(0, 10);
  const attempts = result.trace.hops.reduce((sum, hop) => sum + (hop.attempts ?? 0), 0);
  return {
    arm: "sag2",
    id,
    question,
    retrievedDocs: docs,
    elapsedMs: Math.round(performance.now() - started),
    truncated: result.truncated,
    sagSearchCalls: 1,
    hopCount: result.trace.hops.length,
    judgeCalls: result.trace.judgeCalls,
    judgeAttempts: attempts,
    inputTokens: meter.stats.inputTokens,
    outputTokens: meter.stats.outputTokens,
    rewriteCalls: 0,
    rewriteInputTokens: 0,
    rewriteOutputTokens: 0,
    rewriteFallback: false,
    rewriteUsageEstimated: false,
    rewrittenQuery: "",
  };
}

/** 跑一题的 shallow-2：两次单轮检索（第二次排除第一次已判过的片段），合并后按分排序取前 10 文档。 */
export async function runShallow2Question(
  store: FtsStore,
  judge: Judge,
  question: string,
  id: string,
  docByKey: ReadonlyMap<string, string>,
  protocol: RetrievalOptions = SHALLOW2_PROTOCOL,
  options: { readonly deadlineMs?: number; readonly model?: string } = {},
): Promise<QuestionRun> {
  const started = performance.now();
  const meter = meteredJudge(judge, options.model);
  const deadlineMs = options.deadlineMs ?? SAG_DEADLINE_MS;
  const single = { ...protocol, maxHops: 0 };
  const first = await new AgenticSearch({
    store,
    judge: meter.judge,
    retrieval: single,
    deadlineAt: Date.now() + deadlineMs,
  }).search([question]);
  const excludeIds = new Set(first.hits.map((candidate) => candidate.id));
  const second = await new AgenticSearch({
    store,
    judge: meter.judge,
    retrieval: single,
    deadlineAt: Date.now() + deadlineMs,
  }).search([question], { excludeIds });
  const docs = uniqueDocsOf(rank([...first.hits, ...second.hits]), docByKey).slice(0, 10);
  const attempts =
    first.trace.hops.reduce((sum, hop) => sum + (hop.attempts ?? 0), 0) +
    second.trace.hops.reduce((sum, hop) => sum + (hop.attempts ?? 0), 0);
  return {
    arm: "shallow-2",
    id,
    question,
    retrievedDocs: docs,
    elapsedMs: Math.round(performance.now() - started),
    truncated: first.truncated || second.truncated,
    sagSearchCalls: 2,
    hopCount: first.trace.hops.length + second.trace.hops.length,
    judgeCalls: first.trace.judgeCalls + second.trace.judgeCalls,
    judgeAttempts: attempts,
    inputTokens: meter.stats.inputTokens,
    outputTokens: meter.stats.outputTokens,
    rewriteCalls: 0,
    rewriteInputTokens: 0,
    rewriteOutputTokens: 0,
    rewriteFallback: false,
    rewriteUsageEstimated: false,
    rewrittenQuery: "",
  };
}

/** 证据列表 → 改写提示词正文：score / title / heading / text（截断 512 字）。 */
export function rewriteUserMessageOf(question: string, evidence: readonly Candidate[]): string {
  const lines = evidence.slice(0, REWRITE_EVIDENCE_LIMIT).map((candidate, index) => {
    const text = candidate.content.slice(0, REWRITE_EVIDENCE_TEXT_CHARS);
    return `[${String(index + 1)}] score=${candidate.score.toFixed(3)} title=${candidate.title} heading=${candidate.heading}\ntext: ${text}`;
  });
  const evidenceText = lines.length === 0 ? "（第一轮没有召回证据。）" : lines.join("\n\n");
  return `原始问题：\n${question}\n\n第一轮证据（按 judge 分数从高到低）：\n${evidenceText}`;
}

const QUOTE_PAIRS: readonly (readonly [string, string])[] = [
  ['"', '"'],
  ["'", "'"],
  ["“", "”"],
  ["「", "」"],
  ["『", "』"],
];

/** 归一一条 query：合并空白成单行、去首尾空白、去整体包裹的一句引号。 */
function normalizeQuery(raw: string): string {
  const singleLine = raw.replace(/\s+/gu, " ").trim();
  for (const [open, close] of QUOTE_PAIRS) {
    if (singleLine.length > open.length + close.length) {
      if (singleLine.startsWith(open) && singleLine.endsWith(close)) {
        return singleLine.slice(open.length, singleLine.length - close.length).trim();
      }
    }
  }

  return singleLine;
}

/** 固定解析口径：JSON 对象 {"query": string}；空串 / 超 200 字 / 形状不对都算非法。 */
function parseRewriteQuery(json: unknown): string | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return null;
  }

  const raw = (json as Record<string, unknown>)["query"];
  if (typeof raw !== "string") {
    return null;
  }

  const query = normalizeQuery(raw);
  if (query === "" || Array.from(query).length > REWRITE_MAX_QUERY_CHARS) {
    return null;
  }

  return query;
}

/** 调聊天模型生成下一跳 query；非法/空输出或调用失败回退原问题，仍记调用与估算 token。 */
export async function rewriteQueryFromLlm(
  llm: LlmClient,
  question: string,
  evidence: readonly Candidate[],
): Promise<RewriteOutcome> {
  const user = rewriteUserMessageOf(question, evidence);
  const inputText = `${REWRITE_SYSTEM_PROMPT}\n${user}`;
  try {
    const result = await llm.complete({
      messages: [
        { role: "system", content: REWRITE_SYSTEM_PROMPT },
        { role: "user", content: user },
      ],
      maxTokens: REWRITE_MAX_TOKENS,
    });
    const usage = result.usage;
    const estimated =
      usage.estimated === true || (usage.prompt_tokens === 0 && usage.completion_tokens === 0);
    const inputTokens = estimated ? weightedTokenCount(inputText) : usage.prompt_tokens;
    const outputTokens = estimated
      ? weightedTokenCount(JSON.stringify(result.json))
      : usage.completion_tokens;
    const query = parseRewriteQuery(result.json);
    if (query === null) {
      return {
        query: question,
        fallback: true,
        calls: 1,
        inputTokens,
        outputTokens,
        usageEstimated: estimated,
        error: "改写输出为空或非法",
      };
    }

    return {
      query,
      fallback: false,
      calls: 1,
      inputTokens,
      outputTokens,
      usageEstimated: estimated,
    };
  } catch (cause) {
    return {
      query: question,
      fallback: true,
      calls: 1,
      inputTokens: weightedTokenCount(inputText),
      outputTokens: 0,
      usageEstimated: true,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

/** 未注入改写器时的兜底：直接用原问题，不发 LLM 调用（calls=0）。 */
async function fallbackRewriter(question: string): Promise<RewriteOutcome> {
  return {
    query: question,
    fallback: true,
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    usageEstimated: false,
  };
}

/** 跑一题的 shallow-2-rewrite：首轮检索 → LLM 改写 next query → 第二轮检索（排除首轮已判片段）。 */
export async function runShallow2RewriteQuestion(
  store: FtsStore,
  judge: Judge,
  question: string,
  id: string,
  docByKey: ReadonlyMap<string, string>,
  protocol: RetrievalOptions = SHALLOW2_PROTOCOL,
  options: {
    readonly deadlineMs?: number;
    readonly model?: string;
    readonly rewrite?: QueryRewriter;
  } = {},
): Promise<QuestionRun> {
  const started = performance.now();
  const meter = meteredJudge(judge, options.model);
  const deadlineMs = options.deadlineMs ?? SAG_DEADLINE_MS;
  const single = { ...protocol, maxHops: 0 };
  const first = await new AgenticSearch({
    store,
    judge: meter.judge,
    retrieval: single,
    deadlineAt: Date.now() + deadlineMs,
  }).search([question]);
  const rewrite = await (options.rewrite ?? fallbackRewriter)(
    question,
    first.hits.slice(0, REWRITE_EVIDENCE_LIMIT),
  );
  const excludeIds = new Set(first.hits.map((candidate) => candidate.id));
  const second = await new AgenticSearch({
    store,
    judge: meter.judge,
    retrieval: single,
    deadlineAt: Date.now() + deadlineMs,
  }).search([rewrite.query], { excludeIds });
  const docs = uniqueDocsOf(rank([...first.hits, ...second.hits]), docByKey).slice(0, 10);
  const attempts =
    first.trace.hops.reduce((sum, hop) => sum + (hop.attempts ?? 0), 0) +
    second.trace.hops.reduce((sum, hop) => sum + (hop.attempts ?? 0), 0);
  return {
    arm: "shallow-2-rewrite",
    id,
    question,
    retrievedDocs: docs,
    elapsedMs: Math.round(performance.now() - started),
    truncated: first.truncated || second.truncated,
    sagSearchCalls: 2,
    hopCount: first.trace.hops.length + second.trace.hops.length,
    judgeCalls: first.trace.judgeCalls + second.trace.judgeCalls,
    judgeAttempts: attempts,
    inputTokens: meter.stats.inputTokens,
    outputTokens: meter.stats.outputTokens,
    rewriteCalls: rewrite.calls,
    rewriteInputTokens: rewrite.inputTokens,
    rewriteOutputTokens: rewrite.outputTokens,
    rewriteFallback: rewrite.fallback,
    rewriteUsageEstimated: rewrite.usageEstimated,
    rewrittenQuery: rewrite.query,
    ...(rewrite.error === undefined ? {} : { rewriteError: rewrite.error }),
  };
}

/** mulberry32：32 位确定性 PRNG，题集抽样够用（同 seed 必同序列）。 */
export function prngOf(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 固定 seed 抽前 n 题：整池 Fisher-Yates 洗牌取前 n，再按原相对顺序返回（n 为 0 或 ≥ 池大小则全量）。
 * 取前 n 的前缀性质：同一 seed 下 n=5 的选样恰是 n=50 选样的前 5 题，扩样续跑可直接按 id 跳过已完成的题。
 */
export function sampleQuestionsOf<T>(
  questions: readonly T[],
  n: number,
  seed: number,
): readonly T[] {
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`抽样题数要是 ≥0 的整数，收到 ${JSON.stringify(n)}`);
  }

  // Stryker disable next-line ConditionalExpression, EqualityOperator: n 等于池大小时洗牌全选与按原序返回同集合同顺序
  if (n === 0 || n >= questions.length) {
    return questions;
  }

  const rand = prngOf(seed);
  const order = questions.map((_, index) => index);
  // Stryker disable next-line EqualityOperator: 最后一轮 i=0 只会自交换且随机源一次性，多抽一次不可观测
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = order[i] as number;
    order[i] = order[j] as number;
    order[j] = tmp;
  }

  const picked = new Set(order.slice(0, n));
  return questions.filter((_, index) => picked.has(index));
}

/** 固定并发跑完列表，结果顺序与输入一致；budget 回调返回 true 时不再领新任务。 */
export async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  // Stryker disable next-line ArrowFunction: shouldStop 缺省值只需为假值，!undefined 与 !false 同真，等价
  shouldStop: () => boolean = () => false,
): Promise<(R | undefined)[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`并发必须是 ≥1 的整数，收到 ${String(concurrency)}`);
  }

  const results = new Array<R | undefined>(items.length);
  let next = 0;
  // Stryker disable next-line MethodExpression: 多余的 runner 因 next 已尽立即退出循环，结果与顺序不变
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length && !shouldStop()) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index] as T, index);
    }
  });
  await Promise.all(runners);
  return results;
}
