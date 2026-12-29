/**
 * SAG2 全语料复现入口（spec 12-24T16-31-sag2-repro-compare）。
 *
 * 默认 dry-run：只读本地数据、打印文档/题数与 token / 花费估算，不联网、不调模型。
 * `--go` 才跑真实 JEV 判定；`--download` 先拉固定修订的数据；`--index-only` 只建索引。
 *
 * 例：
 *   bun scripts/eval/sag-wiki/run.ts --download --index-only
 *   bun scripts/eval/sag-wiki/run.ts --limit 10 --price 0.002
 *   bun scripts/eval/sag-wiki/run.ts --go --concurrency 20 --budget-usd 25
 *   bun scripts/eval/sag-wiki/run.ts --go --sample 50 --seed 1 --arms sag2,shallow-2
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  EvidenceJudge,
  type FtsStore,
  JevClassifier,
  type Judge,
  type RetrievalOptions,
} from "@needle/ai/node";

import { chatJudgeConfigFromViper } from "../../../app/chat/judge.ts";
import { systemOneEndpointConfigFromViper } from "../../../app/chat/systemone.ts";
import { currentLlmSettings, missingLlmApiKeyMessage } from "../../../app/llm/settings.ts";
import { viper } from "../../../app/viper.ts";
import { createLlmClient } from "../../../core/llm/client.ts";
import { readOpencodeKey } from "../judge-ab.ts";
import {
  type CorpusDoc,
  downloadSag2Dataset,
  loadSag2Dataset,
  meanMetrics,
  recallOf,
  SAG2_DATA_ROOT,
  SAG2_DATASETS,
  SAG2_K_VALUES,
  type Sag2Dataset,
  type Sag2DatasetName,
  type Sag2Question,
} from "./data.ts";
import {
  buildIndex,
  mapPool,
  PRODUCTION_CANDIDATE_K,
  type QueryRewriter,
  type QuestionRun,
  REWRITE_EVIDENCE_LIMIT,
  REWRITE_EVIDENCE_TEXT_CHARS,
  REWRITE_MAX_QUERY_CHARS,
  REWRITE_MAX_TOKENS,
  REWRITE_MODEL,
  REWRITE_PROMPT_VERSION,
  REWRITE_SYSTEM_PROMPT,
  rewriteQueryFromLlm,
  runSag2Question,
  runShallow2Question,
  runShallow2RewriteQuestion,
  SAG2_PROTOCOL,
  type Sag2Arm,
  sampleQuestionsOf,
  SHALLOW2_PROTOCOL,
  weightedTokenCount,
} from "./runner.ts";

/** Jev 输入 $0.042 / 百万 token（$0.000042 / K token，输出免费）；见 2026-11-28 调研。 */
export const DEFAULT_PRICE_PER_K = 0.000042;
/** DeepSeek 官方价目 peak 档（2026-12-24 抓取）：输入 $0.3/M、输出 $1.2/M。 */
export const DEEPSEEK_INPUT_PRICE_PER_K = 0.0003;
export const DEEPSEEK_OUTPUT_PRICE_PER_K = 0.0012;
/** dry-run 改写估算：固定提示词与格式包裹开销约 300 token。 */
export const REWRITE_PROMPT_OVERHEAD_TOKENS = 300;
/** dry-run 改写输出估算：短 JSON + 一条 query 约 128 token。 */
export const REWRITE_ESTIMATE_OUTPUT_TOKENS = 128;
/** 改写请求超时 30s；单轮检索时限是 15s，改写不应拖住整体。 */
export const REWRITE_TIMEOUT_MS = 30_000;
/** 改写请求网络重试 2 次。 */
export const REWRITE_MAX_RETRIES = 2;
export const DEFAULT_BUDGET_USD = 25;
export const DEFAULT_CONCURRENCY = 20;
export const DEFAULT_OUTPUT_ROOT = "reports/sag2";
/** 论文参考口径（SAG-Benchmark JevClient）的评判批次 token 预算：64k；生产缺省仍 32k。 */
export const DEFAULT_BENCH_CONTEXT_TOKENS = 64_000;

export interface RunArgs {
  readonly datasets: readonly Sag2DatasetName[];
  readonly limit: number;
  readonly offset: number;
  readonly sample: number;
  readonly seed: number;
  readonly concurrency: number;
  readonly price: number;
  readonly budgetUsd: number;
  readonly deadlineMs: number;
  readonly chunkChars: number;
  readonly candidateK: number;
  readonly seedK: number;
  readonly expansionTermLimit: number;
  readonly maxHops: number;
  readonly contextTokens: number;
  readonly batchLimit: number;
  readonly arms: readonly Sag2Arm[];
  readonly output: string | undefined;
  readonly download: boolean;
  readonly indexOnly: boolean;
  readonly go: boolean;
}

function flagOf(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) {
    return undefined;
  }

  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${name} 缺值`);
  }

  return value;
}

function intFlagOf(argv: readonly string[], name: string, fallback: number, min: number): number {
  const raw = flagOf(argv, name);
  if (raw === undefined) {
    return fallback;
  }

  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} 要是 ≥${String(min)} 的整数，收到 ${JSON.stringify(raw)}`);
  }

  return value;
}

function numberFlagOf(argv: readonly string[], name: string, fallback: number): number {
  const raw = flagOf(argv, name);
  if (raw === undefined) {
    return fallback;
  }

  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} 要是 ≥0 的数字，收到 ${JSON.stringify(raw)}`);
  }

  return value;
}

export function parseRunArgs(argv: readonly string[]): RunArgs {
  const datasetsRaw = flagOf(argv, "--datasets") ?? "all";
  const datasets =
    datasetsRaw === "all"
      ? [...SAG2_DATASETS]
      : datasetsRaw.split(",").map((item) => {
          if (!(SAG2_DATASETS as readonly string[]).includes(item)) {
            throw new Error(`不认识的 --datasets 项：${item}`);
          }

          return item as Sag2DatasetName;
        });
  const armsRaw = flagOf(argv, "--arms") ?? "sag2,shallow-2";
  const arms = armsRaw.split(",").map((item) => {
    if (item !== "sag2" && item !== "shallow-2" && item !== "shallow-2-rewrite") {
      throw new Error(`不认识的 --arms 项：${item}`);
    }

    return item as Sag2Arm;
  });
  const output = flagOf(argv, "--output");
  const sample = intFlagOf(argv, "--sample", 0, 0);
  if (sample > 0 && (argv.includes("--limit") || argv.includes("--offset"))) {
    throw new Error("--sample 与 --limit/--offset 不能同时用：抽样固定从整池洗牌取前 n");
  }

  return {
    datasets,
    limit: intFlagOf(argv, "--limit", 0, 0),
    offset: intFlagOf(argv, "--offset", 0, 0),
    sample,
    seed: intFlagOf(argv, "--seed", 1, 0),
    concurrency: intFlagOf(argv, "--concurrency", DEFAULT_CONCURRENCY, 1),
    price: numberFlagOf(argv, "--price", DEFAULT_PRICE_PER_K),
    budgetUsd: numberFlagOf(argv, "--budget-usd", DEFAULT_BUDGET_USD),
    deadlineMs: intFlagOf(argv, "--deadline-ms", 15_000, 1),
    chunkChars: intFlagOf(argv, "--chunk-chars", SAG2_PROTOCOL.chunkChars, 400),
    candidateK: intFlagOf(argv, "--candidate-k", SAG2_PROTOCOL.candidateK, 1),
    seedK: intFlagOf(argv, "--seed-k", SAG2_PROTOCOL.seedK, 1),
    expansionTermLimit: intFlagOf(
      argv,
      "--expansion-term-limit",
      SAG2_PROTOCOL.expansionTermLimit,
      1,
    ),
    maxHops: intFlagOf(argv, "--max-hops", SAG2_PROTOCOL.maxHops, 0),
    contextTokens: intFlagOf(argv, "--context-tokens", DEFAULT_BENCH_CONTEXT_TOKENS, 1000),
    batchLimit: intFlagOf(argv, "--batch-limit", 1000, 1),
    arms: [...new Set(arms)],
    output,
    download: argv.includes("--download"),
    indexOnly: argv.includes("--index-only"),
    go: argv.includes("--go"),
  };
}

export function east8StampOf(date: Date): string {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19)
    .replaceAll(":", "-")
    .replaceAll(" ", "_");
}

function costOf(inputTokens: number, outputTokens: number, pricePerK: number): number {
  return ((inputTokens + outputTokens) / 1000) * pricePerK;
}

/** LLM 改写花费用 DeepSeek 官方 peak 单价（输入 $0.3/M、输出 $1.2/M）。 */
export function rewriteCostOf(inputTokens: number, outputTokens: number): number {
  return (
    (inputTokens / 1000) * DEEPSEEK_INPUT_PRICE_PER_K +
    (outputTokens / 1000) * DEEPSEEK_OUTPUT_PRICE_PER_K
  );
}

export interface DryRunArmEstimate {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly rewriteInputTokens?: number;
  readonly rewriteOutputTokens?: number;
}

export interface DryRunEstimate {
  readonly dataset: Sag2DatasetName;
  readonly questions: number;
  readonly docs: number;
  readonly avgDocTokens: number;
  readonly perArm: Readonly<Record<Sag2Arm, DryRunArmEstimate>>;
}

/** dry-run 估算：按全量语料平均文档长度 × 每臂候选判定次数，不含重叠/状态精确值。 */
export function estimateOf(
  dataset: Sag2Dataset,
  arms: readonly Sag2Arm[],
  limit: number,
  pricePerK: number,
  protocol: { readonly candidateK?: number; readonly maxHops?: number } = {},
): DryRunEstimate {
  const totalDocChars = dataset.docs.reduce(
    (sum, doc: CorpusDoc) => sum + weightedTokenCount(`${doc.title}\n${doc.text}`),
    0,
  );
  const avgDocTokens = dataset.docs.length === 0 ? 0 : totalDocChars / dataset.docs.length;
  const questions =
    limit > 0 ? Math.min(limit, dataset.questions.length) : dataset.questions.length;
  const candidateK = protocol.candidateK ?? SAG2_PROTOCOL.candidateK;
  const maxHops = protocol.maxHops ?? SAG2_PROTOCOL.maxHops;
  const perArm: Record<string, DryRunArmEstimate> = {};
  for (const arm of arms) {
    if (arm === "shallow-2-rewrite") {
      const calls = 2;
      const candidates = PRODUCTION_CANDIDATE_K;
      const judgeInput =
        questions * calls * candidates * (avgDocTokens + 80) + questions * calls * 2000;
      const judgeOutput = questions * calls * candidates * 16;
      const evidenceTokens = Math.min(
        avgDocTokens,
        weightedTokenCount("x".repeat(REWRITE_EVIDENCE_TEXT_CHARS)),
      );
      const rewriteInput =
        questions * (REWRITE_EVIDENCE_LIMIT * evidenceTokens + REWRITE_PROMPT_OVERHEAD_TOKENS);
      const rewriteOutput = questions * REWRITE_ESTIMATE_OUTPUT_TOKENS;
      const inputTokens = judgeInput + rewriteInput;
      const outputTokens = judgeOutput + rewriteOutput;
      perArm[arm] = {
        inputTokens,
        outputTokens,
        costUsd:
          costOf(judgeInput, judgeOutput, pricePerK) + rewriteCostOf(rewriteInput, rewriteOutput),
        rewriteInputTokens: rewriteInput,
        rewriteOutputTokens: rewriteOutput,
      };
      continue;
    }

    const calls = arm === "sag2" ? maxHops + 1 : 2;
    const candidates = arm === "sag2" ? candidateK : PRODUCTION_CANDIDATE_K;
    const inputTokens =
      questions * calls * candidates * (avgDocTokens + 80) + questions * calls * 2000;
    const outputTokens = questions * calls * candidates * 16;
    perArm[arm] = {
      inputTokens,
      outputTokens,
      costUsd: costOf(inputTokens, outputTokens, pricePerK),
    };
  }

  return {
    dataset: dataset.name,
    questions,
    docs: dataset.docs.length,
    avgDocTokens: Math.round(avgDocTokens),
    perArm: perArm as DryRunEstimate["perArm"],
  };
}

/** 汇总一个 dataset/arm 组的行：计数、逐键宏平均（只算完成的题）与 token 总量。 */
export function computeSummary(rows: readonly Record<string, unknown>[]) {
  const completed = rows.filter((row) => typeof row["error"] !== "string");
  // 宏平均只算完成的题：error 行的 metrics 是全 0，计进去会把指标低估（与报告「n 题有效」口径一致）。
  const metrics = meanMetrics(completed.map((row) => row["metrics"] as Record<string, number>));
  const totalInput = rows.reduce((sum, row) => sum + Number(row["inputTokens"] ?? 0), 0);
  const totalOutput = rows.reduce((sum, row) => sum + Number(row["outputTokens"] ?? 0), 0);
  const totalRewriteCalls = rows.reduce((sum, row) => sum + Number(row["rewriteCalls"] ?? 0), 0);
  const totalRewriteInput = rows.reduce(
    (sum, row) => sum + Number(row["rewriteInputTokens"] ?? 0),
    0,
  );
  const totalRewriteOutput = rows.reduce(
    (sum, row) => sum + Number(row["rewriteOutputTokens"] ?? 0),
    0,
  );
  const meanOf = (key: string) =>
    completed.length === 0
      ? 0
      : completed.reduce((sum, row) => sum + Number(row[key] ?? 0), 0) / completed.length;
  return {
    questions: rows.length,
    completed: completed.length,
    errors: rows.length - completed.length,
    truncated: rows.filter((row) => row["truncated"] === true).length,
    metrics,
    avgElapsedMs: meanOf("elapsedMs"),
    avgJudgeCalls: meanOf("judgeCalls"),
    avgJudgeAttempts: meanOf("judgeAttempts"),
    avgSagSearchCalls: meanOf("sagSearchCalls"),
    avgRewriteCalls: meanOf("rewriteCalls"),
    inputTokens: totalInput,
    outputTokens: totalOutput,
    rewriteCalls: totalRewriteCalls,
    rewriteInputTokens: totalRewriteInput,
    rewriteOutputTokens: totalRewriteOutput,
    rewriteFallbacks: rows.filter((row) => row["rewriteFallback"] === true).length,
    rewriteUsageEstimated: rows.filter((row) => row["rewriteUsageEstimated"] === true).length,
  };
}

export async function resolveJudge(
  contextTokens: number,
  batchLimit: number,
  readOpencodeKeyImpl: () => Promise<string> = readOpencodeKey,
): Promise<Judge> {
  const endpoint = systemOneEndpointConfigFromViper();
  const config = chatJudgeConfigFromViper();
  let apiKey = viper.getString(`${endpoint.client}.api_key`, "").trim();
  if (apiKey === "" && endpoint.client === "opencode") {
    apiKey = await readOpencodeKeyImpl();
  }

  if (apiKey === "") {
    throw new Error(`缺 ${endpoint.client}.api_key`);
  }

  const client = new JevClassifier({
    apiKey,
    clientKind: endpoint.client,
    session: crypto.randomUUID(),
    model: endpoint.model,
    timeoutMs: config.timeoutMs,
    retries: 3,
    contextTokens,
    batchLimit,
  });
  return new EvidenceJudge(client);
}

type RowMap = Record<string, unknown>;
type BudgetState = { spentUsd: number; exceeded: boolean };

/** 建改写客户端：复用仓内 LLM 配置与 `createLlmClient`，仅在请求体注入 temperature=0 与 thinking disabled。 */
export function rewriterOf(): { readonly rewriter: QueryRewriter; readonly model: string } {
  const settings = currentLlmSettings();
  if (settings.baseUrl === undefined || settings.apiKey === undefined) {
    throw new Error(missingLlmApiKeyMessage());
  }

  const model = settings.model ?? REWRITE_MODEL;
  const baseFetch = globalThis.fetch;
  const fetchWithTemperature = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const raw = init?.body;
    if (typeof raw !== "string") {
      return baseFetch(input, init);
    }

    const body = JSON.parse(raw) as Record<string, unknown>;
    body["temperature"] = 0;
    // deepseek-flash 默认思考，256 token 输出上限会被思考吃光、content 为空；显式关掉思考。
    body["thinking"] = { type: "disabled" };
    return baseFetch(input, { ...init, body: JSON.stringify(body) });
  }) as unknown as typeof fetch;
  const llm = createLlmClient({
    baseUrl: settings.baseUrl,
    apiKey: settings.apiKey,
    model,
    // Stryker disable next-line ConditionalExpression: 到达此行时 provider 必非 undefined，条件恒 false 时与原 else 分支等价
    ...(settings.provider === undefined ? {} : { provider: settings.provider }),
    timeoutMs: REWRITE_TIMEOUT_MS,
    maxRetries: REWRITE_MAX_RETRIES,
    fetchImpl: fetchWithTemperature,
  });
  return {
    model,
    rewriter: (question, evidence) => rewriteQueryFromLlm(llm, question, evidence),
  };
}

export function manifestSignatureOf(value: RowMap): string {
  return JSON.stringify({
    model: value["model"],
    pricePerKToken: value["pricePerKToken"],
    budgetUsd: value["budgetUsd"],
    concurrency: value["concurrency"],
    deadlineMs: value["deadlineMs"],
    contextTokens: value["contextTokens"],
    batchLimit: value["batchLimit"],
    // 抽样是整池洗牌取前 n：同一 seed 下扩大 n 的选样包含旧 n 的全部题，续跑按 id 跳过即可，
    // 故签名只锁 seed 不锁 n，允许在同一目录里从 pilot 5 题扩到 50 题。
    seed: value["seed"],
    protocol: value["protocol"],
    arms: value["arms"],
    datasets: value["datasets"],
    rewrite: value["rewrite"],
  });
}

/** 输出目录已有 manifest 与 runs：校验参数一致，载入已完成的行并重写干净文件。 */
export function loadResumeRowsOf(
  outputDir: string,
  manifest: RowMap,
  price: number,
): { rows: RowMap[]; spentUsd: number } {
  const manifestPath = join(outputDir, "manifest.json");
  const runsPath = join(outputDir, "runs.jsonl");
  if (!existsSync(manifestPath) || !existsSync(runsPath)) {
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(runsPath, "");
    return { rows: [], spentUsd: 0 };
  }

  const previous = JSON.parse(readFileSync(manifestPath, "utf8")) as RowMap;
  if (manifestSignatureOf(previous) !== manifestSignatureOf(manifest)) {
    throw new Error(`输出目录 ${outputDir} 的 manifest 与本次参数不一致：换新目录或沿用原参数`);
  }

  const rows: RowMap[] = [];
  const seen = new Set<string>();
  let spentUsd = 0;
  for (const line of readFileSync(runsPath, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }

    const row = JSON.parse(line) as RowMap;
    if (typeof row["error"] === "string") {
      continue;
    }

    const key = `${String(row["dataset"])}|${String(row["arm"])}|${String(row["id"])}`;
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    rows.push(row);
    spentUsd += costOf(Number(row["inputTokens"] ?? 0), Number(row["outputTokens"] ?? 0), price);
  }

  writeFileSync(runsPath, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
  process.stdout.write(`${outputDir}: 复用已完成 ${String(rows.length)} 条，继续剩余题\n`);
  return { rows, spentUsd };
}

/** 跑一道题并立即写盘：出错也落错误行（续跑时重试），429 类错误叫停本轮。 */
export async function answerQuestionOf(input: {
  readonly dataset: Sag2Dataset;
  readonly arm: Sag2Arm;
  readonly question: Sag2Question;
  readonly store: FtsStore;
  readonly judge: Judge;
  readonly docByKey: ReadonlyMap<string, string>;
  readonly protocol: RetrievalOptions;
  readonly args: RunArgs;
  readonly model: string;
  readonly budget: BudgetState;
  readonly runsPath: string;
  readonly rewrite: QueryRewriter | undefined;
  readonly onAbort: () => void;
}): Promise<RowMap> {
  const runner =
    input.arm === "sag2"
      ? runSag2Question
      : input.arm === "shallow-2"
        ? runShallow2Question
        : runShallow2RewriteQuestion;
  let run: QuestionRun;
  try {
    run = await runner(
      input.store,
      input.judge,
      input.question.question,
      input.question.id,
      input.docByKey,
      input.protocol,
      {
        deadlineMs: input.args.deadlineMs,
        model: input.model,
        // Stryker disable next-line ConditionalExpression: rewrite 为 undefined 时 {rewrite: undefined} 与省略在 runner 内等价（?? fallback）
        ...(input.rewrite === undefined ? {} : { rewrite: input.rewrite }),
      },
    );
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (/429|usage limit|rate limit/iu.test(message)) {
      input.onAbort();
    }

    run = {
      arm: input.arm,
      id: input.question.id,
      question: input.question.question,
      retrievedDocs: [],
      elapsedMs: 0,
      truncated: false,
      sagSearchCalls: 0,
      hopCount: 0,
      judgeCalls: 0,
      judgeAttempts: 0,
      inputTokens: 0,
      outputTokens: 0,
      rewriteCalls: 0,
      rewriteInputTokens: 0,
      rewriteOutputTokens: 0,
      rewriteFallback: false,
      rewriteUsageEstimated: false,
      rewrittenQuery: "",
      error: message,
    };
  }

  input.budget.spentUsd +=
    costOf(run.inputTokens, run.outputTokens, input.args.price) +
    rewriteCostOf(run.rewriteInputTokens, run.rewriteOutputTokens);
  if (input.budget.spentUsd > input.args.budgetUsd) {
    input.budget.exceeded = true;
    process.stderr.write(
      `预算上限 $${String(input.args.budgetUsd)} 已越过（估算 $${input.budget.spentUsd.toFixed(2)}），停止派新题\n`,
    );
  }

  const row: RowMap = {
    dataset: input.dataset.name,
    arm: input.arm,
    id: input.question.id,
    question: input.question.question,
    retrievedDocs: run.retrievedDocs,
    metrics: recallOf(input.question.goldDocs, run.retrievedDocs, SAG2_K_VALUES),
    elapsedMs: run.elapsedMs,
    truncated: run.truncated,
    sagSearchCalls: run.sagSearchCalls,
    hopCount: run.hopCount,
    judgeCalls: run.judgeCalls,
    judgeAttempts: run.judgeAttempts,
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    rewriteCalls: run.rewriteCalls,
    rewriteInputTokens: run.rewriteInputTokens,
    rewriteOutputTokens: run.rewriteOutputTokens,
    rewriteFallback: run.rewriteFallback,
    rewriteUsageEstimated: run.rewriteUsageEstimated,
    rewrittenQuery: run.rewrittenQuery,
    ...(run.rewriteError === undefined ? {} : { rewriteError: run.rewriteError }),
    ...(run.error === undefined ? {} : { error: run.error }),
  };
  appendFileSync(input.runsPath, `${JSON.stringify(row)}\n`);
  return row;
}

/** 跑完一个（数据集 × 臂）分组：跳过续跑已完成的题，结果随完成写盘。 */
export async function runGroupOf(input: {
  readonly dataset: Sag2Dataset;
  readonly arm: Sag2Arm;
  readonly store: FtsStore;
  readonly judge: Judge;
  readonly docByKey: ReadonlyMap<string, string>;
  readonly selected: readonly Sag2Question[];
  readonly allRows: RowMap[];
  readonly args: RunArgs;
  readonly protocol: RetrievalOptions;
  readonly armsProtocol: RetrievalOptions;
  readonly runsPath: string;
  readonly budget: BudgetState;
  readonly model: string;
  readonly rewrite: QueryRewriter | undefined;
  readonly isAborted: () => boolean;
  readonly onAbort: () => void;
}): Promise<void> {
  const completedIds = new Set(
    input.allRows
      .filter((row) => row["dataset"] === input.dataset.name && row["arm"] === input.arm)
      .map((row) => String(row["id"])),
  );
  const pending = input.selected.filter((question) => !completedIds.has(question.id));
  let finished = 0;
  await mapPool(
    pending,
    input.args.concurrency,
    async (question): Promise<undefined> => {
      const row = await answerQuestionOf({
        dataset: input.dataset,
        arm: input.arm,
        question,
        store: input.store,
        judge: input.judge,
        docByKey: input.docByKey,
        protocol: input.armsProtocol,
        args: input.args,
        model: input.model,
        budget: input.budget,
        runsPath: input.runsPath,
        rewrite: input.rewrite,
        onAbort: input.onAbort,
      });
      input.allRows.push(row);
      finished += 1;
      if (finished % 50 === 0 || completedIds.size + finished === input.selected.length) {
        process.stdout.write(
          `${input.dataset.name}/${input.arm}: ${String(completedIds.size + finished)}/${String(input.selected.length)}，估算 $${input.budget.spentUsd.toFixed(2)}\n`,
        );
      }

      return undefined;
    },
    () => input.budget.exceeded || input.isAborted(),
  );
  const armRows = input.allRows.filter(
    (row) => row["dataset"] === input.dataset.name && row["arm"] === input.arm,
  );
  process.stdout.write(
    `${input.dataset.name}/${input.arm}: ${JSON.stringify(computeSummary(armRows))}\n`,
  );
}

export async function downloadDatasetsOf(
  names: readonly Sag2DatasetName[],
  root: string = SAG2_DATA_ROOT,
): Promise<void> {
  for (const name of names) {
    const downloaded = await downloadSag2Dataset(name, root);
    process.stdout.write(
      downloaded.length === 0
        ? `${name}: 数据文件已存在\n`
        : `${name}: 下载 ${downloaded.join(", ")}\n`,
    );
  }
}

export function printDryRunOf(datasets: readonly Sag2Dataset[], args: RunArgs): void {
  const wanted = args.sample > 0 ? args.sample : args.limit;
  const totals = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  for (const dataset of datasets) {
    const estimate = estimateOf(dataset, args.arms, wanted, args.price, {
      candidateK: args.candidateK,
      maxHops: args.maxHops,
    });
    process.stdout.write(
      `${dataset.name}: ${String(estimate.questions)} 题 / ${String(estimate.docs)} 篇，平均 ${String(estimate.avgDocTokens)} token/篇\n`,
    );
    for (const arm of args.arms) {
      const item = estimate.perArm[arm];
      totals.inputTokens += item.inputTokens;
      totals.outputTokens += item.outputTokens;
      totals.costUsd += item.costUsd;
      process.stdout.write(
        `  ${arm}: 估算输入 ${String(Math.round(item.inputTokens))} + 输出 ${String(Math.round(item.outputTokens))} tokens ≈ $${item.costUsd.toFixed(2)}\n`,
      );
    }
  }

  process.stdout.write(
    `合计（${String(args.arms.length)} 臂 × ${String(datasets.length)} 集）：估算输入 ${String(Math.round(totals.inputTokens))} + 输出 ${String(Math.round(totals.outputTokens))} tokens ≈ $${totals.costUsd.toFixed(2)}\n`,
  );

  if (!args.indexOnly) {
    process.stdout.write(
      `dry-run：未连接模型、未写库；加 --go 才真跑，--price ${String(args.price)}/K token\n`,
    );
  }
}

export async function indexDatasetsOf(
  datasets: readonly Sag2Dataset[],
  args: RunArgs,
  root: string = SAG2_DATA_ROOT,
): Promise<void> {
  for (const dataset of datasets) {
    const store = await buildIndex(dataset, `${root}/${dataset.name}.sqlite`, {
      chunkChars: args.chunkChars,
      log: (line) => process.stdout.write(`${line}\n`),
    });
    process.stdout.write(
      `${dataset.name}: 索引就绪（${String(store.chunkCount())} 片段，${String(dataset.docs.length)} 文档）\n`,
    );
    store.close();
  }
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  dataRoot: string = SAG2_DATA_ROOT,
): Promise<number> {
  const args = parseRunArgs(argv);
  if (args.download) {
    await downloadDatasetsOf(args.datasets, dataRoot);
  }

  const datasets: Sag2Dataset[] = [];
  for (const name of args.datasets) {
    try {
      datasets.push(await loadSag2Dataset(name, dataRoot));
    } catch (cause) {
      process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`);
      return 2;
    }
  }

  if (!args.go) {
    printDryRunOf(datasets, args);
  }

  if (args.indexOnly) {
    await indexDatasetsOf(datasets, args, dataRoot);
    if (!args.go) {
      return 0;
    }
  }

  if (!args.go) {
    return 0;
  }

  const protocol = {
    ...SAG2_PROTOCOL,
    chunkChars: args.chunkChars,
    candidateK: args.candidateK,
    seedK: args.seedK,
    expansionTermLimit: args.expansionTermLimit,
    maxHops: args.maxHops,
    topK: args.candidateK,
  };
  const model = "jev-1.14";
  const judge = await resolveJudge(args.contextTokens, args.batchLimit);
  const rewriteClient = args.arms.includes("shallow-2-rewrite") ? rewriterOf() : undefined;
  const rewriteConfig =
    rewriteClient === undefined
      ? null
      : {
          model: rewriteClient.model,
          temperature: 0,
          thinking: "disabled",
          maxTokens: REWRITE_MAX_TOKENS,
          evidenceLimit: REWRITE_EVIDENCE_LIMIT,
          evidenceTextChars: REWRITE_EVIDENCE_TEXT_CHARS,
          maxQueryChars: REWRITE_MAX_QUERY_CHARS,
          promptVersion: REWRITE_PROMPT_VERSION,
          systemPrompt: REWRITE_SYSTEM_PROMPT,
          timeoutMs: REWRITE_TIMEOUT_MS,
          maxRetries: REWRITE_MAX_RETRIES,
          inputPricePerKToken: DEEPSEEK_INPUT_PRICE_PER_K,
          outputPricePerKToken: DEEPSEEK_OUTPUT_PRICE_PER_K,
        };
  const outputDir = args.output ?? `${DEFAULT_OUTPUT_ROOT}/${east8StampOf(new Date())}`;
  mkdirSync(outputDir, { recursive: true });
  const manifest = {
    createdAt: new Date().toISOString(),
    model,
    pricePerKToken: args.price,
    budgetUsd: args.budgetUsd,
    concurrency: args.concurrency,
    deadlineMs: args.deadlineMs,
    contextTokens: args.contextTokens,
    batchLimit: args.batchLimit,
    sample: args.sample,
    seed: args.seed,
    protocol,
    arms: args.arms,
    rewrite: rewriteConfig,
    datasets: datasets.map((dataset) => ({
      name: dataset.name,
      docs: dataset.docs.length,
      questions: dataset.questions.length,
    })),
  };
  const manifestPath = join(outputDir, "manifest.json");
  const runsPath = join(outputDir, "runs.jsonl");
  const manifestWithCreated: RowMap = { ...manifest };
  const loaded = loadResumeRowsOf(outputDir, manifestWithCreated, args.price);
  const allRows = loaded.rows;
  const budget = { spentUsd: loaded.spentUsd, exceeded: false };
  let aborted = false;
  for (const dataset of datasets) {
    const store: FtsStore = await buildIndex(dataset, `${dataRoot}/${dataset.name}.sqlite`, {
      chunkChars: args.chunkChars,
      log: (line) => process.stdout.write(`${line}\n`),
    });
    const docByKey = new Map(dataset.docs.map((doc) => [doc.docKey, doc.fullDoc]));
    const selected =
      args.sample > 0
        ? sampleQuestionsOf(dataset.questions, args.sample, args.seed)
        : dataset.questions.slice(
            args.offset,
            args.limit > 0 ? args.offset + args.limit : dataset.questions.length,
          );
    for (const arm of args.arms) {
      const shallowCandidateK = Math.min(protocol.candidateK, PRODUCTION_CANDIDATE_K);
      const armsProtocol =
        arm === "shallow-2" || arm === "shallow-2-rewrite"
          ? {
              ...SHALLOW2_PROTOCOL,
              ...protocol,
              candidateK: shallowCandidateK,
              topK: shallowCandidateK,
              maxHops: 0,
            }
          : protocol;
      await runGroupOf({
        dataset,
        arm,
        store,
        judge,
        docByKey,
        selected,
        allRows,
        args,
        protocol,
        armsProtocol,
        runsPath,
        budget,
        model,
        rewrite: rewriteClient?.rewriter,
        isAborted: () => aborted,
        onAbort: () => {
          aborted = true;
        },
      });
    }

    store.close();
  }

  const summary: Record<string, unknown> = {
    manifest: JSON.parse(readFileSync(manifestPath, "utf8")) as unknown,
    spentUsd: budget.spentUsd,
    datasets: {},
  };
  const byGroup = new Map<string, Record<string, unknown>[]>();
  for (const row of allRows) {
    const key = `${String(row["dataset"])}/${String(row["arm"])}`;
    const group = byGroup.get(key) ?? [];
    group.push(row);
    byGroup.set(key, group);
  }

  const summaries: Record<string, unknown> = {};
  for (const [key, group] of byGroup) {
    summaries[key] = computeSummary(group);
  }

  summary["groups"] = summaries;
  summary["budgetExceeded"] = budget.exceeded;
  summary["aborted"] = aborted;
  writeFileSync(join(outputDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(
    `完成：${String(allRows.length)} 条记录，估算花费 $${budget.spentUsd.toFixed(2)}，产物 ${outputDir}\n`,
  );
  return aborted ? 1 : 0;
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (cause: unknown) => {
      process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`);
      process.exit(1);
    },
  );
}
