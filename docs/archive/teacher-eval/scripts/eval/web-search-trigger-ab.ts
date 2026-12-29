/**
 * Web 搜索触发 A/B 实验脚本（spec 12-24T08-42-web-search-trigger-ab）。
 *
 * 只读：不改工具实现 / 配置，不写 `data/`。夹具书在内存 SQLite 里建
 * FTS 索引，每轮新开 pi 会话。两臂共用同一模型、同一工具、同一检索计划；
 * baseline 取当前 `systemPromptFor(plan)`（生产已并入 v2 规则），trigger-rules 再在末尾追加评测规则。
 *
 * 默认 dry-run 只打印题集统计与花费估算；加 `--go` 才真跑。
 *
 * 用法：
 *   bun run scripts/eval/web-search-trigger-ab.ts
 *   ENV=dev bun run scripts/eval/web-search-trigger-ab.ts --go
 *   ENV=dev bun run scripts/eval/web-search-trigger-ab.ts --go --repeat 3 --report docs/benchmark-results/2026-12-24-web-search-trigger-ab-round2.md
 *   ENV=dev bun run scripts/eval/web-search-trigger-ab.ts --go --results docs/benchmark-results/2026-12-24-web-search-trigger-ab-results.json
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { Database } from "bun:sqlite";

import { runAgentLoop } from "../../app/chat/agent-loop.ts";
import {
  type ChatJudge,
  type ChatJudgeConfig,
  chatJudgeConfigFromViper,
  chatJudgeFromViper,
} from "../../app/chat/judge.ts";
import type { OpenLoopSession } from "../../app/chat/loop-session.ts";
import { openChatSession } from "../../app/chat/tools/pi-session.ts";
import { insertBook, insertChapters } from "../../app/dao/book.ts";
import { migrate, openDb } from "../../app/dao/db.ts";
import { queryUnits, type UnitRow } from "../../app/dao/unit.ts";
import { syncBook } from "../../app/sag/index.ts";
import { searchForChat } from "../../app/sag/search.ts";
import { searchPlanFromViper, viper } from "../../app/viper.ts";
import { FtsStore } from "@needle/ai/node";
import type { SagSearch } from "../../core/ai/tools/sag.ts";
import type { ChatScope } from "../../core/chat/scope.ts";
import { isoIn8Timezone } from "../../core/time.ts";
import {
  DATASET_PATH,
  parseWebSearchTriggerDataset,
  type WebSearchTriggerDataset,
} from "./web-search-trigger-dataset.ts";
import {
  aggregateMetrics,
  evaluateTurn,
  type TurnMetricsRecord,
  type TurnObservation,
} from "./web-search-trigger-metrics.ts";
import { armPromptOf, TRIGGER_ARMS, type TriggerArm } from "./web-search-trigger-prompt.ts";
import { type ArmRun, reportOfExperiment } from "./web-search-trigger-report.ts";

export interface Args {
  readonly go: boolean;
  readonly limit: number | null;
  readonly repeat: number;
  readonly concurrency: number;
  readonly pricePerKToken: number;
  readonly maxCostUsd: number;
  readonly reportPath: string | null;
  readonly resultsPath: string | null;
}

interface FlagMatch {
  readonly value: string;
  readonly nextIndex: number;
}

function flagValueOf(
  argv: readonly string[],
  index: number,
  arg: string,
  name: string,
): FlagMatch | null {
  let value: string | undefined;
  let nextIndex = index;
  if (arg === name) {
    value = argv[index + 1];
    nextIndex = index + 1;
  } else if (arg.startsWith(`${name}=`)) {
    value = arg.slice(name.length + 1);
  } else {
    return null;
  }

  if (value === undefined || value === "" || value.startsWith("--")) {
    throw new Error(`${name} 需要一个值`);
  }

  return { value, nextIndex };
}

function positiveIntOf(raw: string, name: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} 必须是 ≥1 的整数`);
  }

  return value;
}

function positiveNumberOf(raw: string, name: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} 必须是 >0 的数`);
  }

  return value;
}

/** 解析命令行：参数写坏当场抛，不带着默认值静默跑。 */
export function parseArgs(argv: readonly string[]): Args {
  let go = false;
  let limit: number | null = null;
  let repeat = 1;
  let concurrency = 3;
  let pricePerKToken = 0.002;
  let maxCostUsd = 5;
  let reportPath: string | null = null;
  let resultsPath: string | null = null;

  let index = 0;
  while (index < argv.length) {
    const arg = argv[index] as string;
    if (arg === "--go") {
      go = true;
      index += 1;
      continue;
    }

    const limitFlag = flagValueOf(argv, index, arg, "--limit");
    if (limitFlag !== null) {
      limit = positiveIntOf(limitFlag.value, "--limit");
      index = limitFlag.nextIndex + 1;
      continue;
    }

    const repeatFlag = flagValueOf(argv, index, arg, "--repeat");
    if (repeatFlag !== null) {
      repeat = positiveIntOf(repeatFlag.value, "--repeat");
      index = repeatFlag.nextIndex + 1;
      continue;
    }

    const concurrencyFlag = flagValueOf(argv, index, arg, "--concurrency");
    if (concurrencyFlag !== null) {
      concurrency = positiveIntOf(concurrencyFlag.value, "--concurrency");
      index = concurrencyFlag.nextIndex + 1;
      continue;
    }

    const priceFlag = flagValueOf(argv, index, arg, "--price");
    if (priceFlag !== null) {
      pricePerKToken = positiveNumberOf(priceFlag.value, "--price");
      index = priceFlag.nextIndex + 1;
      continue;
    }

    const maxCostFlag = flagValueOf(argv, index, arg, "--max-cost-usd");
    if (maxCostFlag !== null) {
      maxCostUsd = positiveNumberOf(maxCostFlag.value, "--max-cost-usd");
      index = maxCostFlag.nextIndex + 1;
      continue;
    }

    const reportFlag = flagValueOf(argv, index, arg, "--report");
    if (reportFlag !== null) {
      reportPath = reportFlag.value;
      index = reportFlag.nextIndex + 1;
      continue;
    }

    const resultsFlag = flagValueOf(argv, index, arg, "--results");
    if (resultsFlag !== null) {
      resultsPath = resultsFlag.value;
      index = resultsFlag.nextIndex + 1;
      continue;
    }

    throw new Error(`不认识的参数：${arg}`);
  }

  return { go, limit, repeat, concurrency, pricePerKToken, maxCostUsd, reportPath, resultsPath };
}

/** dry-run 粗估：每轮按 6k token；`--limit`、`--repeat` 与 `--price` 都要算进去。 */
export function dryRunEstimateUsd(
  questionCount: number,
  limit: number | null,
  pricePerKToken: number,
  repeat = 1,
): number {
  const limited = limit === null ? questionCount : Math.min(limit, questionCount);

  return ((limited * TRIGGER_ARMS.length * repeat * 6000) / 1000) * pricePerKToken;
}

/** 每道题的臂顺序交替：奇数题反过来，避免后跑臂恒吃热缓存。 */
export function armOrderOfQuestion(questionIndex: number): readonly TriggerArm[] {
  return questionIndex % 2 === 0 ? [...TRIGGER_ARMS] : [...TRIGGER_ARMS].reverse();
}

export interface FixtureWorld {
  readonly db: Database;
  readonly store: FtsStore;
  readonly units: readonly UnitRow[];
}

/** 把夹具书写进内存库并建 FTS 索引：不碰 `data/`，可反复复跑。 */
export async function buildFixtureWorld(dataset: WebSearchTriggerDataset): Promise<FixtureWorld> {
  // Stryker disable next-line StringLiteral: sqlite 空文件名等价私有临时库，读写行为与 :memory: 一致，外部不可观测
  const db = openDb(":memory:");
  migrate(db);
  insertBook(db, {
    id: dataset.book.id,
    sourceKind: "md",
    sourcePath: "/fixture/web-search-trigger.md",
    fileHash: `fixture-${dataset.version}`,
    pageCount: dataset.book.units.length,
    fileCount: dataset.book.chapters.length,
    language: dataset.book.language,
    importedAt: dataset.createdAt,
    title: dataset.book.title,
  });
  let chapterIndex = 0;
  const chapterIds = insertChapters(
    db,
    dataset.book.id,
    dataset.book.chapters.map((chapter) => ({
      title: chapter.title,
      level: chapter.level,
      startPage: chapter.startPage,
      parent: null,
    })),
    () => {
      const chapter = dataset.book.chapters[chapterIndex];

      chapterIndex += 1;
      // Stryker disable next-line ConditionalExpression, EqualityOperator, BlockStatement: insertChapters 的 nextId 与章草稿一一对应，越界分支不可达
      if (chapter === undefined) {
        // Stryker disable next-line StringLiteral: 同上，越界分支不可达
        throw new Error("夹具章数量不匹配");
      }

      return chapter.id;
    },
  );
  const chapterIdSet = new Set(chapterIds);
  for (const unit of dataset.book.units) {
    if (!chapterIdSet.has(unit.chapterId)) {
      throw new Error(`夹具单元 ${unit.id} 指向未知章 ${unit.chapterId}`);
    }

    db.run(
      `INSERT INTO unit (id, book_id, chapter_id, page, page_order, kind, text, y_top, y_bottom, source_path, line_start, line_end)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL)`,
      [unit.id, dataset.book.id, unit.chapterId, unit.page, unit.pageOrder, unit.kind, unit.text],
    );
  }

  // Stryker disable next-line ObjectLiteral, StringLiteral: 缺省 path 即 :memory:、language 本就未传；空文件名同私有临时库，行为等价
  const store = new FtsStore({ path: ":memory:" });
  await syncBook(store, db, dataset.book.id);
  const units = queryUnits(db, { bookId: dataset.book.id });

  return { db, store, units };
}

function webTraceTextOf(
  trace:
    | { readonly results?: readonly { readonly title: string; readonly snippet: string }[] }
    | undefined,
): string {
  return (trace?.results ?? []).map((result) => `${result.title} ${result.snippet}`).join(" ");
}

export interface RunTurnInput {
  readonly question: { readonly id: string; readonly text: string };
  readonly arm: TriggerArm;
  readonly plan: ReturnType<typeof searchPlanFromViper>;
  readonly judge: ChatJudge;
  readonly store: FtsStore;
  readonly units: readonly UnitRow[];
  readonly requestId: string;
  readonly runLoop?: typeof runAgentLoop;
  readonly openSessionWith?: typeof openChatSession;
  readonly searchWith?: typeof searchForChat;
}

/** 跑一轮：生产 loop 不修改；只通过 openSession 包装给非 baseline 臂换系统提示词。 */
export async function runTurn(input: RunTurnInput): Promise<TurnObservation> {
  const runLoop = input.runLoop ?? runAgentLoop;
  const openChat = input.openSessionWith ?? openChatSession;
  const searchChat = input.searchWith ?? searchForChat;
  const scope: ChatScope = { kind: "book" };
  const search: SagSearch = async (queries, rounds, deadlineAt) =>
    searchChat({
      store: input.store,
      judge: input.judge.judge,
      candidateK: input.judge.candidateK,
      scorer: input.judge.kind,
      queries,
      rounds,
      scope,
      subtree: new Set<string>(),
      units: input.units,
      ...(deadlineAt === undefined ? {} : { deadlineAt }),
    });
  const prompt = armPromptOf(input.arm, input.plan);
  const openSession: OpenLoopSession = (request) =>
    openChat(input.arm === "baseline" ? request : { ...request, systemPrompt: prompt });
  const toolCalls: TurnObservation["toolCalls"][number][] = [];
  const evidence = new Set<string>();
  let promptTokens = 0;
  let completionTokens = 0;
  let error: string | undefined;
  const startedAt = performance.now();

  try {
    for await (const event of runLoop({
      question: input.question.text,
      requestId: input.requestId,
      history: [],
      plan: input.plan,
      search,
      openSession,
      onTool: (record) => {
        for (const unitId of record.evidenceIds) {
          evidence.add(unitId);
        }

        toolCalls.push({
          name: record.name,
          query: record.query,
          ok: record.ok,
          durationMs: record.durationMs,
          evidenceIds: [...record.evidenceIds],
          webCount: record.web?.count ?? 0,
          webText: webTraceTextOf(record.web),
          ...(record.error === undefined ? {} : { error: record.error }),
        });
      },
    })) {
      if (event.type === "step" && event.step.kind === "llm") {
        promptTokens += event.step.usage.prompt_tokens;
        completionTokens += event.step.usage.completion_tokens;
      } else if (event.type === "answer") {
        for (const row of event.evidence) {
          evidence.add(row.unitId);
        }
      } else if (event.type === "error") {
        error = event.message;
      }
    }
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }

  return {
    toolCalls,
    evidenceUnitIds: [...evidence],
    promptTokens,
    completionTokens,
    totalMs: Math.round(performance.now() - startedAt),
    ...(error === undefined ? {} : { error }),
  };
}

async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  // Stryker disable next-line ArrayDeclaration: 每个下标都会被 worker 赋值，预分配与否最终数组同形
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

interface Task {
  readonly question: WebSearchTriggerDataset["questions"][number];
  readonly arm: TriggerArm;
  readonly order: number;
  readonly repeatIndex: number;
}

export type TurnRunner = (input: RunTurnInput) => Promise<TurnObservation>;

export interface ExperimentResult {
  readonly records: Readonly<Record<TriggerArm, readonly TurnMetricsRecord[]>>;
  readonly observations: Readonly<
    Record<
      TriggerArm,
      readonly { readonly questionId: string; readonly observation: TurnObservation }[]
    >
  >;
}

export async function runExperiment(input: {
  readonly dataset: WebSearchTriggerDataset;
  readonly world: FixtureWorld;
  readonly judge: ChatJudge;
  readonly plan: ReturnType<typeof searchPlanFromViper>;
  readonly concurrency: number;
  readonly pricePerKToken: number;
  readonly maxCostUsd: number;
  readonly limit: number | null;
  readonly repeat: number;
  readonly runTurn: TurnRunner;
  readonly onProgress?: (done: number, total: number, note: string) => void;
}): Promise<ExperimentResult> {
  const questions =
    input.limit === null ? input.dataset.questions : input.dataset.questions.slice(0, input.limit);
  const tasks: Task[] = [];
  for (const [questionIndex, question] of questions.entries()) {
    for (let repeatIndex = 0; repeatIndex < input.repeat; repeatIndex += 1) {
      for (const arm of armOrderOfQuestion(questionIndex)) {
        tasks.push({ question, arm, order: questionIndex, repeatIndex });
      }
    }
  }

  let spentUsd = 0;
  let done = 0;
  // Stryker disable next-line ArrayDeclaration: 每个下标都会被 mapPool 的 worker 赋值，预分配与否最终数组同形
  const recordAt: (TurnMetricsRecord | undefined)[] = new Array(tasks.length);
  // Stryker disable next-line ArrayDeclaration: 同上
  const observationAt: (TurnObservation | undefined)[] = new Array(tasks.length);

  await mapPool(tasks, input.concurrency, async (task, index) => {
    const observation = await input.runTurn({
      question: task.question,
      arm: task.arm,
      plan: input.plan,
      judge: input.judge,
      store: input.world.store,
      units: input.world.units,
      requestId: `web-trigger-${task.arm}-${task.question.id}-r${String(task.repeatIndex + 1)}-${String(index + 1)}`,
    });
    const record = evaluateTurn(task.question, observation, input.pricePerKToken);
    recordAt[index] = record;
    observationAt[index] = observation;
    spentUsd += record.estimatedCostUsd;
    done += 1;
    input.onProgress?.(done, tasks.length, `${task.arm}/${task.question.id}`);
    if (spentUsd > input.maxCostUsd) {
      throw new Error(
        `估算花费 ${spentUsd.toFixed(4)} USD 超过预算 ${input.maxCostUsd.toFixed(2)} USD，已停止`,
      );
    }
  });

  // 并发写入按任务下标落位：按题库顺序整理，报告与原始记录稳定可复现。
  const ordered = (arm: TriggerArm): readonly TurnMetricsRecord[] =>
    tasks
      .map((task, index) => ({ task, index }))
      .filter(({ task }) => task.arm === arm)
      .map(({ index }) => recordAt[index] as TurnMetricsRecord);

  const orderedObservations = (
    arm: TriggerArm,
  ): readonly { readonly questionId: string; readonly observation: TurnObservation }[] =>
    tasks
      .map((task, index) => ({ task, index }))
      .filter(({ task }) => task.arm === arm)
      .map(({ task, index }) => ({
        questionId: task.question.id,
        observation: observationAt[index] as TurnObservation,
      }));

  return {
    records: {
      baseline: ordered("baseline"),
      "trigger-rules": ordered("trigger-rules"),
    },
    observations: {
      baseline: orderedObservations("baseline"),
      "trigger-rules": orderedObservations("trigger-rules"),
    },
  };
}

function sha256HexOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export interface AbMainDeps {
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
  readonly readDataset: () => string;
  readonly hashOf: (text: string) => string;
  readonly judgeOf: () => ChatJudge | null;
  readonly planOf: () => ReturnType<typeof searchPlanFromViper>;
  readonly buildWorld: (dataset: WebSearchTriggerDataset) => Promise<FixtureWorld>;
  readonly runExperiment: (input: Parameters<typeof runExperiment>[0]) => Promise<ExperimentResult>;
  readonly judgeConfigOf: () => ChatJudgeConfig;
  readonly getString: (key: string, fallback: string) => string;
  readonly mkdir: (path: string, options: { readonly recursive: boolean }) => void;
  readonly writeFile: (path: string, text: string) => void;
  readonly now: () => number;
}

export function defaultMainDeps(): AbMainDeps {
  return {
    write: (text) => {
      process.stdout.write(text);
    },
    writeError: (text) => {
      process.stderr.write(text);
    },
    readDataset: () => readFileSync(DATASET_PATH, "utf8"),
    hashOf: sha256HexOf,
    judgeOf: chatJudgeFromViper,
    planOf: searchPlanFromViper,
    buildWorld: buildFixtureWorld,
    runExperiment,
    judgeConfigOf: chatJudgeConfigFromViper,
    getString: (key, fallback) => viper.getString(key, fallback),
    mkdir: (path, options) => {
      mkdirSync(path, options);
    },
    writeFile: (path, text) => {
      writeFileSync(path, text);
    },
    now: () => Date.now(),
  };
}

export async function main(
  argv: readonly string[],
  overrides: Partial<AbMainDeps> = {},
): Promise<number> {
  const deps = { ...defaultMainDeps(), ...overrides };
  const args = parseArgs(argv);
  const datasetText = deps.readDataset();
  const dataset = parseWebSearchTriggerDataset(datasetText);
  const datasetSha256 = deps.hashOf(datasetText);
  const counts = { A: 0, B: 0, C: 0 };
  for (const question of dataset.questions) {
    counts[question.category] += 1;
  }

  const limitedQuestionCount =
    args.limit === null ? dataset.questions.length : Math.min(args.limit, dataset.questions.length);
  const estimatedTurns = limitedQuestionCount * TRIGGER_ARMS.length * args.repeat;
  const estimatedCostUsd = dryRunEstimateUsd(
    dataset.questions.length,
    args.limit,
    args.pricePerKToken,
    args.repeat,
  );
  deps.write(
    `题集 ${DATASET_PATH}：${String(dataset.questions.length)} 题（A=${String(counts.A)} B=${String(counts.B)} C=${String(counts.C)}），夹具单元 ${String(dataset.book.units.length)} 条，sha256=${datasetSha256}\n` +
      `两臂共 ${String(estimatedTurns)} 轮真实问答（repeat=${String(args.repeat)}）；按每轮约 6k token、${String(args.pricePerKToken)} USD/K 粗估约 ${estimatedCostUsd.toFixed(2)} USD（上限 ${args.maxCostUsd.toFixed(2)} USD）\n`,
  );

  if (!args.go) {
    deps.write("只打印题集信息，没有跑。确认花费后加 --go 再执行。\n");

    return 0;
  }

  const judge = deps.judgeOf();
  if (judge === null) {
    deps.writeError("缺证据评判器 key（retrieval.systemone 那段 api_key）：无法检索\n");

    return 1;
  }

  const plan = deps.planOf();
  const world = await deps.buildWorld(dataset);
  const nowMs = deps.now();
  const generatedAt = isoIn8Timezone(nowMs).slice(0, 19).replace("T", " ");
  const stamp = isoIn8Timezone(nowMs).replaceAll(":", "-");
  const rawDir = `reports/web-search-trigger-ab/${stamp}`;
  const rawPath = args.resultsPath ?? `${rawDir}/results.json`;
  const env = process.env.ENV ?? "dev";
  const model = deps.getString("deepseek.model", "deepseek-flash");
  const baseUrl = deps.getString("deepseek.base_url", "https://api.deepseek.com");
  const judgeConfig = deps.judgeConfigOf();

  deps.write(
    `开跑：ENV=${env}，对话模型 ${model}，检索计划 ${plan}，并发 ${String(args.concurrency)}\n`,
  );

  const result = await deps.runExperiment({
    dataset,
    world,
    judge,
    plan,
    concurrency: args.concurrency,
    pricePerKToken: args.pricePerKToken,
    maxCostUsd: args.maxCostUsd,
    limit: args.limit,
    repeat: args.repeat,
    runTurn,
    onProgress: (done, total, note) => {
      if (done % 6 === 0 || done === total) {
        deps.write(`  进度 ${String(done)}/${String(total)}（${note}）\n`);
      }
    },
  });

  const arms: ArmRun[] = TRIGGER_ARMS.map((arm) => ({
    arm,
    metrics: aggregateMetrics(result.records[arm], args.pricePerKToken),
    records: result.records[arm],
  }));
  const baseline = arms[0];
  const candidate = arms[1];
  // Stryker disable next-line ConditionalExpression, LogicalOperator, EqualityOperator, BlockStatement: TRIGGER_ARMS 恒两项，arms[0] / arms[1] 不会缺
  if (baseline === undefined || candidate === undefined) {
    // Stryker disable next-line StringLiteral: 同上，分支不可达
    throw new Error("两臂结果缺失");
  }

  const report = reportOfExperiment({
    generatedAt,
    env,
    clientName: `deepseek（对话）+ ${judgeConfig.client}（证据评判）`,
    url: baseUrl,
    model,
    plan,
    datasetPath: DATASET_PATH,
    datasetVersion: dataset.version,
    datasetSha256,
    dataset,
    arms,
    rawResultsPath: rawPath,
    pricePerKToken: args.pricePerKToken,
    repeat: args.repeat,
    maxCostUsd: args.maxCostUsd,
  });

  deps.mkdir(dirname(rawPath), { recursive: true });
  deps.writeFile(
    rawPath,
    `${JSON.stringify(
      {
        createdAt: isoIn8Timezone(nowMs),
        datasetPath: DATASET_PATH,
        datasetVersion: dataset.version,
        datasetSha256,
        config: {
          env,
          model,
          baseUrl,
          plan,
          judgeClient: judgeConfig.client,
          judgeModel: judgeConfig.model,
          pricePerKToken: args.pricePerKToken,
          repeat: args.repeat,
          concurrency: args.concurrency,
          limit: args.limit,
        },
        arms: arms.map((arm) => ({
          arm: arm.arm,
          metrics: arm.metrics,
          records: arm.records,
        })),
        observations: result.observations,
      },
      null,
      2,
    )}\n`,
  );

  if (args.reportPath !== null) {
    deps.mkdir(dirname(args.reportPath), { recursive: true });
    deps.writeFile(args.reportPath, report);
    deps.write(`报告已写入 ${args.reportPath}\n`);
  } else {
    deps.write(`${report}\n`);
  }

  deps.write(
    `原始结果已写入 ${rawPath}；估算总花费 ${(baseline.metrics.estimatedCostUsd + candidate.metrics.estimatedCostUsd).toFixed(4)} USD\n`,
  );
  world.db.close();

  return 0;
}

// 只有 `bun run` 才走这里：子进程跑的用例进不了覆盖统计
// Stryker disable next-line BlockStatement: 命令行入口，单测不覆盖
if (import.meta.main) {
  // Stryker disable next-line MethodExpression: 命令行入口，单测不覆盖
  process.exitCode = await main(process.argv.slice(2));
}
