/**
 * System One 提示词语言 A/B 实验脚本（spec 12-23T23-09-systemone-prompt-lang-ab）。
 *
 * 只读：不改生产 criteria、不改配置、不写 `data/`。用生产同款 `SystemOneClient` 装配，
 * 对 50 条 rewrite 自包含判定样本与 50 条 SAG judge 样本，各跑中文与英文 criteria 两臂，
 * 每样本每臂重复 3 次，输出 markdown 报告到 stdout。
 *
 * 两侧只改 criteria / 判据文字，端点、模型、超时、state、question 其余完全一致：
 * - rewrite：A = 中文原版 criteria，B = 英文直译版 criteria（超时 3000ms，不重试）；
 * - SAG judge：A = 英文原版（CRITERION + TRUE/FALSE + SCORE_NOTE），B = 中文译本
 *   （超时 5000ms，按生产重试 3 次）。
 *
 * 用法：`ENV=dev bun run scripts/eval/prompt-lang-ab.ts`
 *       `ENV=dev bun run scripts/eval/prompt-lang-ab.ts --samples`（导出 100 条样本与 gold）
 */
import { chatJudgeConfigFromViper } from "../../app/chat/judge.ts";
import { chatRewriteConfigFromViper } from "../../app/chat/rewrite.ts";
import {
  missingSystemOneApiKeyMessage,
  systemOneClientOf,
  type SystemOneEndpointConfig,
  systemOneEndpointConfigFromViper,
} from "../../app/chat/systemone.ts";
import { viper } from "../../app/viper.ts";
import type {
  NoulAnswer,
  SystemOneClientKind,
  SystemOneQuestions,
  SystemOneRequestOptions,
} from "../../core/ai/providers/system-one.ts";
import { readOpencodeKey } from "./judge-ab.ts";
import { buildReport, type RunRecord, type Side, type SideArm } from "./prompt-lang-ab-report.ts";
import {
  buildRewriteSamples,
  REWRITE_CRITERIA,
  REWRITE_KEY,
  type RewriteArm,
  rewriteQuestionOf,
  type RewriteSample,
  validateRewriteSamples,
} from "./prompt-lang-ab-rewrite.ts";
import {
  buildSagSamples,
  SAG_CRITERIA,
  type SagArm,
  sagKeyOf,
  sagQuestionOf,
  type SagSample,
  sagStateOf,
  validateSagSamples,
} from "./prompt-lang-ab-sag.ts";

export const REPEATS = 3;
/** 4 路并发：压缩 600 次调用的墙钟，同时两侧与各臂共用同一并发口径。 */
export const CONCURRENCY = 4;
/** 与生产 `createQueryRewriter` 一致：判定失败就回退原句，不重试。 */
export const REWRITE_RETRIES = 0;
/** 与生产 `createChatJudge` 一致：只有超时重试 3 次。 */
export const SAG_RETRIES = 3;
/** 一次 noul 成功响应的保守估算：一个 `{"type":"noul","noul":x}` 小对象约 16 token。 */
export const OUTPUT_TOKENS_PER_ATTEMPT = 16;
/** 与生产 `rewrite.ts` / `app/sag/trace.ts` 同口径的判真门槛：truth ≥ 0.5。 */
export const TRUTH_THRESHOLD = 0.5;

export interface RunConfig {
  readonly client: SystemOneClientKind;
  readonly url: string;
  readonly model: string;
  readonly rewriteTimeoutMs: number;
  readonly rewriteRetries: number;
  readonly sagTimeoutMs: number;
  readonly sagRetries: number;
  readonly repeats: number;
  readonly concurrency: number;
}

export interface EvaluationClient {
  noul(
    questions: SystemOneQuestions,
    state: string,
    options?: SystemOneRequestOptions,
  ): Promise<NoulAnswer[]>;
}

export interface EvalTask {
  readonly side: Side;
  readonly sampleId: string;
  readonly category: string;
  readonly arm: SideArm;
  readonly repeat: number;
  readonly gold: boolean;
  readonly key: string;
  readonly questions: SystemOneQuestions;
  readonly state: string;
  readonly timeoutMs: number;
  readonly retries: number;
}

export interface FetchAttempt {
  readonly durationMs: number;
  readonly ok: boolean;
  readonly timedOut: boolean;
}

export interface EvaluateDeps {
  readonly model: string;
  readonly createClient: (input: {
    readonly timeoutMs: number;
    readonly retries: number;
    readonly fetchImpl: typeof fetch;
  }) => EvaluationClient;
}

export type TaskConfig = Pick<
  RunConfig,
  "rewriteTimeoutMs" | "rewriteRetries" | "sagTimeoutMs" | "sagRetries" | "repeats"
>;

/** 两侧样本 × 两臂 × 重复次数 → 交错顺序的任务清单（奇偶轮交换 A/B 先后）。 */
export function buildTasks(
  samples: { readonly rewrite: readonly RewriteSample[]; readonly sag: readonly SagSample[] },
  config: TaskConfig,
): EvalTask[] {
  const tasks: EvalTask[] = [];
  const rewriteArms: readonly RewriteArm[] = ["zh", "en"];
  for (const sample of samples.rewrite) {
    for (let repeat = 1; repeat <= config.repeats; repeat += 1) {
      const order =
        repeat % 2 === 1 ? rewriteArms : ([...rewriteArms].reverse() as readonly RewriteArm[]);
      for (const arm of order) {
        tasks.push({
          side: "rewrite",
          sampleId: sample.id,
          category: sample.category,
          arm,
          repeat,
          gold: sample.gold,
          key: REWRITE_KEY,
          questions: rewriteQuestionOf(sample.question, REWRITE_CRITERIA[arm]),
          state: sample.state,
          timeoutMs: config.rewriteTimeoutMs,
          retries: config.rewriteRetries,
        });
      }
    }
  }

  const sagArms: readonly SagArm[] = ["en", "zh"];
  for (const sample of samples.sag) {
    for (let repeat = 1; repeat <= config.repeats; repeat += 1) {
      const order = repeat % 2 === 1 ? sagArms : ([...sagArms].reverse() as readonly SagArm[]);
      for (const arm of order) {
        const criteria = SAG_CRITERIA[arm];
        tasks.push({
          side: "sag",
          sampleId: sample.id,
          category: sample.category,
          arm,
          repeat,
          gold: sample.gold,
          key: sagKeyOf(sample.candidate.id),
          questions: sagQuestionOf(sample.candidate, criteria),
          state: sagStateOf(sample.query, sample.evidence, criteria.scoreNote),
          timeoutMs: config.sagTimeoutMs,
          retries: config.sagRetries,
        });
      }
    }
  }

  return tasks;
}

function isTimeoutCause(cause: unknown): boolean {
  if (cause instanceof DOMException) {
    return cause.name === "TimeoutError" || cause.name === "AbortError";
  }

  return cause instanceof Error && /timeout|超时|abort/i.test(`${cause.name} ${cause.message}`);
}

/** 给每次 HTTP 尝试计时并记下是否超时中止；不改变请求与响应。 */
export function trackingFetch(sink: FetchAttempt[], base: typeof fetch = fetch): typeof fetch {
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const startedAt = performance.now();
    try {
      const response = await base(input, init);
      sink.push({
        durationMs: Math.round(performance.now() - startedAt),
        ok: response.ok,
        timedOut: false,
      });
      return response;
    } catch (cause) {
      sink.push({
        durationMs: Math.round(performance.now() - startedAt),
        ok: false,
        timedOut: isTimeoutCause(cause),
      });
      throw cause;
    }
  };

  return Object.assign(wrapped, { preconnect: base.preconnect });
}

/**
 * 按字符集加权估算 token：ASCII 记 1/4，非 ASCII（中文、全角标点等）记 1。
 * 不能用 `JSON.stringify(...).length / 4`：中文会被系统性低估到不足实际的 1/4。
 */
export function weightedTokenCount(text: string): number {
  let total = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0);
    // Stryker disable next-line ConditionalExpression: for...of 的 char 非空，codePointAt(0) 恒有值，!== undefined 恒真
    total += codePoint !== undefined && codePoint <= 0x7f ? 0.25 : 1;
  }

  return Math.ceil(total);
}

function estimateInputTokens(model: string, task: EvalTask): number {
  return weightedTokenCount(
    JSON.stringify({ model, state: task.state, questions: task.questions }),
  );
}

/** 跑一条判定：失败与超时折成记录字段，不抛；token 按尝试次数估算。 */
export async function evaluateTask(deps: EvaluateDeps, task: EvalTask): Promise<RunRecord> {
  const attempts: FetchAttempt[] = [];
  let callAttempts = 0;
  const startedAt = performance.now();
  let truth: number | null = null;
  let error: string | null = null;
  try {
    const client = deps.createClient({
      timeoutMs: task.timeoutMs,
      retries: task.retries,
      fetchImpl: trackingFetch(attempts),
    });
    const answers = await client.noul(task.questions, task.state, {
      onAttempt: () => {
        callAttempts += 1;
      },
    });
    const answer = answers.find((row) => row.key === task.key);
    if (answer === undefined) {
      throw new Error(`systemone 没有回答 ${task.key}`);
    }

    truth = answer.truth;
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }

  const durationMs = Math.round(performance.now() - startedAt);
  const attemptsCount = Math.max(callAttempts, attempts.length);
  const predicted = truth === null ? null : truth >= TRUTH_THRESHOLD;
  const timeout =
    error !== null &&
    (attempts.some((attempt) => attempt.timedOut) || /未响应|超时|timeout/i.test(error));
  const inputTokens = estimateInputTokens(deps.model, task) * attemptsCount;

  return {
    side: task.side,
    sampleId: task.sampleId,
    category: task.category,
    arm: task.arm,
    repeat: task.repeat,
    gold: task.gold,
    truth,
    predicted,
    correct: predicted === null ? null : predicted === task.gold,
    durationMs,
    error,
    timeout,
    attempts: attemptsCount,
    timedOutAttempts: attempts.filter((attempt) => attempt.timedOut).length,
    inputTokens,
    outputTokens: OUTPUT_TOKENS_PER_ATTEMPT * attemptsCount,
  };
}

/** 固定并发跑完任务，结果顺序与入参一致。 */
export async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`并发必须是 ≥1 的整数，收到 ${String(concurrency)}`);
  }

  // Stryker disable next-line ArrayDeclaration: 每个下标都会被 worker 赋值，预分配长度与否最终数组长度与内容一致
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index] as T, index);
    }
  });
  await Promise.all(runners);

  return results;
}

export async function runExperiment(
  deps: EvaluateDeps,
  tasks: readonly EvalTask[],
  concurrency: number,
): Promise<RunRecord[]> {
  return runPool(tasks, concurrency, (task) => evaluateTask(deps, task));
}

/** 生产配置读入：正文字段与两侧超时/重试口径都从 viper 取，重试固定按生产装配。 */
export function defaultRunConfig(): RunConfig {
  const endpoint = systemOneEndpointConfigFromViper();
  const rewrite = chatRewriteConfigFromViper();
  const sag = chatJudgeConfigFromViper();

  return {
    client: endpoint.client,
    url: endpoint.url,
    model: endpoint.model,
    rewriteTimeoutMs: rewrite.judgeTimeoutMs,
    rewriteRetries: REWRITE_RETRIES,
    sagTimeoutMs: sag.timeoutMs,
    sagRetries: SAG_RETRIES,
    repeats: REPEATS,
    concurrency: CONCURRENCY,
  };
}

/** key 只从配置或既有取 key 入口来，不读取、不打印其他来源。 */
export async function resolveApiKey(
  client: SystemOneClientKind,
  readConfig: (key: string, fallback: string) => string = (key, fallback) =>
    viper.getString(key, fallback),
  readAuthKey: () => Promise<string> = readOpencodeKey,
): Promise<string> {
  const fromConfig = readConfig(`${client}.api_key`, "").trim();
  if (fromConfig !== "") {
    return fromConfig;
  }

  if (client === "opencode") {
    return readAuthKey();
  }

  throw new Error(missingSystemOneApiKeyMessage(client));
}

export interface LoadConfigDeps {
  readonly config: RunConfig;
  readonly readConfig: (key: string, fallback: string) => string;
  readonly readAuthKey: () => Promise<string>;
}

export function defaultLoadConfigDeps(): LoadConfigDeps {
  return {
    config: defaultRunConfig(),
    readConfig: (key, fallback) => viper.getString(key, fallback),
    readAuthKey: readOpencodeKey,
  };
}

export async function loadDefaultConfig(deps: LoadConfigDeps = defaultLoadConfigDeps()): Promise<{
  readonly config: RunConfig;
  readonly apiKey: string;
}> {
  const apiKey = await resolveApiKey(deps.config.client, deps.readConfig, deps.readAuthKey);

  return { config: deps.config, apiKey };
}

export interface MainDeps {
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
  readonly env: string;
  readonly now: () => Date;
  readonly load: () => Promise<{ readonly config: RunConfig; readonly apiKey: string }>;
  readonly createClient: (input: {
    readonly config: RunConfig;
    readonly apiKey: string;
    readonly timeoutMs: number;
    readonly retries: number;
    readonly fetchImpl: typeof fetch;
  }) => EvaluationClient;
}

/** 东八区时间（UTC+8 无夏令时）：测试与报告都用同一个字符串形状。 */
export function easternTimeOf(date: Date): string {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().replace("T", " ").slice(0, 19);
}

export function defaultMainDeps(): MainDeps {
  return {
    write: (text) => {
      process.stdout.write(text);
    },
    writeError: (text) => {
      process.stderr.write(text);
    },
    env: process.env.ENV ?? "dev",
    now: () => new Date(),
    load: loadDefaultConfig,
    createClient: (input) => {
      const endpoint: SystemOneEndpointConfig = {
        client: input.config.client,
        url: input.config.url,
        model: input.config.model,
      };
      return systemOneClientOf(endpoint, {
        apiKey: input.apiKey,
        timeoutMs: input.timeoutMs,
        retries: input.retries,
        fetchImpl: input.fetchImpl,
      });
    },
  };
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  overrides: Partial<MainDeps> = {},
): Promise<number> {
  const deps = { ...defaultMainDeps(), ...overrides };
  const rewrite = buildRewriteSamples();
  const sag = buildSagSamples();
  if (argv.includes("--samples")) {
    deps.write(`${JSON.stringify({ rewrite, sag }, null, 2)}\n`);
    return 0;
  }

  // Stryker disable next-line ArrayDeclaration: 两个样本构造器固定产出合法样本，校验错误列表恒空，单测无法触发该分支
  const errors = [...validateRewriteSamples(rewrite), ...validateSagSamples(sag)];
  // Stryker disable next-line ConditionalExpression, BlockStatement: 同上，errors 恒空，错误分支不可达
  if (errors.length > 0) {
    // Stryker disable next-line StringLiteral: errors 恒空，分支不可达
    deps.writeError(`样本校验失败：\n${errors.join("\n")}\n`);
    return 1;
  }

  let loaded: { readonly config: RunConfig; readonly apiKey: string };
  try {
    loaded = await deps.load();
  } catch (cause) {
    deps.writeError(`${cause instanceof Error ? cause.message : String(cause)}\n`);
    return 1;
  }

  const tasks = buildTasks({ rewrite, sag }, loaded.config);
  const records = await runExperiment(
    {
      model: loaded.config.model,
      createClient: (input) =>
        deps.createClient({
          config: loaded.config,
          apiKey: loaded.apiKey,
          timeoutMs: input.timeoutMs,
          retries: input.retries,
          fetchImpl: input.fetchImpl,
        }),
    },
    tasks,
    loaded.config.concurrency,
  );
  deps.write(
    buildReport({
      generatedAt: easternTimeOf(deps.now()),
      env: deps.env,
      clientName: loaded.config.client,
      url: loaded.config.url,
      model: loaded.config.model,
      rewriteTimeoutMs: loaded.config.rewriteTimeoutMs,
      rewriteRetries: loaded.config.rewriteRetries,
      sagTimeoutMs: loaded.config.sagTimeoutMs,
      sagRetries: loaded.config.sagRetries,
      repeats: loaded.config.repeats,
      concurrency: loaded.config.concurrency,
      records,
    }),
  );

  return 0;
}

// 只有 `bun run` 才走这里：子进程跑的用例进不了覆盖统计，留着这条会变成 noCoverage 存活体
// Stryker disable next-line BlockStatement: 命令行入口，单测不覆盖
if (import.meta.main) {
  // Stryker disable next-line MethodExpression: 命令行入口，单测不覆盖
  process.exitCode = await main(process.argv.slice(2));
}
