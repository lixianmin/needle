/**
 * Benchmark v0 运行入口（`docs/design/benchmark.md` §6.1）：
 * 默认 dry-run 只打印题数 / 轮数 / 调用量与 token 估算；加 `--go` 才逐题跑完整问答。
 *
 * - 题集与 manifest 校验：`scripts/eval/datasets/benchmark/`，sha256 不一致直接退出 2；
 * - 每轮新开 pi 会话，跑前只 syncBook 一次，不计入单轮延迟；
 * - 产物落 `reports/benchmark/<东八区时刻>/`：manifest.json / turns.jsonl / summary.json / report.md；
 * - 退出码：0 通过 / 1 触发阻断 / 2 配置或不可比（缺 key、题集 hash、基线不兼容、参数错误）。
 */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { loadavg, uptime } from "node:os";
import { dirname, join } from "node:path";

import { Database } from "bun:sqlite";

import { type AgentLoopEvent, runAgentLoop } from "../../app/chat/agent-loop.ts";
import { chatJudgeFromViper } from "../../app/chat/judge.ts";
import { openChatSession } from "../../app/chat/tools/pi-session.ts";
import { SCHEMA_VERSION } from "../../app/dao/schema.ts";
import { queryUnits, type UnitRow, unitSignatureOf } from "../../app/dao/unit.ts";
import { currentLlmSettings, missingLlmApiKeyMessage } from "../../app/llm/settings.ts";
import { openRagStore, syncBook } from "../../app/sag/index.ts";
import { searchForChat } from "../../app/sag/search.ts";
import { searchPlanFromViper, viper } from "../../app/viper.ts";
import type { SagSearch } from "../../core/ai/tools/sag.ts";
import type { ChatScope } from "../../core/chat/scope.ts";
import { isoIn8Timezone } from "../../core/time.ts";
import { type AbArm, parseArms } from "./benchmark-ab-blind.ts";
import { answerMetricsOf } from "./format-metrics.ts";
import { meanOf, seededRandom, summaryOf } from "./format-stats.ts";
import { east8StampOf, sampleOf } from "./quality-ab.ts";
import { citedIds, type RubricItemName, rubricOf, type RubricResult } from "./rubric.ts";

export const REPORTS_ROOT = "reports/benchmark";
export const DATASET_MANIFEST_PATH = "scripts/eval/datasets/benchmark/manifest.json";
export const DEFAULT_SUITE = "v0";
export const DEFAULT_REPEAT = 3;
export const DEFAULT_SEED = 1;

/** 硬上限默认 2,000,000 token（设计 §4.1）：v0 首次实跑后按实测中位数 3 倍校准。 */
export const DEFAULT_MAX_TOKENS = 2_000_000;

/** dry-run 估算：一轮问答约 3 次模型调用（检索前后各一次 + 可能补答）。 */
export const ESTIMATED_CALLS_PER_TURN = 3;

/** dry-run 估算：每轮约 9,000 token（低于单题 12,000 预算）。 */
export const ESTIMATED_TOKENS_PER_TURN = 9000;

/** 机器负载 ≥ 4 记为 busy，延迟只报告不阻断（设计 §4.4）。 */
const BUSY_LOAD_THRESHOLD = 4;

/** 相对基线的阻断阈值（设计 §3.3 / §6.1）。 */
const DROP_LIMIT = 0.05;
const TOKEN_GROWTH_LIMIT = 1.15;
const LATENCY_GROWTH_LIMIT = 1.2;

export type BenchmarkQuestionKind = "fact" | "multi-hop" | "concept" | "negative";

export interface BenchmarkQuestion {
  readonly id: string;
  readonly version: string;
  readonly bookId: string;
  readonly scope: { readonly kind: "book" };
  readonly kind: BenchmarkQuestionKind;
  readonly text: string;
  readonly expects: readonly string[];
  readonly answerType: string;
  readonly answerable: boolean;
  readonly mustCite: boolean;
  readonly goldUnitIds: readonly string[];
  readonly costBudget: number;
  readonly source: string;
  readonly sourceRef: string;
}

interface SuiteManifestEntry {
  readonly file: string;
  readonly sha256: string;
  readonly createdAt: string;
  readonly source: string;
  readonly questions: number;
  readonly baselineUsable: boolean;
  readonly deprecated?: boolean;
  readonly deprecatedAt?: string;
  readonly deprecatedReason?: string;
}

interface DatasetManifest {
  readonly current?: string;
  readonly versions: Readonly<Record<string, SuiteManifestEntry>>;
}

export interface LoadedSuite {
  readonly suite: string;
  readonly version: string;
  readonly file: string;
  readonly sha256: string;
  readonly questions: readonly BenchmarkQuestion[];
  readonly deprecated?: boolean;
  readonly deprecatedAt?: string;
  readonly deprecatedReason?: string;
}

export interface Args {
  readonly suite: string;
  readonly repeat: number;
  readonly seed: number;
  readonly go: boolean;
  readonly maxTokens: number;
  readonly baseline?: string;
  readonly pricePerKToken?: number;
  readonly arms?: readonly AbArm[];
}

export interface BenchmarkTurnSample {
  readonly answer: string;
  readonly evidenceUnitIds: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens?: number;
  readonly totalMs: number;
  readonly formatValid?: boolean;
  readonly error?: string;
}

export interface UsageSummary {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
  readonly totalTokens: number;
}

export interface TurnRecord {
  readonly questionId: string;
  readonly kind: BenchmarkQuestionKind;
  readonly round: number;
  readonly answer: string;
  readonly citedIds: readonly string[];
  readonly evidenceUnitIds: readonly string[];
  readonly hallucinated: readonly string[];
  readonly usage: UsageSummary;
  readonly totalMs: number;
  readonly error?: string;
  readonly formatValid: boolean;
  readonly rubric: RubricResult;
  readonly pass: boolean;
  readonly hardGatePassed: boolean;
  readonly expectsHitRate: number | null;
  readonly citationDensity: number;
  readonly evidenceUtilization: number;
  readonly recallAt8: number | null;
}

export interface SummaryMetrics {
  readonly turns: number;
  readonly passRate: number;
  readonly errorTurns: number;
  readonly hardGateFailures: number;
  readonly invalidCitations: number;
  readonly expectsHitRate: number | null;
  readonly citationDensity: number | null;
  readonly evidenceUtilization: number | null;
  readonly totalTokensMean: number;
  readonly totalTokensSum: number;
  readonly totalMsMean: number | null;
  readonly totalMsP50: number | null;
  readonly totalMsP90: number | null;
  readonly recallAt8: number | null;
}

export interface QuestionSummary {
  readonly id: string;
  readonly kind: BenchmarkQuestionKind;
  readonly rounds: number;
  readonly passedRounds: number;
  readonly failedRounds: number;
  readonly pass: boolean;
  readonly errorCount: number;
  readonly hardGateFailures: number;
  readonly invalidCitations: number;
  readonly expectsHitRate: number | null;
  readonly citationDensity: number | null;
  readonly evidenceUtilization: number | null;
  readonly totalTokensMean: number;
  readonly totalMsMean: number | null;
  readonly totalMsP50: number | null;
  readonly totalMsP90: number | null;
  readonly recallAt8: number | null;
}

export type BenchmarkVerdict = "pass" | "blocked" | "incomparable";

export interface BenchmarkSummary {
  readonly suite: string;
  readonly version: string;
  readonly sha256: string;
  readonly seed: number;
  readonly repeat: number;
  readonly createdAt: string;
  readonly metrics: SummaryMetrics;
  readonly questions: readonly QuestionSummary[];
  readonly blocking: readonly string[];
  readonly verdict: BenchmarkVerdict;
  readonly diffs: Readonly<Record<string, number | null>>;
  readonly baseline?: {
    readonly path: string;
    readonly compatible: boolean;
    readonly reason?: string;
  } | null;
}

export interface RunConfig {
  readonly provider: string | null;
  readonly model: string | null;
  readonly thinkingLevel: string;
  readonly searchPlan: string;
  readonly judgeModel: string | null;
}

export interface CorpusBook {
  readonly bookId: string;
  readonly fileHash: string | null;
  readonly unitCount: number;
  readonly lastUnitId: string | null;
}

export interface CorpusFingerprint {
  readonly books: readonly CorpusBook[];
}

export interface EnvInfo {
  readonly uptimeSeconds: number;
  readonly loadavg: number;
  readonly concurrentGates: number;
  readonly state: "idle" | "busy";
  readonly emptyLoad: boolean;
}

export interface RunManifest {
  readonly suite: string;
  readonly version: string;
  readonly dataset: { readonly file: string; readonly sha256: string };
  readonly git: { readonly sha: string | null; readonly dirty: boolean | null };
  readonly corpus: CorpusFingerprint;
  readonly schemaVersion: number;
  readonly config: RunConfig;
  readonly judge: { readonly enabled: false; readonly model: string | null };
  readonly seed: number;
  readonly repeat: number;
  readonly env: EnvInfo;
  readonly createdAt: string;
  readonly hardLimit: { readonly maxTokens: number; readonly pricePerKToken: number | null };
  readonly baseline: string | null;
}

export interface BaselineMetrics {
  readonly turns: number;
  readonly passRate: number;
  readonly errorTurns: number;
  readonly hardGateFailures: number;
  readonly invalidCitations: number;
  readonly expectsHitRate: number | null;
  readonly citationDensity: number | null;
  readonly evidenceUtilization: number | null;
  readonly totalTokensMean: number;
  readonly totalTokensSum: number;
  readonly totalMsMean: number | null;
  readonly totalMsP50: number | null;
  readonly totalMsP90: number | null;
  readonly recallAt8: number | null;
}

export interface BaselineQuestion {
  readonly id: string;
  readonly kind: BenchmarkQuestionKind;
  readonly pass: boolean;
  readonly rounds: number;
  readonly passedRounds: number;
  readonly failedRounds: number;
  readonly expectsHitRate: number | null;
  readonly citationDensity: number | null;
  readonly evidenceUtilization: number | null;
  readonly totalTokensMean: number;
  readonly totalMsP50: number | null;
  readonly totalMsP90: number | null;
}

export interface BaselineFile {
  readonly suite: string;
  readonly version: string;
  readonly sha256: string;
  readonly repeat: number;
  readonly seed: number;
  readonly config: RunConfig;
  readonly corpus: CorpusFingerprint;
  readonly createdAt: string;
  readonly gitSha: string;
  readonly metrics: BaselineMetrics;
  readonly questions: readonly BaselineQuestion[];
}

export interface CurrentRunIdentity {
  readonly suite: string;
  readonly version: string;
  readonly sha256: string;
  readonly repeat: number;
  readonly seed: number;
  readonly config: RunConfig;
  readonly corpus?: CorpusFingerprint;
}

export interface BaselineComparison {
  readonly blocking: readonly string[];
  readonly diffs: Readonly<Record<string, number | null>>;
}

export interface CollectRequest {
  readonly questions: readonly BenchmarkQuestion[];
  readonly repeat: number;
  readonly seed: number;
  readonly maxTokens: number;
  /** 已由 prepareCorpus 同步并取的语料指纹：跳过重复 syncBook。 */
  readonly corpus?: CorpusFingerprint;
}

export interface CollectOutcome {
  readonly turns: readonly TurnRecord[];
  readonly totalTokens: number;
  readonly aborted: boolean;
  readonly abortReason?: string;
  readonly corpus: CorpusFingerprint;
}

export interface MainDeps {
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
  readonly loadSuite: (suite: string) => Promise<LoadedSuite>;
  readonly loadBaseline: (path: string) => Promise<BaselineFile>;
  readonly prepareCorpus: (questions: readonly BenchmarkQuestion[]) => Promise<CorpusFingerprint>;
  readonly collect: (request: CollectRequest) => Promise<CollectOutcome>;
  readonly writeFile: (path: string, text: string) => Promise<void>;
  readonly now: () => Date;
  readonly configOf: () => RunConfig;
  readonly envOf: () => EnvInfo;
  readonly gitOf: () => { readonly sha: string | null; readonly dirty: boolean | null };
  readonly checkReady: () => string | null;
}

export type PublicMainDeps = MainDeps;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

/** 解参数：`--suite` 缺省 v0；`--repeat` 缺省 3、`--seed` 缺省 1；写坏直接抛（入口退出 2）。 */
export function parseArgs(argv: readonly string[]): Args {
  const suite = flagValueOf(argv, "--suite") ?? DEFAULT_SUITE;
  const repeat = intArgOf(argv, "--repeat", 1) ?? DEFAULT_REPEAT;
  const seed = intArgOf(argv, "--seed", 0) ?? DEFAULT_SEED;
  const maxTokens = intArgOf(argv, "--max-tokens", 1) ?? DEFAULT_MAX_TOKENS;
  const baseline = flagValueOf(argv, "--baseline");
  const armsRaw = flagValueOf(argv, "--arms");
  const arms = armsRaw === undefined ? undefined : parseArms(armsRaw);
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
    go: argv.includes("--go"),
    maxTokens,
    ...(baseline === undefined ? {} : { baseline }),
    ...(pricePerKToken === undefined ? {} : { pricePerKToken }),
    ...(arms === undefined ? {} : { arms }),
  };
}

/** sha256 十六进制摘要：manifest 校验与基线兼容判断共用。 */
export function sha256Of(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function validateQuestion(raw: unknown, lineNumber: number): BenchmarkQuestion {
  if (!isRecord(raw)) {
    throw new Error(`题集第 ${String(lineNumber)} 行不是对象`);
  }

  const kind = raw["kind"];
  const scope = raw["scope"];
  const expects = raw["expects"];
  const gold = raw["goldUnitIds"];
  const costBudget = raw["costBudget"];
  if (
    typeof raw["id"] !== "string" ||
    typeof raw["version"] !== "string" ||
    typeof raw["bookId"] !== "string" ||
    !isRecord(scope) ||
    scope["kind"] !== "book" ||
    // Stryker disable next-line ConditionalExpression: 非字符串的 kind 也会被后面的白名单 includes 拒绝，这个类型守卫与白名单重复
    typeof kind !== "string" ||
    !["fact", "multi-hop", "concept", "negative"].includes(kind) ||
    typeof raw["text"] !== "string" ||
    !Array.isArray(expects) ||
    expects.some((item) => typeof item !== "string" || item.trim() === "") ||
    typeof raw["answerType"] !== "string" ||
    typeof raw["answerable"] !== "boolean" ||
    typeof raw["mustCite"] !== "boolean" ||
    !Array.isArray(gold) ||
    gold.some((item) => typeof item !== "string") ||
    // Stryker disable next-line ConditionalExpression: 非 number 的值 Number.isFinite 恒为 false，前置类型守卫与后面的有限数判断重复
    typeof costBudget !== "number" ||
    !Number.isFinite(costBudget) ||
    costBudget <= 0 ||
    typeof raw["source"] !== "string" ||
    typeof raw["sourceRef"] !== "string"
  ) {
    throw new Error(`题集第 ${String(lineNumber)} 行字段缺失或类型不对`);
  }

  return {
    id: raw["id"],
    version: raw["version"],
    bookId: raw["bookId"],
    scope: { kind: "book" },
    kind: kind as BenchmarkQuestionKind,
    text: raw["text"],
    expects: expects as string[],
    answerType: raw["answerType"],
    answerable: raw["answerable"],
    mustCite: raw["mustCite"],
    goldUnitIds: gold as string[],
    costBudget,
    source: raw["source"],
    sourceRef: raw["sourceRef"],
  };
}

/** JSONL 一行一题：空行忽略；缺字段 / 类型不对 / 重复 id 当场抛。 */
export function parseQuestionsJsonl(text: string): BenchmarkQuestion[] {
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== "");
  if (lines.length === 0) {
    throw new Error("题集为空");
  }

  const questions = lines.map((line, index) => {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (cause) {
      throw new Error(
        `题集第 ${String(index + 1)} 行不是合法 JSON：${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }

    return validateQuestion(raw, index + 1);
  });
  const ids = new Set<string>();
  for (const question of questions) {
    if (ids.has(question.id)) {
      throw new Error(`题集 id 重复：${question.id}`);
    }

    ids.add(question.id);
  }

  return questions;
}

async function readTextOrThrow(path: string, label: string): Promise<string> {
  try {
    return await Bun.file(path).text();
  } catch (cause) {
    throw new Error(
      `读不到${label}：${path}（${cause instanceof Error ? cause.message : String(cause)}）`,
      { cause },
    );
  }
}

function parseDatasetManifest(text: string): DatasetManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    throw new Error(
      `题集 manifest 不是合法 JSON：${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }

  if (!isRecord(raw) || !isRecord(raw["versions"])) {
    throw new Error("题集 manifest 缺 versions");
  }

  const versions: Record<string, SuiteManifestEntry> = {};
  for (const [version, entry] of Object.entries(raw["versions"])) {
    if (
      !isRecord(entry) ||
      typeof entry["file"] !== "string" ||
      typeof entry["sha256"] !== "string" ||
      typeof entry["createdAt"] !== "string" ||
      typeof entry["source"] !== "string" ||
      typeof entry["questions"] !== "number" ||
      typeof entry["baselineUsable"] !== "boolean"
    ) {
      throw new Error(`题集 manifest 版本 ${version} 格式不对`);
    }

    versions[version] = {
      file: entry["file"],
      sha256: entry["sha256"],
      // Stryker disable next-line StringLiteral: createdAt 解析后不被 loadSuite 读取，改键名不影响行为
      createdAt: entry["createdAt"],
      // Stryker disable next-line StringLiteral: source 解析后不被 loadSuite 读取，改键名不影响行为
      source: entry["source"],
      questions: entry["questions"],
      // Stryker disable next-line StringLiteral: baselineUsable 解析后不被 loadSuite 读取，改键名不影响行为
      baselineUsable: entry["baselineUsable"],
      ...(typeof entry["deprecated"] === "boolean" ? { deprecated: entry["deprecated"] } : {}),
      ...(typeof entry["deprecatedAt"] === "string" ? { deprecatedAt: entry["deprecatedAt"] } : {}),
      ...(typeof entry["deprecatedReason"] === "string"
        ? { deprecatedReason: entry["deprecatedReason"] }
        : {}),
    };
  }

  return {
    // Stryker disable next-line ConditionalExpression, EqualityOperator, StringLiteral, ObjectLiteral: current 解析后不被 loadSuite 读取，保留与否、键值形状都不影响行为
    ...(typeof raw["current"] === "string" ? { current: raw["current"] } : {}),
    versions,
  };
}

/** 读取题集 manifest 与 JSONL，核对 sha256 与题数；任何不一致直接抛。 */
// Stryker disable next-line StringLiteral: join("", relativePath) 与 join(".", relativePath) 结果相同，缺省根目录等价
export async function loadSuite(suite: string, root = "."): Promise<LoadedSuite> {
  const manifestPath = join(root, DATASET_MANIFEST_PATH);
  const manifest = parseDatasetManifest(await readTextOrThrow(manifestPath, "题集 manifest"));
  const entry = manifest.versions[suite];
  if (entry === undefined) {
    throw new Error(`manifest 里没有题集版本 ${suite}`);
  }

  const filePath = join(root, entry.file);
  const text = await readTextOrThrow(filePath, `题集 ${suite}`);
  const sha256 = sha256Of(text);
  if (sha256 !== entry.sha256) {
    throw new Error(`题集 sha256 不一致：manifest=${entry.sha256} 实际=${sha256}（${entry.file}）`);
  }

  const questions = parseQuestionsJsonl(text);
  if (questions.length !== entry.questions) {
    throw new Error(
      `题集题数不一致：manifest=${String(entry.questions)} 实际=${String(questions.length)}`,
    );
  }

  return {
    suite,
    version: suite,
    file: entry.file,
    sha256,
    questions,
    ...(entry.deprecated === true ? { deprecated: true } : {}),
    ...(entry.deprecatedAt === undefined ? {} : { deprecatedAt: entry.deprecatedAt }),
    ...(entry.deprecatedReason === undefined ? {} : { deprecatedReason: entry.deprecatedReason }),
  };
}

/** deprecated 题集仍可显式运行（历史复现），但给出明确提示。 */
export function deprecatedNoticeOf(suite: LoadedSuite): string | null {
  if (suite.deprecated !== true) {
    return null;
  }

  const when = suite.deprecatedAt === undefined ? "" : `（${suite.deprecatedAt}）`;
  const reason = suite.deprecatedReason === undefined ? "" : `：${suite.deprecatedReason}`;
  return `警告：题集 ${suite.suite} 已弃用${when}${reason}；仍可显式运行供历史复现，评测请改用公开集。\n`;
}

export interface DryRunEstimate {
  readonly questions: number;
  readonly repeat: number;
  readonly rounds: number;
  readonly estimatedCalls: number;
  readonly estimatedTokens: number;
  readonly maxTokens: number;
}

/** dry-run 估算：不发请求、不读库。 */
export function estimateOf(
  questionCount: number,
  repeat: number,
  maxTokens: number,
): DryRunEstimate {
  const rounds = questionCount * repeat;

  return {
    questions: questionCount,
    repeat,
    rounds,
    estimatedCalls: rounds * ESTIMATED_CALLS_PER_TURN,
    estimatedTokens: rounds * ESTIMATED_TOKENS_PER_TURN,
    maxTokens,
  };
}

/** 固定种子的题序（Fisher–Yates）：同一 seed 可复现。 */
export function orderedQuestionsOf(
  questions: readonly BenchmarkQuestion[],
  seed: number,
): BenchmarkQuestion[] {
  const list = [...questions];
  const random = seededRandom(seed);
  // Stryker disable next-line EqualityOperator: index=0 的最后一轮只是 list[0] 与自身交换，>0 与 >=0 结果相同（同行 <=0 由用例杀掉，同算子一并豁免）
  for (let index = list.length - 1; index > 0; index -= 1) {
    const pick = Math.floor(random() * (index + 1));
    const left = list[index] as BenchmarkQuestion;
    list[index] = list[pick] as BenchmarkQuestion;
    list[pick] = left;
  }

  return list;
}

function itemValueOf(rubric: RubricResult, name: RubricItemName): number | null {
  return rubric.items.find((item) => item.name === name)?.value ?? null;
}

/** 一轮样本 → turns.jsonl 的一条（含确定性 rubric 各项）。 */
export function turnRecordOf(
  question: BenchmarkQuestion,
  round: number,
  sample: BenchmarkTurnSample,
): TurnRecord {
  const formatValid = sample.formatValid ?? true;
  const evidence = [...new Set(sample.evidenceUnitIds)];
  const promptTokens = sample.promptTokens;
  const completionTokens = sample.completionTokens;
  const reasoningTokens = sample.reasoningTokens ?? 0;
  const rubric = rubricOf({
    answer: sample.answer,
    expects: question.expects,
    evidence,
    metrics: { promptTokens, completionTokens },
    costBudget: question.costBudget,
    error: sample.error ?? null,
    formatValid,
    goldUnitIds: question.goldUnitIds,
    evidenceUnitIds: evidence,
    mustCite: question.mustCite,
    answerable: question.answerable,
  });
  const hardGate = rubric.items.find((item) => item.name === "hard-gate");

  return {
    questionId: question.id,
    kind: question.kind,
    round,
    answer: sample.answer,
    citedIds: citedIds(sample.answer),
    evidenceUnitIds: evidence,
    hallucinated: rubric.hallucinated,
    usage: {
      promptTokens,
      completionTokens,
      reasoningTokens,
      totalTokens: promptTokens + completionTokens,
    },
    totalMs: sample.totalMs,
    ...(sample.error === undefined ? {} : { error: sample.error }),
    formatValid,
    rubric,
    pass: rubric.pass,
    hardGatePassed: hardGate?.pass ?? false,
    expectsHitRate: itemValueOf(rubric, "expects-coverage"),
    citationDensity: itemValueOf(rubric, "citation-density") ?? 0,
    evidenceUtilization: itemValueOf(rubric, "evidence-utilization") ?? 0,
    recallAt8: itemValueOf(rubric, "retrieval-recall@8"),
  };
}

export interface CollectBenchmarkDeps {
  readonly questions: readonly BenchmarkQuestion[];
  readonly repeat: number;
  readonly seed: number;
  readonly maxTokens: number;
  readonly runTurn: (input: {
    readonly question: BenchmarkQuestion;
    readonly round: number;
  }) => Promise<BenchmarkTurnSample>;
}

export interface CollectBenchmarkResult {
  readonly turns: readonly TurnRecord[];
  readonly totalTokens: number;
  readonly aborted: boolean;
  readonly abortReason?: string;
}

/** 逐题逐轮跑；累计计费 token 越过 `maxTokens` 立即中止，已跑轮次原样返回当部分结果。 */
export async function collectBenchmarkOf(
  deps: CollectBenchmarkDeps,
): Promise<CollectBenchmarkResult> {
  const ordered = orderedQuestionsOf(deps.questions, deps.seed);
  const turns: TurnRecord[] = [];
  let totalTokens = 0;
  let aborted = false;
  let abortReason: string | undefined;

  for (const question of ordered) {
    for (let round = 1; round <= deps.repeat; round += 1) {
      if (totalTokens >= deps.maxTokens) {
        aborted = true;
        abortReason = `超过 --max-tokens 硬上限（${String(totalTokens)} ≥ ${String(deps.maxTokens)}）`;
        break;
      }

      const sample = await deps.runTurn({ question, round });
      const record = turnRecordOf(question, round, sample);
      turns.push(record);
      totalTokens += record.usage.totalTokens;
      if (totalTokens > deps.maxTokens) {
        aborted = true;
        abortReason = `超过 --max-tokens 硬上限（${String(totalTokens)} > ${String(deps.maxTokens)}）`;
        break;
      }
    }

    if (aborted) {
      break;
    }
  }

  return {
    turns,
    totalTokens,
    aborted,
    ...(abortReason === undefined ? {} : { abortReason }),
  };
}

function meanOrNull(values: readonly (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length === 0 ? null : meanOf(present);
}

function questionSummaryOf(
  question: BenchmarkQuestion,
  turns: readonly TurnRecord[],
  repeat: number,
): QuestionSummary {
  const mine = turns.filter((turn) => turn.questionId === question.id);
  const failedRounds = mine.filter((turn) => !turn.pass).length;
  const passedRounds = mine.length - failedRounds;
  const msSummary = summaryOf(mine.map((turn) => turn.totalMs));

  return {
    id: question.id,
    kind: question.kind,
    rounds: mine.length,
    passedRounds,
    failedRounds,
    // 3 轮里 ≥2 轮失败即失败；一般化为多数轮失败。
    pass: mine.length === repeat && failedRounds <= Math.floor(repeat / 2),
    errorCount: mine.filter((turn) => turn.error !== undefined).length,
    hardGateFailures: mine.filter((turn) => !turn.hardGatePassed).length,
    invalidCitations: mine.reduce((sum, turn) => sum + turn.hallucinated.length, 0),
    expectsHitRate: meanOrNull(mine.map((turn) => turn.expectsHitRate)),
    citationDensity: meanOrNull(mine.map((turn) => turn.citationDensity)),
    evidenceUtilization: meanOrNull(mine.map((turn) => turn.evidenceUtilization)),
    totalTokensMean: meanOf(mine.map((turn) => turn.usage.totalTokens)),
    totalMsMean: msSummary.mean,
    totalMsP50: msSummary.p50,
    totalMsP90: msSummary.p90,
    recallAt8: meanOrNull(mine.map((turn) => turn.recallAt8)),
  };
}

export interface SummarizeInput {
  readonly suite: string;
  readonly version: string;
  readonly sha256: string;
  readonly seed: number;
  readonly repeat: number;
  readonly createdAt: string;
  readonly questions: readonly BenchmarkQuestion[];
  readonly turns: readonly TurnRecord[];
  readonly aborted?: boolean;
  readonly abortReason?: string;
}

/** 原始轮次 → 全局指标、逐题通过与否与初始阻断项（只含运行中止）。 */
export function summarizeBenchmarkOf(input: SummarizeInput): BenchmarkSummary {
  const { turns } = input;
  const msSummary = summaryOf(turns.map((turn) => turn.totalMs));
  const totalTokensSum = turns.reduce((sum, turn) => sum + turn.usage.totalTokens, 0);
  const passTurns = turns.filter((turn) => turn.pass).length;
  const metrics: SummaryMetrics = {
    turns: turns.length,
    passRate: turns.length === 0 ? 0 : passTurns / turns.length,
    errorTurns: turns.filter((turn) => turn.error !== undefined).length,
    hardGateFailures: turns.filter((turn) => !turn.hardGatePassed).length,
    invalidCitations: turns.reduce((sum, turn) => sum + turn.hallucinated.length, 0),
    expectsHitRate: meanOrNull(turns.map((turn) => turn.expectsHitRate)),
    citationDensity: meanOrNull(turns.map((turn) => turn.citationDensity)),
    evidenceUtilization: meanOrNull(turns.map((turn) => turn.evidenceUtilization)),
    totalTokensMean: turns.length === 0 ? 0 : totalTokensSum / turns.length,
    totalTokensSum,
    totalMsMean: msSummary.mean,
    totalMsP50: msSummary.p50,
    totalMsP90: msSummary.p90,
    recallAt8: meanOrNull(turns.map((turn) => turn.recallAt8)),
  };
  const blocking = input.aborted ? [input.abortReason ?? "运行中止"] : [];

  return {
    suite: input.suite,
    version: input.version,
    sha256: input.sha256,
    seed: input.seed,
    repeat: input.repeat,
    createdAt: input.createdAt,
    metrics,
    questions: input.questions.map((question) => questionSummaryOf(question, turns, input.repeat)),
    blocking,
    verdict: blocking.length > 0 ? "blocked" : "pass",
    diffs: {},
  };
}

function corpusSignatureOf(corpus: CorpusFingerprint): string {
  return [...corpus.books]
    .sort((left, right) => left.bookId.localeCompare(right.bookId))
    .map(
      (book) =>
        `${book.bookId}:${book.fileHash ?? ""}:${String(book.unitCount)}:${book.lastUnitId ?? ""}`,
    )
    .join("|");
}

/** 基线不兼容原因：题集 hash / 题集版本 / seed / repeat / 模型或检索配置 / 语料指纹。 */
export function baselineIncompatibilityOf(
  baseline: BaselineFile,
  current: CurrentRunIdentity,
): string | null {
  if (baseline.suite !== current.suite || baseline.version !== current.version) {
    return `题集版本不一致：基线 ${baseline.suite}/${baseline.version}，本次 ${current.suite}/${current.version}`;
  }

  if (baseline.sha256 !== current.sha256) {
    return `题集 sha256 不一致：基线 ${baseline.sha256}，本次 ${current.sha256}`;
  }

  if (baseline.repeat !== current.repeat) {
    return `repeat 不一致：基线 ${String(baseline.repeat)}，本次 ${String(current.repeat)}`;
  }

  if (baseline.seed !== current.seed) {
    return `seed 不一致：基线 ${String(baseline.seed)}，本次 ${String(current.seed)}`;
  }

  const configFields: readonly (keyof RunConfig)[] = [
    "provider",
    "model",
    "thinkingLevel",
    "searchPlan",
    "judgeModel",
  ];
  for (const field of configFields) {
    if (baseline.config[field] !== current.config[field]) {
      return `模型/检索配置不一致（${field}）：基线 ${String(baseline.config[field])}，本次 ${String(current.config[field])}`;
    }
  }

  if (
    current.corpus !== undefined &&
    corpusSignatureOf(baseline.corpus) !== corpusSignatureOf(current.corpus)
  ) {
    return "语料指纹不一致（book.file_hash / unitSignature）";
  }

  return null;
}

function pushIfDrop(
  blocking: string[],
  label: string,
  baselineValue: number | null,
  currentValue: number | null,
): void {
  if (
    baselineValue !== null &&
    currentValue !== null &&
    baselineValue - currentValue > DROP_LIMIT
  ) {
    blocking.push(
      `${label} 均值下降 ${(baselineValue - currentValue).toFixed(3)} > ${String(DROP_LIMIT)}`,
    );
  }
}

/** 按设计 §3.3 / §6.1 阈值判定阻断项；非空载时延迟只报告不阻断。 */
export function evaluateAgainstBaseline(
  summary: BenchmarkSummary,
  baseline: BaselineFile | null,
  emptyLoad: boolean,
): BaselineComparison {
  const blocking: string[] = [];
  const metrics = summary.metrics;
  const baselineMetrics = baseline?.metrics;

  if (metrics.errorTurns > 0) {
    blocking.push(`存在 error 轮次：${String(metrics.errorTurns)}`);
  }

  const baselineInvalid = baselineMetrics?.invalidCitations ?? 0;
  if (metrics.invalidCitations > baselineInvalid) {
    blocking.push(
      `新增 invalidCitations：${String(metrics.invalidCitations)} > ${String(baselineInvalid)}`,
    );
  }

  if (baseline === null) {
    if (metrics.hardGateFailures > 0) {
      blocking.push(`硬闸失败 ${String(metrics.hardGateFailures)} 轮`);
    }

    return { blocking, diffs: {} };
  }

  if (metrics.hardGateFailures > baseline.metrics.hardGateFailures) {
    blocking.push(
      `硬闸失败轮数高于基线：${String(metrics.hardGateFailures)} > ${String(baseline.metrics.hardGateFailures)}`,
    );
  }

  pushIfDrop(blocking, "expectsHitRate", baseline.metrics.expectsHitRate, metrics.expectsHitRate);
  pushIfDrop(
    blocking,
    "citationDensity",
    baseline.metrics.citationDensity,
    metrics.citationDensity,
  );

  for (const question of summary.questions) {
    const before = baseline.questions.find((item) => item.id === question.id);
    if (before?.pass !== true || question.rounds === 0) {
      continue;
    }

    const failedMajority = question.failedRounds >= Math.ceil((question.rounds + 1) / 2);
    if (failedMajority) {
      blocking.push(
        `题目 ${question.id} 从通过变为多数轮失败（${String(question.failedRounds)}/${String(question.rounds)}）`,
      );
    }
  }

  if (
    baseline.metrics.totalTokensMean > 0 &&
    metrics.totalTokensMean > baseline.metrics.totalTokensMean * TOKEN_GROWTH_LIMIT
  ) {
    blocking.push(
      `totalTokens 均值高于基线 ×${String(TOKEN_GROWTH_LIMIT)}：${metrics.totalTokensMean.toFixed(1)} > ${(baseline.metrics.totalTokensMean * TOKEN_GROWTH_LIMIT).toFixed(1)}`,
    );
  }

  if (emptyLoad) {
    const p50Base = baseline.metrics.totalMsP50;
    const p90Base = baseline.metrics.totalMsP90;
    if (
      // Stryker disable next-line ConditionalExpression: p50Base > 0 已隐含非空；同算子的其余项随行豁免（本行 true 变异等价）
      p50Base !== null &&
      p50Base > 0 &&
      // Stryker disable next-line ConditionalExpression: metrics 为 null 时下一项 null > 正数恒为 false，去掉非空判断无影响
      metrics.totalMsP50 !== null &&
      metrics.totalMsP50 > p50Base * LATENCY_GROWTH_LIMIT
    ) {
      blocking.push(
        `空载 totalMs p50 高于基线 ×${String(LATENCY_GROWTH_LIMIT)}：${String(metrics.totalMsP50)} > ${String(p50Base * LATENCY_GROWTH_LIMIT)}`,
      );
    }

    if (
      // Stryker disable next-line ConditionalExpression: p90Base > 0 已隐含非空；同算子的其余项随行豁免（本行 true 变异等价）
      p90Base !== null &&
      p90Base > 0 &&
      // Stryker disable next-line ConditionalExpression: metrics 为 null 时下一项 null > 正数恒为 false，去掉非空判断无影响
      metrics.totalMsP90 !== null &&
      metrics.totalMsP90 > p90Base * LATENCY_GROWTH_LIMIT
    ) {
      blocking.push(
        `空载 totalMs p90 高于基线 ×${String(LATENCY_GROWTH_LIMIT)}：${String(metrics.totalMsP90)} > ${String(p90Base * LATENCY_GROWTH_LIMIT)}`,
      );
    }
  }

  return {
    blocking,
    diffs: {
      expectsHitRate: diffOrNull(baseline.metrics.expectsHitRate, metrics.expectsHitRate),
      citationDensity: diffOrNull(baseline.metrics.citationDensity, metrics.citationDensity),
      evidenceUtilization: diffOrNull(
        baseline.metrics.evidenceUtilization,
        metrics.evidenceUtilization,
      ),
      totalTokensMean: diffOrNull(baseline.metrics.totalTokensMean, metrics.totalTokensMean),
      totalMsP50: diffOrNull(baseline.metrics.totalMsP50, metrics.totalMsP50),
      totalMsP90: diffOrNull(baseline.metrics.totalMsP90, metrics.totalMsP90),
    },
  };
}

function diffOrNull(baselineValue: number | null, currentValue: number | null): number | null {
  return baselineValue === null || currentValue === null ? null : currentValue - baselineValue;
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`基线文件格式不对：${label} 不是对象`);
  }

  return value;
}

function requireString(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== "string") {
    throw new Error(`基线文件格式不对：${label}.${key} 不是字符串`);
  }

  return value;
}

function requireNumber(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  // Stryker disable next-line ConditionalExpression: 非 number 的值 Number.isFinite 恒为 false，前置类型守卫与有限数判断重复
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`基线文件格式不对：${label}.${key} 不是数字`);
  }

  return value;
}

function numberOrNull(value: unknown): number | null {
  // Stryker disable next-line ConditionalExpression: Number.isFinite 对非 number 恒为 false，前置 typeof 判断恒真等价
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function parseCorpus(raw: unknown): CorpusFingerprint {
  const record = requireRecord(raw, "corpus");
  if (!Array.isArray(record["books"])) {
    throw new Error("基线文件格式不对：corpus.books 不是数组");
  }

  return {
    books: record["books"].map((item, index) => {
      const book = requireRecord(item, `corpus.books[${String(index)}]`);
      const unitCount = book["unitCount"];
      // Stryker disable next-line ConditionalExpression: 非 number 的值 Number.isInteger 恒为 false，前置类型守卫与整数判断重复
      if (typeof unitCount !== "number" || !Number.isInteger(unitCount)) {
        throw new Error(`基线文件格式不对：corpus.books[${String(index)}].unitCount 不是整数`);
      }

      return {
        bookId: requireString(book, "bookId", `corpus.books[${String(index)}]`),
        fileHash: stringOrNull(book["fileHash"]),
        unitCount,
        lastUnitId: stringOrNull(book["lastUnitId"]),
      };
    }),
  };
}

function parseRunConfig(raw: unknown): RunConfig {
  const record = requireRecord(raw, "config");
  return {
    provider: stringOrNull(record["provider"]),
    model: stringOrNull(record["model"]),
    thinkingLevel: requireString(record, "thinkingLevel", "config"),
    searchPlan: requireString(record, "searchPlan", "config"),
    judgeModel: stringOrNull(record["judgeModel"]),
  };
}

function parseBaselineMetrics(raw: unknown): BaselineMetrics {
  const record = requireRecord(raw, "metrics");
  return {
    turns: requireNumber(record, "turns", "metrics"),
    passRate: requireNumber(record, "passRate", "metrics"),
    errorTurns: requireNumber(record, "errorTurns", "metrics"),
    hardGateFailures: requireNumber(record, "hardGateFailures", "metrics"),
    invalidCitations: requireNumber(record, "invalidCitations", "metrics"),
    expectsHitRate: numberOrNull(record["expectsHitRate"]),
    citationDensity: numberOrNull(record["citationDensity"]),
    evidenceUtilization: numberOrNull(record["evidenceUtilization"]),
    totalTokensMean: requireNumber(record, "totalTokensMean", "metrics"),
    totalTokensSum: requireNumber(record, "totalTokensSum", "metrics"),
    totalMsMean: numberOrNull(record["totalMsMean"]),
    totalMsP50: numberOrNull(record["totalMsP50"]),
    totalMsP90: numberOrNull(record["totalMsP90"]),
    recallAt8: numberOrNull(record["recallAt8"]),
  };
}

/** 解析基线 JSON：缺字段 / 类型不对当场抛，允许入口返回 2。 */
export function parseBaselineText(text: string): BaselineFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    throw new Error(
      `基线文件不是合法 JSON：${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }

  const record = requireRecord(raw, "根");
  const repeat = requireNumber(record, "repeat", "根");
  const seed = requireNumber(record, "seed", "根");
  if (!Number.isInteger(repeat) || repeat < 1 || !Number.isInteger(seed) || seed < 0) {
    throw new Error("基线文件格式不对：repeat / seed 不合法");
  }

  if (!Array.isArray(record["questions"])) {
    throw new Error("基线文件格式不对：questions 不是数组");
  }

  const questions: BaselineQuestion[] = record["questions"].map((item, index) => {
    const row = requireRecord(item, `questions[${String(index)}]`);
    const kind = requireString(row, "kind", `questions[${String(index)}]`);
    if (!["fact", "multi-hop", "concept", "negative"].includes(kind)) {
      throw new Error(`基线文件格式不对：questions[${String(index)}].kind 不认识`);
    }

    if (typeof row["pass"] !== "boolean") {
      throw new Error(`基线文件格式不对：questions[${String(index)}].pass 不是布尔`);
    }

    return {
      id: requireString(row, "id", `questions[${String(index)}]`),
      kind: kind as BenchmarkQuestionKind,
      pass: row["pass"],
      rounds: requireNumber(row, "rounds", `questions[${String(index)}]`),
      passedRounds: requireNumber(row, "passedRounds", `questions[${String(index)}]`),
      failedRounds: requireNumber(row, "failedRounds", `questions[${String(index)}]`),
      expectsHitRate: numberOrNull(row["expectsHitRate"]),
      citationDensity: numberOrNull(row["citationDensity"]),
      evidenceUtilization: numberOrNull(row["evidenceUtilization"]),
      totalTokensMean: requireNumber(row, "totalTokensMean", `questions[${String(index)}]`),
      totalMsP50: numberOrNull(row["totalMsP50"]),
      totalMsP90: numberOrNull(row["totalMsP90"]),
    };
  });

  return {
    suite: requireString(record, "suite", "根"),
    version: requireString(record, "version", "根"),
    sha256: requireString(record, "sha256", "根"),
    repeat,
    seed,
    config: parseRunConfig(record["config"]),
    corpus: parseCorpus(record["corpus"]),
    createdAt: requireString(record, "createdAt", "根"),
    gitSha: requireString(record, "gitSha", "根"),
    metrics: parseBaselineMetrics(record["metrics"]),
    questions,
  };
}

export async function loadBaselineFile(path: string): Promise<BaselineFile> {
  return parseBaselineText(await readTextOrThrow(path, "基线文件"));
}

function dedupeStrings(items: readonly string[]): string[] {
  return [...new Set(items)];
}

function reportMarkdownOf(
  summary: BenchmarkSummary,
  manifest: RunManifest,
  blocking: readonly string[],
): string {
  const m = summary.metrics;
  const fmt = (value: number | null, digits = 3): string =>
    value === null ? "-" : value.toFixed(digits);
  const lines = [
    `# Benchmark ${summary.suite} 报告`,
    "",
    `- 结论：**${summary.verdict}**`,
    `- 生成时刻：${summary.createdAt}`,
    `- 题集：${summary.suite}（${summary.version}）sha256=${summary.sha256}`,
    `- 轮次：${String(m.turns)}；seed=${String(summary.seed)}；repeat=${String(summary.repeat)}`,
    `- 环境：${manifest.env.state}（load=${manifest.env.loadavg.toFixed(2)}，并发门禁=${String(manifest.env.concurrentGates)}）`,
    "",
    "## 阻断项",
    "",
    ...(blocking.length === 0 ? ["无"] : blocking.map((item) => `- ${item}`)),
    "",
    "## 汇总指标",
    "",
    "| 指标 | 值 |",
    "| --- | --- |",
    `| 硬闸失败轮数 | ${String(m.hardGateFailures)} |`,
    `| invalidCitations | ${String(m.invalidCitations)} |`,
    `| error 轮数 | ${String(m.errorTurns)} |`,
    `| 轮通过率 | ${fmt(m.passRate)} |`,
    `| expectsHitRate 均值 | ${fmt(m.expectsHitRate)} |`,
    `| citationDensity 均值 | ${fmt(m.citationDensity)} |`,
    `| evidenceUtilization 均值 | ${fmt(m.evidenceUtilization)} |`,
    `| totalTokens 均值 | ${fmt(m.totalTokensMean, 1)} |`,
    `| totalMs p50 / p90 | ${fmt(m.totalMsP50, 0)} / ${fmt(m.totalMsP90, 0)} |`,
    `| recall@8 | ${fmt(m.recallAt8)}（v0 保留不计算） |`,
    "",
    "## 与基线的差值",
    "",
    ...(Object.keys(summary.diffs).length === 0
      ? ["无基线或未比较"]
      : [
          "| 指标 | 本次 − 基线 |",
          "| --- | --- |",
          ...Object.entries(summary.diffs).map(
            ([key, value]) => `| ${key} | ${value === null ? "-" : value.toFixed(3)} |`,
          ),
        ]),
    "",
    "## 逐题结果",
    "",
    "| 题号 | kind | 轮数 | 通过轮 | 失败轮 | 题通过 | expectsHitRate | citationDensity | totalTokens 均值 | totalMs p50 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...summary.questions.map(
      (question) =>
        `| ${question.id} | ${question.kind} | ${String(question.rounds)} | ${String(question.passedRounds)} | ${String(question.failedRounds)} | ${question.pass ? "是" : "否"} | ${fmt(question.expectsHitRate)} | ${fmt(question.citationDensity)} | ${fmt(question.totalTokensMean, 1)} | ${fmt(question.totalMsP50, 0)} |`,
    ),
    "",
    "## 口径",
    "",
    "- 阻断阈值固定：error / 新 invalidCitations / 硬闸失败高于基线 / expectsHitRate 或 citationDensity 降 > 0.05 / 题从通过变多数轮失败 / totalTokens 均值 > 基线×1.15 / 空载 totalMs p50 或 p90 > 基线×1.20。",
    "- 非空载时延迟只报告不阻断；`env busy` 判定：1 分钟负载 ≥ 4 或同仓有其它门禁进程。",
    "",
  ];

  return lines.join("\n");
}

function manifestOf(params: {
  readonly suite: LoadedSuite;
  readonly config: RunConfig;
  readonly corpus: CorpusFingerprint;
  readonly env: EnvInfo;
  readonly git: { readonly sha: string | null; readonly dirty: boolean | null };
  readonly seed: number;
  readonly repeat: number;
  readonly createdAt: string;
  readonly maxTokens: number;
  readonly pricePerKToken?: number;
  readonly baseline?: string;
}): RunManifest {
  return {
    suite: params.suite.suite,
    version: params.suite.version,
    dataset: { file: params.suite.file, sha256: params.suite.sha256 },
    git: params.git,
    corpus: params.corpus,
    schemaVersion: SCHEMA_VERSION,
    config: params.config,
    judge: { enabled: false, model: params.config.judgeModel },
    seed: params.seed,
    repeat: params.repeat,
    env: params.env,
    createdAt: params.createdAt,
    hardLimit: {
      maxTokens: params.maxTokens,
      pricePerKToken: params.pricePerKToken ?? null,
    },
    baseline: params.baseline ?? null,
  };
}

/** 生产配置快照：模型 / 检索计划 / 评判器；写进 manifest 并用于基线兼容判断。 */
export function configFromViper(): RunConfig {
  const settings = currentLlmSettings();
  const judgeClient = viper.getString("retrieval.systemone.client", "siliconflow");
  const judgeModel = viper.getString(`${judgeClient}.model`, "");

  return {
    provider: settings.provider ?? null,
    model: settings.model ?? "deepseek-flash",
    thinkingLevel: "off",
    searchPlan: searchPlanFromViper(),
    judgeModel: judgeModel === "" ? null : judgeModel,
  };
}

function concurrentGatesOf(): number {
  try {
    const result = Bun.spawnSync(["ps", "-eo", "command"]);
    if (result.exitCode !== 0) {
      return 0;
    }

    return result.stdout
      .toString()
      .split("\n")
      .filter((line) => line.includes("scripts/gates.ts")).length;
  } catch {
    return 0;
  }
}

/** 跑前环境记录：uptime、1 分钟负载、同仓并发门禁数；负载 ≥4 或有并发门禁标 busy。 */
export function envInfoOf(): EnvInfo {
  const load = loadavg()[0] ?? 0;
  const concurrentGates = concurrentGatesOf();
  const busy = load >= BUSY_LOAD_THRESHOLD || concurrentGates > 0;

  return {
    uptimeSeconds: Math.round(uptime()),
    loadavg: load,
    concurrentGates,
    state: busy ? "busy" : "idle",
    emptyLoad: !busy,
  };
}

export function gitInfoOf(): { readonly sha: string | null; readonly dirty: boolean | null } {
  try {
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"]);
    if (head.exitCode !== 0) {
      return { sha: null, dirty: null };
    }

    const status = Bun.spawnSync(["git", "status", "--porcelain"]);
    return {
      sha: head.stdout.toString().trim(),
      dirty: status.exitCode === 0 ? status.stdout.toString().trim() !== "" : null,
    };
  } catch {
    return { sha: null, dirty: null };
  }
}

/** `--go` 前检查：聊天 LLM 与证据评判器都配了 key 才允许花钱。 */
export function readyErrorOf(): string | null {
  const settings = currentLlmSettings();
  if (settings.baseUrl === undefined || settings.apiKey === undefined) {
    return missingLlmApiKeyMessage();
  }

  if (chatJudgeFromViper() === null) {
    return "缺证据评判器的 key（retrieval.systemone 那一段的 api_key）：无法检索";
  }

  return null;
}

function bookFileHashOf(db: Database, bookId: string): string | null {
  try {
    const row = db.query("SELECT file_hash FROM book WHERE id = ?").get(bookId) as {
      readonly file_hash: string;
    } | null;
    return row?.file_hash ?? null;
  } catch {
    return null;
  }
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

/** 跑题前先 syncBook 一次并取语料指纹（不计入单轮延迟）；基线兼容校验前调用。 */
async function prepareCorpusReal(
  questions: readonly BenchmarkQuestion[],
): Promise<CorpusFingerprint> {
  const dbPath = viper.getString("db.path", "data/teacher.db");
  const db = new Database(dbPath, { create: false });
  const store = openRagStore();
  try {
    const bookIds = [...new Set(questions.map((question) => question.bookId))];
    for (const bookId of bookIds) {
      await syncBook(store, db, bookId);
    }

    return corpusOfBooks(db, bookIds);
  } finally {
    store.close();
    db.close();
  }
}

/** 真跑：开库 →（未预取语料则 syncBook）→ 逐题逐轮新会话问答 → 返回轮次与语料指纹。 */
async function collectReal(request: CollectRequest): Promise<CollectOutcome> {
  const chatJudge = chatJudgeFromViper();
  if (chatJudge === null) {
    throw new Error("缺证据评判器的 key（retrieval.systemone 那一段的 api_key）：无法检索");
  }

  const dbPath = viper.getString("db.path", "data/teacher.db");
  const db = new Database(dbPath, { create: false });
  const store = openRagStore();
  try {
    const bookIds = [...new Set(request.questions.map((question) => question.bookId))];
    if (request.corpus === undefined) {
      for (const bookId of bookIds) {
        await syncBook(store, db, bookId);
      }
    }

    const corpus = request.corpus ?? corpusOfBooks(db, bookIds);
    const cache = new Map<string, readonly UnitRow[]>();
    const plan = searchPlanFromViper();
    const result = await collectBenchmarkOf({
      questions: request.questions,
      repeat: request.repeat,
      seed: request.seed,
      maxTokens: request.maxTokens,
      runTurn: async ({ question, round }) => {
        const scope: ChatScope = { kind: "book" };
        const search: SagSearch = async (queries, rounds, deadlineAt) =>
          searchForChat({
            store,
            judge: chatJudge.judge,
            candidateK: chatJudge.candidateK,
            scorer: chatJudge.kind,
            queries,
            rounds,
            scope,
            subtree: new Set<string>(),
            units: unitsOf(db, cache, question.bookId),
            ...(deadlineAt === undefined ? {} : { deadlineAt }),
          });
        const events: AgentLoopEvent[] = [];
        const startedAt = performance.now();
        for await (const event of runAgentLoop({
          question: question.text,
          requestId: `benchmark-${question.id}-${String(round)}`,
          history: [],
          plan,
          search,
          openSession: openChatSession,
        })) {
          events.push(event);
        }

        const sample = sampleOf(events, Math.round(performance.now() - startedAt), null);
        return {
          answer: sample.answer,
          evidenceUnitIds: sample.evidenceUnitIds,
          promptTokens: sample.promptTokens,
          completionTokens: sample.completionTokens,
          reasoningTokens: sample.reasoningTokens,
          totalMs: sample.totalMs,
          formatValid: answerMetricsOf(sample.answer, "current").formatValid,
          ...(sample.error === undefined ? {} : { error: sample.error }),
        };
      },
    });

    return { ...result, corpus };
  } finally {
    store.close();
    db.close();
  }
}

async function writeArtifact(path: string, text: string): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  await Bun.write(path, text);
}

export function defaultMainDeps(): MainDeps {
  return {
    write: (text) => {
      process.stdout.write(text);
    },
    writeError: (text) => {
      process.stderr.write(text);
    },
    loadSuite: (suite) => loadSuite(suite),
    loadBaseline: (path) => loadBaselineFile(path),
    // Stryker disable next-line ArrowFunction: 真实现会开库并 syncBook，单测只走注入面
    prepareCorpus: (questions) => prepareCorpusReal(questions),
    // Stryker disable next-line ArrowFunction: 真实现会开库并联网跑问答，单测只走注入面
    collect: (request) => collectReal(request),
    writeFile: writeArtifact,
    now: () => new Date(),
    configOf: () => configFromViper(),
    envOf: () => envInfoOf(),
    gitOf: () => gitInfoOf(),
    checkReady: () => readyErrorOf(),
  };
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function emitDryRun(deps: MainDeps, args: Args, suite: LoadedSuite): void {
  const estimate = estimateOf(suite.questions.length, args.repeat, args.maxTokens);
  deps.write(
    `suite ${args.suite}：${String(estimate.questions)} 题 × ${String(estimate.repeat)} 轮 = ${String(estimate.rounds)} 轮真实问答\n`,
  );
  deps.write(
    `估算模型调用：约 ${String(estimate.estimatedCalls)} 次（每轮约 ${String(ESTIMATED_CALLS_PER_TURN)} 次）\n`,
  );
  deps.write(
    `估算 token：约 ${String(estimate.estimatedTokens)}（每轮约 ${String(ESTIMATED_TOKENS_PER_TURN)}；硬上限 ${String(estimate.maxTokens)}）\n`,
  );
  for (const question of suite.questions) {
    deps.write(`  ${question.id} [${question.kind}] ${question.text}\n`);
  }

  deps.write("dry-run：不发请求、不开库、不花钱；确认后加 --go。\n");
}

async function resolveBaselineOf(
  deps: MainDeps,
  args: Args,
  identity: CurrentRunIdentity,
): Promise<{ readonly baseline: BaselineFile | null; readonly error: string | null }> {
  if (args.baseline === undefined) {
    return { baseline: null, error: null };
  }

  try {
    const baseline = await deps.loadBaseline(args.baseline);
    const error = baselineIncompatibilityOf(baseline, identity);
    return { baseline, error };
  } catch (cause) {
    return { baseline: null, error: messageOf(cause) };
  }
}

function finalizeSummaryOf(input: {
  readonly summaryBase: BenchmarkSummary;
  readonly baseline: BaselineFile | null;
  readonly baselinePath: string | undefined;
  readonly emptyLoad: boolean;
}): { readonly summary: BenchmarkSummary; readonly blocking: readonly string[] } {
  const { summaryBase, baseline, baselinePath, emptyLoad } = input;
  const blocking: string[] = [...summaryBase.blocking];
  const comparison = evaluateAgainstBaseline(summaryBase, baseline, emptyLoad);
  blocking.push(...comparison.blocking);
  const baselineInfo: BenchmarkSummary["baseline"] =
    // Stryker disable next-line ConditionalExpression, LogicalOperator: main 只会同时提供 baseline 与 baselinePath 或都不提供，其余组合不可达
    baseline !== null && baselinePath !== undefined
      ? { path: baselinePath, compatible: true }
      : null;
  const uniqueBlocking = dedupeStrings(blocking);
  const verdict: BenchmarkVerdict = uniqueBlocking.length > 0 ? "blocked" : "pass";
  return {
    summary: {
      ...summaryBase,
      blocking: uniqueBlocking,
      verdict,
      diffs: comparison.diffs,
      ...(baselineInfo === null ? {} : { baseline: baselineInfo }),
    },
    blocking: uniqueBlocking,
  };
}

async function writeRunArtifacts(
  deps: MainDeps,
  dir: string,
  manifest: RunManifest,
  summary: BenchmarkSummary,
  turns: readonly TurnRecord[],
  blocking: readonly string[],
): Promise<void> {
  const turnsText = turns.map((turn) => JSON.stringify(turn)).join("\n");
  await deps.writeFile(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await deps.writeFile(join(dir, "turns.jsonl"), turnsText === "" ? "" : `${turnsText}\n`);
  await deps.writeFile(join(dir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  await deps.writeFile(join(dir, "report.md"), reportMarkdownOf(summary, manifest, blocking));
}

/** 入口：解参数 → 校验题集 →（dry-run 估算 / --go 采集对比）→ 写四件产物 → 退出码 0/1/2。 */
export async function main(
  argv: readonly string[],
  overrides: Partial<MainDeps> = {},
): Promise<number> {
  const deps = { ...defaultMainDeps(), ...overrides };
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (cause) {
    deps.writeError(`${messageOf(cause)}\n`);
    return 2;
  }

  if (args.arms !== undefined) {
    const { main: abMain } = await import("./benchmark-ab.ts");

    return await abMain(argv);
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

  const notReady = deps.checkReady();
  if (notReady !== null) {
    deps.writeError(`${notReady}\n`);
    return 2;
  }

  const config = deps.configOf();
  const env = deps.envOf();
  const now = deps.now();
  const identity: CurrentRunIdentity = {
    suite: suite.suite,
    version: suite.version,
    sha256: suite.sha256,
    repeat: args.repeat,
    seed: args.seed,
    config,
  };
  const resolved = await resolveBaselineOf(deps, args, identity);
  if (resolved.error !== null) {
    deps.writeError(`${resolved.error}\n`);
    return 2;
  }

  let corpus: CorpusFingerprint;
  try {
    corpus = await deps.prepareCorpus(suite.questions);
  } catch (cause) {
    deps.writeError(`${messageOf(cause)}\n`);
    return 2;
  }

  if (resolved.baseline !== null) {
    const incompatible = baselineIncompatibilityOf(resolved.baseline, { ...identity, corpus });
    if (incompatible !== null) {
      deps.writeError(`${incompatible}\n`);
      return 2;
    }
  }

  let outcome: CollectOutcome;
  try {
    outcome = await deps.collect({
      questions: suite.questions,
      repeat: args.repeat,
      seed: args.seed,
      maxTokens: args.maxTokens,
      corpus,
    });
  } catch (cause) {
    deps.writeError(`${messageOf(cause)}\n`);
    return 2;
  }

  const createdAt = isoIn8Timezone(now.getTime());
  const summaryBase = summarizeBenchmarkOf({
    suite: suite.suite,
    version: suite.version,
    sha256: suite.sha256,
    seed: args.seed,
    repeat: args.repeat,
    createdAt,
    questions: suite.questions,
    turns: outcome.turns,
    aborted: outcome.aborted,
    // Stryker disable next-line ConditionalExpression: abortReason 缺省时带 undefined 键与省略经 ?? 归一化后等价（同算子 true 变异仍由自定义理由用例杀掉，随行豁免）
    ...(outcome.abortReason === undefined ? {} : { abortReason: outcome.abortReason }),
  });
  const finalized = finalizeSummaryOf({
    summaryBase,
    baseline: resolved.baseline,
    baselinePath: args.baseline,
    emptyLoad: env.emptyLoad,
  });
  const manifest = manifestOf({
    suite,
    config,
    corpus: outcome.corpus,
    env,
    git: deps.gitOf(),
    seed: args.seed,
    repeat: args.repeat,
    createdAt,
    maxTokens: args.maxTokens,
    // Stryker disable next-line ConditionalExpression: price 缺省时带 undefined 键与省略经 ?? null 归一化后等价（同算子 true 变异仍由 --price 用例杀掉，随行豁免）
    ...(args.pricePerKToken === undefined ? {} : { pricePerKToken: args.pricePerKToken }),
    // Stryker disable next-line ConditionalExpression: baseline 缺省时带 undefined 键与省略经 ?? null 归一化后等价（同算子 true 变异仍由 --baseline 用例杀掉，随行豁免）
    ...(args.baseline === undefined ? {} : { baseline: args.baseline }),
  });

  const dir = `${REPORTS_ROOT}/${east8StampOf(now)}`;
  await writeRunArtifacts(
    deps,
    dir,
    manifest,
    finalized.summary,
    outcome.turns,
    finalized.blocking,
  );
  deps.write(`落盘：${dir}\n`);
  deps.write(
    `结论：${finalized.summary.verdict}${finalized.blocking.length === 0 ? "" : `（${finalized.blocking.join("；")}）`}\n`,
  );
  return finalized.blocking.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
