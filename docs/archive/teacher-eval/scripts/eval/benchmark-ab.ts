/**
 * 三臂对照入口（spec 12-23T10-34-benchmark-ab-3arm）：
 * 同一题集 / seed / repeat 分别跑 SAG-1、shallow-2、bitter-3，逐题盲评（甲乙丙由 seed 定），
 * 产出 recall@8 / precision@8、延迟、成本、rubric、盲评均值与配对差 95% CI。
 *
 * 缺省 dry-run 只打印估算，不联网、不读库；`--go` 才真花钱。
 * 产物落 `reports/benchmark/<东八区时刻>/`：manifest.json / turns.jsonl / summary.json / report.md。
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { Database } from "bun:sqlite";

import { type AgentLoopEvent, runAgentLoop } from "../../app/chat/agent-loop.ts";
import { chatJudgeFromViper } from "../../app/chat/judge.ts";
import { openChatSession, type OpenChatSessionOptions } from "../../app/chat/tools/pi-session.ts";
import { SCHEMA_VERSION } from "../../app/dao/schema.ts";
import { getUnit, queryUnits, type UnitRow, unitSignatureOf } from "../../app/dao/unit.ts";
import {
  currentLlmSettings,
  llmClientOf,
  missingLlmApiKeyMessage,
  tuningFromViper,
} from "../../app/llm/settings.ts";
import { createRawDeps, openRawStore } from "../../app/raw/index.ts";
import { openRagStore, syncBook } from "../../app/sag/index.ts";
import { searchForChat } from "../../app/sag/search.ts";
import { viper } from "../../app/viper.ts";
import {
  RAW_QUERY_TOOL_NAME,
  RAW_READ_TOOL_NAME,
  RAW_SEARCH_TOOL_NAME,
} from "../../core/ai/tools/raw.ts";
import { SAG_BY_LLM_TOOL_NAME, SAG_TOOL_NAME, type SagSearch } from "../../core/ai/tools/sag.ts";
import type { ChatScope } from "../../core/chat/scope.ts";
import type { LlmClient } from "../../core/llm/client.ts";
import { isoIn8Timezone } from "../../core/time.ts";
import {
  type BenchmarkQuestion,
  type CorpusFingerprint,
  deprecatedNoticeOf,
  type EnvInfo,
  envInfoOf,
  gitInfoOf,
  type LoadedSuite,
  loadSuite,
  orderedQuestionsOf,
} from "./benchmark.ts";
import {
  AB_ARMS,
  type AbArm,
  type BlindBundle,
  blindBundleOf,
  type BlindJudgement,
  blindOrderOf,
  type BlindSide,
  type BlindSlot,
  JUDGE_PROMPT_VERSION,
  judgeBlindOf,
  parseArms,
} from "./benchmark-ab-blind.ts";
import {
  type AbJudgementRecord,
  type AbManifest,
  abReportMarkdownOf,
  type AbSample,
  type AbSummary,
  type AbTurnRecord,
  summarizeAbOf,
  turnRecordOf,
} from "./benchmark-ab-report.ts";
import { answerMetricsOf } from "./format-metrics.ts";
import { type CitationExcerpt, citationExcerptsOf } from "./quality-blind.ts";
import { citedIds } from "./rubric.ts";

export const REPORTS_ROOT = "reports/benchmark";
export const DEFAULT_AB_SUITE = "v1";
export const DEFAULT_AB_REPEAT = 1;
export const DEFAULT_AB_SEED = 1;
export const DEFAULT_AB_MAX_TOKENS = 2_000_000;

/** dry-run 估算：一轮问答约 3 次模型调用、约 9,000 token。 */
export const ESTIMATED_CALLS_PER_TURN = 3;
export const ESTIMATED_TOKENS_PER_TURN = 9000;

/** dry-run 估算：每题每轮一次三臂盲评，约 1,500 token。 */
export const ESTIMATED_JUDGE_TOKENS = 1500;

const RETRIEVAL_TOOL_NAMES: ReadonlySet<string> = new Set([
  SAG_TOOL_NAME,
  SAG_BY_LLM_TOOL_NAME,
  RAW_SEARCH_TOOL_NAME,
  RAW_READ_TOOL_NAME,
  RAW_QUERY_TOOL_NAME,
]);

export interface AbArgs {
  readonly suite: string;
  readonly repeat: number;
  readonly seed: number;
  readonly arms: readonly AbArm[];
  readonly go: boolean;
  readonly maxTokens: number;
  readonly pricePerKToken?: number;
  readonly judgeModel?: string;
}

export interface AbDryRunEstimate {
  readonly questions: number;
  readonly repeat: number;
  readonly arms: number;
  readonly rounds: number;
  readonly judgeCalls: number;
  readonly estimatedCalls: number;
  readonly estimatedTokens: number;
  readonly maxTokens: number;
  readonly estimatedCost: number | null;
}

export interface AbRunConfig {
  readonly provider: string | null;
  readonly model: string | null;
  readonly thinkingLevel: string;
  readonly judgeModel: string | null;
  readonly judgePromptVersion: string;
  readonly judgeSelf: boolean;
}

export interface CollectAbRequest {
  readonly questions: readonly BenchmarkQuestion[];
  readonly repeat: number;
  readonly seed: number;
  readonly arms: readonly AbArm[];
  readonly maxTokens: number;
  readonly judgeModel?: string;
}

export interface CollectAbResult {
  readonly turns: readonly AbTurnRecord[];
  readonly judgements: readonly AbJudgementRecord[];
  readonly totalTokens: number;
  readonly aborted: boolean;
  readonly abortReason?: string;
}

export interface CollectAbDeps {
  readonly questions: readonly BenchmarkQuestion[];
  readonly repeat: number;
  readonly seed: number;
  readonly arms: readonly AbArm[];
  readonly maxTokens: number;
  readonly runTurn: (input: {
    readonly question: BenchmarkQuestion;
    readonly round: number;
    readonly arm: AbArm;
  }) => Promise<AbSample>;
  readonly judge: (bundle: BlindBundle) => Promise<BlindJudgement>;
  readonly excerptsOf: (citedIds: readonly string[]) => readonly CitationExcerpt[];
}

export interface AbMainDeps {
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
  readonly loadSuite: (suite: string) => Promise<LoadedSuite>;
  readonly prepareCorpus: (request: {
    readonly questions: readonly BenchmarkQuestion[];
    readonly arms: readonly AbArm[];
  }) => Promise<CorpusFingerprint>;
  readonly collect: (request: CollectAbRequest) => Promise<CollectAbResult>;
  readonly writeFile: (path: string, text: string) => Promise<void>;
  readonly now: () => Date;
  readonly configOf: (judgeModel?: string) => AbRunConfig;
  readonly envOf: () => EnvInfo;
  readonly gitOf: () => { readonly sha: string | null; readonly dirty: boolean | null };
  readonly checkReady: (request: {
    readonly arms: readonly AbArm[];
    readonly judgeModel?: string;
  }) => string | null;
}

function flagValueOf(argv: readonly string[], name: string): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === name) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${name} 需要一个值`);
      }

      return value;
    }

    if (arg.startsWith(`${name}=`)) {
      const value = arg.slice(name.length + 1);
      if (value === "") {
        throw new Error(`${name} 需要一个值`);
      }

      return value;
    }
  }

  return undefined;
}

function intArgOf(
  argv: readonly string[],
  name: "--repeat" | "--seed" | "--max-tokens",
  min: number,
): number | undefined {
  const raw = flagValueOf(argv, name);
  if (raw === undefined) {
    return undefined;
  }

  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} 要是 ≥${String(min)} 的整数，收到 ${JSON.stringify(raw)}`);
  }

  return value;
}

/** 解参数：缺省 suite v1 / repeat 1 / seed 1 / 三臂；未知臂或坏值直接抛。 */
export function parseArgs(argv: readonly string[]): AbArgs {
  const suite = flagValueOf(argv, "--suite") ?? DEFAULT_AB_SUITE;
  const repeat = intArgOf(argv, "--repeat", 1) ?? DEFAULT_AB_REPEAT;
  const seed = intArgOf(argv, "--seed", 0) ?? DEFAULT_AB_SEED;
  const maxTokens = intArgOf(argv, "--max-tokens", 1) ?? DEFAULT_AB_MAX_TOKENS;
  const armsRaw = flagValueOf(argv, "--arms");
  const arms = armsRaw === undefined ? [...AB_ARMS] : parseArms(armsRaw, 1);
  const judgeModel = flagValueOf(argv, "--judge-model");
  if (judgeModel !== undefined && judgeModel.trim() === "") {
    throw new Error("--judge-model 不能是空串");
  }

  const priceRaw = flagValueOf(argv, "--price");
  let pricePerKToken: number | undefined;
  if (priceRaw !== undefined) {
    const parsed = Number(priceRaw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`--price 要是 ≥0 的数字，收到 ${JSON.stringify(priceRaw)}`);
    }

    pricePerKToken = parsed;
  }

  return {
    suite,
    repeat,
    seed,
    arms,
    go: argv.includes("--go"),
    maxTokens,
    ...(pricePerKToken === undefined ? {} : { pricePerKToken }),
    ...(judgeModel === undefined ? {} : { judgeModel }),
  };
}

export function estimateAbOf(
  questionCount: number,
  repeat: number,
  armsCount: number,
  maxTokens: number,
  pricePerKToken?: number,
): AbDryRunEstimate {
  const rounds = questionCount * repeat * armsCount;
  const judgeCalls = questionCount * repeat;
  const estimatedCalls = rounds * ESTIMATED_CALLS_PER_TURN + judgeCalls;
  const estimatedTokens = rounds * ESTIMATED_TOKENS_PER_TURN + judgeCalls * ESTIMATED_JUDGE_TOKENS;

  return {
    questions: questionCount,
    repeat,
    arms: armsCount,
    rounds,
    judgeCalls,
    estimatedCalls,
    estimatedTokens,
    maxTokens,
    estimatedCost: pricePerKToken === undefined ? null : (estimatedTokens / 1000) * pricePerKToken,
  };
}

function stampOf(date: Date): string {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString();

  return `${shifted.slice(0, 10)}T${shifted.slice(11, 19).replaceAll(":", "-")}`;
}

/** 事件流 → 一轮样本：检索耗时只计 sag_search / sag_search_by_llm / raw_* 工具耗时。 */
export function sampleOfEvents(
  events: readonly AgentLoopEvent[],
  totalMs: number,
  firstByteMs: number | null,
): AbSample {
  let answer = "";
  const evidence: string[] = [];
  let promptTokens = 0;
  let completionTokens = 0;
  let reasoningTokens = 0;
  let modelCalls = 0;
  let retrievalCalls = 0;
  let retrievalMs = 0;
  let error: string | undefined;

  for (const event of events) {
    if (event.type === "error") {
      error = event.message;
      continue;
    }

    if (event.type === "answer") {
      answer = event.text;
      for (const row of event.evidence) {
        if (!evidence.includes(row.unitId)) {
          evidence.push(row.unitId);
        }
      }

      continue;
    }

    if (event.type !== "step") {
      continue;
    }

    const step = event.step;
    if (step.kind === "llm") {
      modelCalls += 1;
      promptTokens += step.usage.prompt_tokens;
      completionTokens += step.usage.completion_tokens;
      reasoningTokens += step.usage.reasoning_tokens;
    } else if (step.kind === "retrieval") {
      retrievalCalls += 1;
      retrievalMs += step.trace.durationMs;
    } else if (RETRIEVAL_TOOL_NAMES.has(step.name)) {
      retrievalCalls += 1;
      retrievalMs += step.durationMs;
    }
  }

  return {
    answer,
    evidenceUnitIds: evidence,
    promptTokens,
    completionTokens,
    reasoningTokens,
    modelCalls,
    retrievalCalls,
    retrievalMs: Math.round(retrievalMs),
    totalMs,
    firstByteMs,
    // Stryker disable next-line StringLiteral: "current" 与任意非 "html" 值都走 current 分支，等价
    formatValid: answerMetricsOf(answer, "current").formatValid,
    ...(error === undefined ? {} : { error }),
  };
}

/** bitter-3 的 search 恒抛错：一旦有人误接 sag_search / JEV，当场暴露；构造 sag 入口也不触发。 */
export function armSearchOf(arm: AbArm, buildSag: () => SagSearch): SagSearch {
  if (arm === "bitter-3") {
    return async () => {
      throw new Error("bitter-3 只走原始工具，不应调用 sag_search / JEV");
    };
  }

  return buildSag();
}

interface RoundOutcome {
  readonly turns: readonly AbTurnRecord[];
  readonly judgement?: AbJudgementRecord;
  readonly tokens: number;
  readonly exceeded?: string;
}

function partialTurnsOf(
  question: BenchmarkQuestion,
  round: number,
  samples: ReadonlyMap<AbArm, AbSample>,
): AbTurnRecord[] {
  return [...samples].map(([arm, sample]) => turnRecordOf({ question, round, arm, sample }));
}

function judgementOfRound(input: {
  readonly question: BenchmarkQuestion;
  readonly round: number;
  readonly order: ReturnType<typeof blindOrderOf>;
  readonly judged: BlindJudgement;
  readonly samples: ReadonlyMap<AbArm, AbSample>;
  readonly arms: readonly AbArm[];
}): { readonly judgement: AbJudgementRecord; readonly turns: AbTurnRecord[] } {
  const { question, round, order, judged, samples, arms } = input;
  const winner: AbArm | "tie" | null =
    judged.verdict === null
      ? null
      : judged.verdict.winner === "tie"
        ? "tie"
        : (order.armBySlot[judged.verdict.winner] as AbArm);
  const judgement: AbJudgementRecord = {
    questionId: question.id,
    round,
    slots: order.slots,
    armBySlot: order.armBySlot,
    judgeFailed: judged.verdict === null,
    verdict: judged.verdict,
    winner,
    ...(judged.error === undefined ? {} : { judgeError: judged.error }),
    promptTokens: judged.promptTokens,
    completionTokens: judged.completionTokens,
    reasoningTokens: judged.reasoningTokens,
  };
  const turns = arms.map((arm) => {
    const slot = Object.entries(order.armBySlot).find(
      ([, value]) => value === arm,
    )?.[0] as BlindSlot;
    const blind = {
      slot,
      scores: judged.verdict?.sides[slot] ?? null,
      winner,
      judgeFailed: judged.verdict === null,
      ...(judged.error === undefined ? {} : { judgeError: judged.error }),
    };

    return turnRecordOf({
      question,
      round,
      arm,
      sample: samples.get(arm) as AbSample,
      blind,
    });
  });

  return { judgement, turns };
}

async function collectRoundOf(
  deps: CollectAbDeps,
  question: BenchmarkQuestion,
  round: number,
): Promise<RoundOutcome> {
  const samples = new Map<AbArm, AbSample>();
  let tokens = 0;
  for (const arm of deps.arms) {
    const sample = await deps.runTurn({ question, round, arm });
    samples.set(arm, sample);
    tokens += sample.promptTokens + sample.completionTokens;
    if (tokens > deps.maxTokens) {
      return {
        turns: partialTurnsOf(question, round, samples),
        tokens,
        exceeded: `超过 --max-tokens 硬上限（${String(tokens)} > ${String(deps.maxTokens)}）`,
      };
    }
  }

  if (deps.arms.length === 1) {
    return { turns: partialTurnsOf(question, round, samples), tokens };
  }

  const order = blindOrderOf(deps.seed, question.id, round, deps.arms);
  const sidesByArm: Record<string, BlindSide> = {};
  for (const arm of deps.arms) {
    const sample = samples.get(arm) as AbSample;
    sidesByArm[arm] = {
      answer: sample.answer,
      citations: deps.excerptsOf(citedIds(sample.answer)),
    };
  }

  const bundle = blindBundleOf({
    questionId: question.id,
    round,
    question: question.text,
    order,
    sidesByArm,
  });
  const judged = await deps.judge(bundle);
  tokens += judged.promptTokens + judged.completionTokens;
  const recorded = judgementOfRound({ question, round, order, judged, samples, arms: deps.arms });

  return { turns: recorded.turns, judgement: recorded.judgement, tokens };
}

/** 逐题逐轮跑各臂并盲评；累计计费 token 超过硬上限立即中止并保留已跑结果。 */
export async function collectAbOf(deps: CollectAbDeps): Promise<CollectAbResult> {
  const ordered = orderedQuestionsOf(deps.questions, deps.seed);
  const turns: AbTurnRecord[] = [];
  const judgements: AbJudgementRecord[] = [];
  let totalTokens = 0;
  let aborted = false;
  let abortReason: string | undefined;

  outer: for (const question of ordered) {
    for (let round = 1; round <= deps.repeat; round += 1) {
      if (totalTokens >= deps.maxTokens) {
        aborted = true;
        abortReason = `超过 --max-tokens 硬上限（${String(totalTokens)} ≥ ${String(deps.maxTokens)}）`;
        break outer;
      }

      const outcome = await collectRoundOf(deps, question, round);
      turns.push(...outcome.turns);
      totalTokens += outcome.tokens;
      if (outcome.judgement !== undefined) {
        judgements.push(outcome.judgement);
      }

      if (outcome.exceeded !== undefined) {
        aborted = true;
        abortReason = outcome.exceeded;
        break outer;
      }

      if (totalTokens > deps.maxTokens) {
        aborted = true;
        abortReason = `超过 --max-tokens 硬上限（${String(totalTokens)} > ${String(deps.maxTokens)}）`;
        break outer;
      }
    }
  }

  return {
    turns,
    judgements,
    totalTokens,
    aborted,
    ...(abortReason === undefined ? {} : { abortReason }),
  };
}

export function configOf(judgeModelOverride?: string): AbRunConfig {
  const settings = currentLlmSettings();
  const model = settings.model ?? "deepseek-flash";
  const judgeModel = judgeModelOverride ?? model;

  return {
    provider: settings.provider ?? null,
    model,
    thinkingLevel: "off",
    judgeModel,
    judgePromptVersion: JUDGE_PROMPT_VERSION,
    judgeSelf: judgeModel === model,
  };
}

export function readyErrorOf(arms: readonly AbArm[], judgeModelOverride?: string): string | null {
  const settings = currentLlmSettings();
  if (settings.baseUrl === undefined || settings.apiKey === undefined) {
    return missingLlmApiKeyMessage();
  }

  if (arms.some((arm) => arm !== "bitter-3") && chatJudgeFromViper() === null) {
    return "缺证据评判器的 key（retrieval.systemone 那一段的 api_key）：无法检索";
  }

  const config = configOf(judgeModelOverride);
  // Stryker disable next-line ConditionalExpression, EqualityOperator: configOf 的 judgeModel 恒为 string（model 已在上方兜底 deepseek-flash），这支护栏不可达，恒假侧等价
  if (config.judgeModel === null) {
    return "没有评委模型配置";
  }

  if (config.judgeSelf) {
    return `评委模型不能等于被测模型（${config.model}）：用 --judge-model 指定不同模型`;
  }

  return null;
}

function judgeClientFor(judgeModel?: string): LlmClient {
  const base = currentLlmSettings();
  const settings = judgeModel === undefined ? base : { ...base, model: judgeModel };
  const client = llmClientOf(settings, tuningFromViper());
  if (client === null) {
    throw new Error(missingLlmApiKeyMessage());
  }

  return client;
}

function openWithProbe(
  open: typeof openChatSession,
  startedAt: number,
  onFirstByte: (ms: number) => void,
): (
  request: Parameters<typeof open>[0],
  options?: OpenChatSessionOptions,
) => Promise<ReturnType<typeof open> extends Promise<infer S> ? S : never> {
  return async (request, options = {}) => {
    const session = await open(request, options);
    let seen = false;
    session.subscribe((event) => {
      if (!seen && event.type === "message_start" && event.message?.role === "assistant") {
        seen = true;
        onFirstByte(Math.round(performance.now() - startedAt));
      }
    });

    return session;
  };
}

function unitsOf(
  db: Database,
  cache: Map<string, readonly UnitRow[]>,
  bookId: string,
): readonly UnitRow[] {
  const cached = cache.get(bookId);
  if (cached !== undefined) {
    return cached;
  }

  const units = queryUnits(db, { bookId });
  cache.set(bookId, units);

  return units;
}

function bookFileHashOf(db: Database, bookId: string): string | null {
  try {
    const row = db.query("SELECT file_hash FROM book WHERE id = ?").get(bookId) as {
      readonly file_hash: string | null;
    } | null;
    return row?.file_hash ?? null;
  } catch {
    return null;
  }
}

function corpusOfBooks(db: Database, bookIds: readonly string[]): CorpusFingerprint {
  return {
    books: bookIds.map((bookId) => {
      const signature = unitSignatureOf(db, bookId);
      return {
        bookId,
        fileHash: bookFileHashOf(db, bookId),
        unitCount: signature.count,
        lastUnitId: signature.lastId,
      };
    }),
  };
}

async function prepareCorpusReal(request: {
  readonly questions: readonly BenchmarkQuestion[];
  readonly arms: readonly AbArm[];
}): Promise<CorpusFingerprint> {
  const dbPath = viper.getString("db.path", "data/teacher.db");
  const db = new Database(dbPath, { create: false });
  const bookIds = [...new Set(request.questions.map((question) => question.bookId))];
  const needsSag = request.arms.some((arm) => arm !== "bitter-3");
  const store = needsSag ? openRagStore() : null;
  try {
    if (store !== null) {
      for (const bookId of bookIds) {
        await syncBook(store, db, bookId);
      }
    }

    return corpusOfBooks(db, bookIds);
  } finally {
    store?.close();
    db.close();
  }
}

async function collectReal(request: CollectAbRequest): Promise<CollectAbResult> {
  const needsSag = request.arms.some((arm) => arm !== "bitter-3");
  const chatJudge = needsSag ? chatJudgeFromViper() : null;
  if (needsSag && chatJudge === null) {
    throw new Error("缺证据评判器的 key（retrieval.systemone 那一段的 api_key）：无法检索");
  }

  const dbPath = viper.getString("db.path", "data/teacher.db");
  const db = new Database(dbPath, { create: false });
  const sagStore = needsSag ? openRagStore() : null;
  const rawStore = request.arms.includes("bitter-3") ? openRawStore() : null;
  const llm = judgeClientFor(request.judgeModel);
  try {
    const cache = new Map<string, readonly UnitRow[]>();
    return await collectAbOf({
      questions: request.questions,
      repeat: request.repeat,
      seed: request.seed,
      arms: request.arms,
      maxTokens: request.maxTokens,
      runTurn: async ({ question, round, arm }) => {
        const scope: ChatScope = { kind: "book" };
        const search = armSearchOf(arm, () => {
          const judge = chatJudge;
          const store = sagStore;
          if (judge === null || store === null) {
            throw new Error("缺证据评判器或 sag 索引库");
          }

          return async (queries, rounds, deadlineAt) =>
            searchForChat({
              store,
              judge: judge.judge,
              candidateK: judge.candidateK,
              scorer: judge.kind,
              queries,
              rounds,
              scope,
              subtree: new Set<string>(),
              units: unitsOf(db, cache, question.bookId),
              ...(deadlineAt === undefined ? {} : { deadlineAt }),
            });
        });
        const raw =
          arm === "bitter-3"
            ? createRawDeps(db, rawStore as NonNullable<typeof rawStore>, question.bookId)
            : undefined;
        const startedAt = performance.now();
        let firstByteMs: number | null = null;
        const events: AgentLoopEvent[] = [];
        for await (const event of runAgentLoop({
          question: question.text,
          requestId: `benchmark-ab-${arm}-${question.id}-${String(round)}`,
          history: [],
          plan: arm,
          search,
          ...(raw === undefined ? {} : { raw }),
          openSession: openWithProbe(openChatSession, startedAt, (ms) => {
            firstByteMs = ms;
          }),
        })) {
          events.push(event);
        }

        return sampleOfEvents(events, Math.round(performance.now() - startedAt), firstByteMs);
      },
      judge: (bundle) => judgeBlindOf(llm, bundle),
      excerptsOf: (ids) => citationExcerptsOf(ids, (unitId) => getUnit(db, unitId)?.text ?? null),
    });
  } finally {
    rawStore?.close();
    sagStore?.close();
    db.close();
  }
}

async function writeArtifact(path: string, text: string): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  await Bun.write(path, text);
}

export function defaultMainDeps(): AbMainDeps {
  return {
    write: (text) => {
      process.stdout.write(text);
    },
    writeError: (text) => {
      process.stderr.write(text);
    },
    loadSuite: (suite) => loadSuite(suite),
    // Stryker disable next-line ArrowFunction: 真实现会开库并 syncBook，单测只走注入面
    prepareCorpus: (request) => prepareCorpusReal(request),
    // Stryker disable next-line ArrowFunction: 真实现会开库并联网跑问答，单测只走注入面
    collect: (request) => collectReal(request),
    writeFile: writeArtifact,
    now: () => new Date(),
    configOf: (judgeModel) => configOf(judgeModel),
    envOf: () => envInfoOf(),
    gitOf: () => gitInfoOf(),
    checkReady: (request) => readyErrorOf(request.arms, request.judgeModel),
  };
}

function manifestOf(input: {
  readonly suite: LoadedSuite;
  readonly args: AbArgs;
  readonly config: AbRunConfig;
  readonly corpus: CorpusFingerprint;
  readonly env: EnvInfo;
  readonly git: { readonly sha: string | null; readonly dirty: boolean | null };
  readonly createdAt: string;
}): AbManifest {
  return {
    suite: input.suite.suite,
    version: input.suite.version,
    dataset: { file: input.suite.file, sha256: input.suite.sha256 },
    arms: input.args.arms,
    git: input.git,
    corpus: input.corpus,
    schemaVersion: SCHEMA_VERSION,
    config: {
      provider: input.config.provider,
      model: input.config.model,
      thinkingLevel: input.config.thinkingLevel,
      judgeModel: input.config.judgeModel,
      judgePromptVersion: input.config.judgePromptVersion,
      judgeSelf: input.config.judgeSelf,
    },
    judge: {
      enabled: true,
      model: input.config.judgeModel,
      promptVersion: input.config.judgePromptVersion,
      self: input.config.judgeSelf,
    },
    seed: input.args.seed,
    repeat: input.args.repeat,
    env: input.env,
    createdAt: input.createdAt,
    hardLimit: {
      maxTokens: input.args.maxTokens,
      pricePerKToken: input.args.pricePerKToken ?? null,
    },
  };
}

function emitDryRun(deps: AbMainDeps, args: AbArgs, suite: LoadedSuite): void {
  const estimate = estimateAbOf(
    suite.questions.length,
    args.repeat,
    args.arms.length,
    args.maxTokens,
    args.pricePerKToken,
  );
  deps.write(
    `suite ${args.suite}：${String(estimate.questions)} 题 × ${String(estimate.repeat)} 轮 × ${String(estimate.arms)} 臂（${args.arms.join(" / ")}）= ${String(estimate.rounds)} 轮真实问答 + ${String(estimate.judgeCalls)} 次盲评\n`,
  );
  deps.write(
    `估算模型调用：约 ${String(estimate.estimatedCalls)} 次（每轮问答约 ${String(ESTIMATED_CALLS_PER_TURN)} 次 + 每轮盲评 1 次）\n`,
  );
  deps.write(
    `估算 token：约 ${String(estimate.estimatedTokens)}（每轮问答约 ${String(ESTIMATED_TOKENS_PER_TURN)} + 每轮盲评约 ${String(ESTIMATED_JUDGE_TOKENS)}；硬上限 ${String(estimate.maxTokens)}）\n`,
  );
  if (estimate.estimatedCost !== null) {
    deps.write(
      `估算金额：约 ${estimate.estimatedCost.toFixed(4)}（price=${String(args.pricePerKToken)} /K token）\n`,
    );
  }

  for (const question of suite.questions) {
    deps.write(`  ${question.id} [${question.kind}] ${question.text}\n`);
  }

  deps.write("dry-run：不发请求、不开库、不花钱；确认后加 --go。\n");
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** 入口：解参数 → 校验题集 →（dry-run 估算 / --go 三臂采集 + 盲评）→ 写四件产物 → 退出码 0/1/2。 */
export async function main(
  argv: readonly string[],
  overrides: Partial<AbMainDeps> = {},
): Promise<number> {
  const deps = { ...defaultMainDeps(), ...overrides };
  let args: AbArgs;
  try {
    args = parseArgs(argv);
  } catch (cause) {
    deps.writeError(`${messageOf(cause)}\n`);
    return 2;
  }

  let suite: LoadedSuite;
  try {
    suite = await deps.loadSuite(args.suite);
  } catch (cause) {
    deps.writeError(`${messageOf(cause)}\n`);
    return 2;
  }

  const deprecatedNotice = deprecatedNoticeOf(suite);
  if (deprecatedNotice !== null) {
    deps.writeError(deprecatedNotice);
  }

  if (!args.go) {
    emitDryRun(deps, args, suite);
    return 0;
  }

  const notReady = deps.checkReady({
    arms: args.arms,
    ...(args.judgeModel === undefined ? {} : { judgeModel: args.judgeModel }),
  });
  if (notReady !== null) {
    deps.writeError(`${notReady}\n`);
    return 2;
  }

  const config = deps.configOf(args.judgeModel);
  const env = deps.envOf();
  const now = deps.now();
  let corpus: CorpusFingerprint;
  try {
    corpus = await deps.prepareCorpus({ questions: suite.questions, arms: args.arms });
  } catch (cause) {
    deps.writeError(`${messageOf(cause)}\n`);
    return 2;
  }

  let outcome: CollectAbResult;
  try {
    outcome = await deps.collect({
      questions: suite.questions,
      repeat: args.repeat,
      seed: args.seed,
      arms: args.arms,
      maxTokens: args.maxTokens,
      ...(args.judgeModel === undefined ? {} : { judgeModel: args.judgeModel }),
    });
  } catch (cause) {
    deps.writeError(`${messageOf(cause)}\n`);
    return 2;
  }

  const createdAt = isoIn8Timezone(now.getTime());
  const summary: AbSummary = summarizeAbOf({
    suite: suite.suite,
    version: suite.version,
    sha256: suite.sha256,
    seed: args.seed,
    repeat: args.repeat,
    arms: args.arms,
    createdAt,
    questions: suite.questions,
    turns: outcome.turns,
    judgements: outcome.judgements,
    aborted: outcome.aborted,
    abortReason: outcome.abortReason,
    pricePerKToken: args.pricePerKToken,
  });
  const manifest = manifestOf({
    suite,
    args,
    config,
    corpus,
    env,
    git: deps.gitOf(),
    createdAt,
  });
  const dir = `${REPORTS_ROOT}/${stampOf(now)}`;
  const turnsText = outcome.turns.map((turn) => JSON.stringify(turn)).join("\n");
  await deps.writeFile(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await deps.writeFile(join(dir, "turns.jsonl"), turnsText === "" ? "" : `${turnsText}\n`);
  await deps.writeFile(join(dir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  await deps.writeFile(join(dir, "report.md"), abReportMarkdownOf(summary, manifest));
  deps.write(`落盘：${dir}\n`);
  deps.write(
    `结论：${summary.verdict}${summary.blocking.length === 0 ? "" : `（${summary.blocking.join("；")}）`}\n`,
  );

  return summary.blocking.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
