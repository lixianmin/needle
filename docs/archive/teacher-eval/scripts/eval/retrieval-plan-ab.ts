/**
 * 检索计划对照脚本（spec 12-10T09-45 范围 4）：同一批固定题，分别按 `SAG-1` 与 `shallow-2` 各跑一次
 * 真实问答，输出每题指标与按计划的汇总。
 *
 * 花钱：每题每计划一轮完整问答（含多次模型调用与检索），10 题 × 2 计划 = 20 轮。
 * 所以默认只打印题目与花费提示、不跑；加 `--go` 才真的调模型。
 *
 * 采集层只负责取数与跑流程，算式与表格在 `retrieval-plan-report.ts`（纯函数、有单测）。
 * 作用域固定整本书：题单里的 `bookId` 决定查哪本；索引先 `syncBook` 建好，不拿半成品索引做对照。
 *
 * 用法：`ENV=dev bun scripts/eval/retrieval-plan-ab.ts`（先看题单）
 *       `ENV=dev bun scripts/eval/retrieval-plan-ab.ts --go`（真跑）
 */
import { Database } from "bun:sqlite";

import { type AgentLoopEvent, runAgentLoop } from "../../app/chat/agent-loop.ts";
import { chatJudgeFromViper } from "../../app/chat/judge.ts";
import { openChatSession } from "../../app/chat/tools/pi-session.ts";
import { queryUnits, type UnitRow } from "../../app/dao/unit.ts";
import { openRagStore, syncBook } from "../../app/sag/index.ts";
import { searchForChat } from "../../app/sag/search.ts";
import { viper } from "../../app/viper.ts";
import type { ChatScope } from "../../core/chat/scope.ts";
import type { SagSearch } from "../../core/ai/tools/sag.ts";
import {
  type EvalPlan,
  type EvalQuestion,
  metricsOf,
  parseQuestions,
  summarizeOf,
  summaryTableOf,
  tableOf,
  type TurnMetrics,
} from "./retrieval-plan-report.ts";

/** 题单路径：与脚本同目录，相对仓库根写死（用法里就是从根跑的）。 */
export const QUESTIONS_PATH = "scripts/eval/retrieval-questions.json";

/** 对照的两个计划。 */
const PLANS: readonly EvalPlan[] = ["SAG-1", "shallow-2"];

/** 默认库路径：与 `judge-ab.ts` 同口径（生产键是 `db.path`）。 */
const DEFAULT_DB_PATH = "data/teacher.db";

export interface RunDeps {
  readonly db: Database;
  readonly store: ReturnType<typeof openRagStore>;
  readonly judge: NonNullable<ReturnType<typeof chatJudgeFromViper>>;
  readonly openSession: typeof openChatSession;
}

/** 一本书的全部单元：整书作用域过滤与页码都从这里取（同一次运行内复用）。 */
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

/** 一题 × 一个计划：真跑一轮问答，事件流直接折成指标。 */
async function runOne(
  deps: RunDeps,
  question: EvalQuestion,
  plan: EvalPlan,
  unitsCache: Map<string, readonly UnitRow[]>,
): Promise<TurnMetrics> {
  const scope: ChatScope = { kind: "book" };
  const search: SagSearch = async (queries, rounds, deadlineAt) =>
    searchForChat({
      store: deps.store,
      judge: deps.judge.judge,
      candidateK: deps.judge.candidateK,
      scorer: deps.judge.kind,
      queries,
      rounds,
      scope,
      subtree: new Set<string>(),
      units: unitsOf(deps.db, unitsCache, question.bookId),
      ...(deadlineAt === undefined ? {} : { deadlineAt }),
    });

  const events: AgentLoopEvent[] = [];
  const startedAt = performance.now();
  for await (const event of runAgentLoop({
    question: question.text,
    requestId: `eval-${question.id}-${plan}`,
    history: [],
    plan,
    search,
    openSession: deps.openSession,
  })) {
    events.push(event);
  }

  return metricsOf(plan, question, events, Math.round(performance.now() - startedAt));
}

/** 跑完整对照：按计划顺序逐题跑（同一题的两次相邻，机器负载差异小一些）。 */
export async function runAll(
  deps: RunDeps,
  questions: readonly EvalQuestion[],
): Promise<TurnMetrics[]> {
  const unitsCache = new Map<string, readonly UnitRow[]>();
  // 索引先建好：拿半成品索引跑出来的两组数值没法比
  for (const bookId of new Set(questions.map((question) => question.bookId))) {
    await syncBook(deps.store, deps.db, bookId);
  }

  const rows: TurnMetrics[] = [];
  for (const question of questions) {
    for (const plan of PLANS) {
      rows.push(await runOne(deps, question, plan, unitsCache));
    }
  }

  return rows;
}

async function main(argv: readonly string[]): Promise<number> {
  const questions = parseQuestions(await Bun.file(QUESTIONS_PATH).text());
  const rounds = questions.length * PLANS.length;
  process.stdout.write(
    `题单 ${QUESTIONS_PATH}：${String(questions.length)} 题 × ${String(PLANS.length)} 计划 = ${String(rounds)} 轮真实问答（花真钱）\n`,
  );

  if (!argv.includes("--go")) {
    for (const question of questions) {
      process.stdout.write(`  ${question.id} [${question.kind}] ${question.text}\n`);
    }

    process.stdout.write("只打印题单，没有跑。确认花费后加 --go 再执行。\n");

    return 0;
  }

  const judge = chatJudgeFromViper();
  if (judge === null) {
    process.stderr.write("缺证据评判器的 key（retrieval.systemone 那一段的 api_key）：无法检索\n");

    return 1;
  }

  const dbPath = viper.getString("db.path", DEFAULT_DB_PATH);
  const db = new Database(dbPath, { create: false });
  const store = openRagStore();
  try {
    const rows = await runAll({ db, store, judge, openSession: openChatSession }, questions);
    process.stdout.write(`\n${tableOf(rows)}\n\n`);
    process.stdout.write(`${summaryTableOf(summarizeOf(rows))}\n`);
  } finally {
    store.close();
    db.close();
  }

  return 0;
}

// 只有 `bun run` 才走这里：被单测 import 时不跑网络、不读库
if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
