/**
 * 盲评质量对照（spec 12-10T17-13）：同一批固定题分别按 `SAG-1` / `shallow-2` 各跑 `--repeat` 轮问答，
 * 再让评委在看不到计划名的情况下比较两份答案。
 *
 * `--modes` 换一条轴（spec 12-12T03-27）：题目与计划（`SAG-1`）不变，两侧只差 `codemode.mode`
 * （`on` / `only`）；产出两份 `runs-<模式>.json` + `report.md` 到 `reports/codemode-mode/`。
 *
 * `--thinking off,low`（spec 12-13T18-18）再换一条轴：题目与计划（`SAG-1`）不变，两臂只差
 * `thinkingLevel`；产出两份 `runs-<档位>.json` + `report.md` 到 `reports/thinking-levels/`。
 *
 * `--forced-search` 再换一条轴（spec 12-13T18-18）：计划固定 `SAG-1`、联网两臂都开着，只差首轮提示词
 * 末尾是否追加强制并行指令（`forced-search.ts` 的 `FORCED_SEARCH_TEXT`）；产出
 * `runs-baseline.json` / `runs-forced.json` + `report.md` 到 `reports/forced-search/`。
 *
 * 花钱：每题 × 2 计划 × R 轮真实问答 + 每题 × R 次盲评。所以默认只打印花费提示、不跑；
 * 加 `--go` 才真的调模型。轮次缺省 3（`--repeat 5` 可改），种子可 `--seed 123` 固定。
 *
 * 复用 `retrieval-plan-ab.ts` 的跑法：`runAgentLoop` + `searchForChat` + 证据评判器；
 * 盲评与统计的纯逻辑在 `quality-blind.ts`（有单测）。
 *
 * 落盘目录 `reports/plan-ab-blind/<东八区时刻>/`：`runs.json` 记全部轮次与随机种子，
 * `bundle-<题>-<轮>.json` 是那一轮的盲评材料（不含计划名）。
 *
 * 用法：`ENV=dev bun scripts/eval/quality-ab.ts`（只看花费）
 *       `ENV=dev bun scripts/eval/quality-ab.ts --go`（真跑）
 *       `ENV=dev bun scripts/eval/quality-ab.ts --go --seed 123`（复现同一套甲乙顺序）
 *       `ENV=dev bun scripts/eval/quality-ab.ts --thinking off,low --repeat 1 --go`（思考档位对照）
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { Database } from "bun:sqlite";

import { type AgentLoopEvent, runAgentLoop } from "../../app/chat/agent-loop.ts";
import { type ChatJudge, chatJudgeFromViper } from "../../app/chat/judge.ts";
import type {
  LoopSession,
  OpenLoopSession,
  OpenSessionRequest,
} from "../../app/chat/loop-session.ts";
import { openChatSession, type OpenChatSessionOptions } from "../../app/chat/tools/pi-session.ts";
import { getUnit, queryUnits, type UnitRow } from "../../app/dao/unit.ts";
import {
  currentLlmSettings,
  llmClientOf,
  type LlmSettings,
  type LlmTuning,
  missingLlmApiKeyMessage,
  tuningFromViper,
} from "../../app/llm/settings.ts";
import { openRagStore, syncBook } from "../../app/sag/index.ts";
import { searchForChat } from "../../app/sag/search.ts";
import { viper } from "../../app/viper.ts";
import type { FtsStore } from "@needle/ai/node";
import { WEB_FETCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME } from "../../core/ai/tools/names.ts";
import type { ChatThinking } from "../../core/chat/types.ts";
import type { LlmClient } from "../../core/llm/client.ts";
import {
  CODEMODE_MODES,
  collectModesOf,
  MODE_PLAN,
  type ModeRuns,
  modeSystemPromptOf,
  type ModeTurnSample,
  reportOfModes,
  scriptUsageOf,
} from "./codemode-mode.ts";
import { annotateOf } from "./external-annotation.ts";
import {
  collectSearchOf,
  forcedSearchPromptOf,
  reportOfSearch,
  SEARCH_ARMS,
  SEARCH_PLAN,
  SEARCH_REPORTS_ROOT,
  type SearchRuns,
  type SearchTurnSample,
} from "./forced-search.ts";
import {
  collectFormatsOf,
  FORMAT_PLAN,
  type FormatCollectDeps,
  type FormatRuns,
  formatSystemPromptOf,
  type FormatTurnSample,
  parseFormatArms,
  reportOfFormatAb,
} from "./format-ab.ts";
import { judgeFormatPairOf, probeVisionSupportOf, verifyClaimsOf } from "./format-blind.ts";
import type { EvalFormat } from "./format-metrics.ts";
import {
  type AnswerRenderer,
  createBrowserRenderer,
  type RenderArtifact,
} from "./format-render.ts";
import { immediateRecallOf } from "./format-retention.ts";
import { viewerHtmlOf } from "./format-viewer.ts";
import {
  type BlindBundle,
  blindOrderOf,
  bundleOf,
  type BundleSide,
  type CitationExcerpt,
  citationExcerptsOf,
  hardCheckOf,
  type HopSummary,
  judgePairOf,
  type PairJudgement,
  type PairRun,
  PLANS,
  reportOf,
  type RunsFile,
  type TurnRun,
} from "./quality-blind.ts";
import { type EvalPlan, type EvalQuestion, parseQuestions } from "./retrieval-plan-report.ts";
import {
  collectThinkingsOf,
  type EvalThinking,
  parseThinkingLevels,
  reportOfThinkings,
  THINKING_PLAN,
  type ThinkingRuns,
  type ThinkingTurnSample,
} from "./thinking-levels.ts";

/** 题单路径：与脚本同目录，相对仓库根写死（用法里就是从根跑的）。 */
export const QUESTIONS_PATH = "scripts/eval/retrieval-questions.json";

/** 缺省轮数：3 轮够看出方差，又不把 10 题的问答成本抬到 90 轮。 */
export const DEFAULT_REPEATS = 3;

/** 落盘根目录：相对仓库根，已被 `.gitignore` 忽略。 */
export const REPORTS_ROOT = "reports/plan-ab-blind";

/** 模式对照的落盘根目录（spec 12-12T03-27）。 */
export const MODE_REPORTS_ROOT = "reports/codemode-mode";

/** 思考档位对照的落盘根目录（spec 12-13T18-18）。 */
export const THINKING_REPORTS_ROOT = "reports/thinking-levels";

/** 排版约定对照的落盘根目录（spec 12-16T11-45）。 */
export const FORMAT_REPORTS_ROOT = "reports/format-ab";

/** 默认库路径：与 `retrieval-plan-ab.ts` 同口径（生产键是 `db.path`）。 */
const DEFAULT_DB_PATH = "data/teacher.db";

/** 一次（题 × 计划 × 轮）的问答产出：答案、证据、hop 摘要、用量与耗时。 */
export interface TurnSample {
  readonly answer: string;
  readonly evidenceUnitIds: readonly string[];
  readonly hops: readonly HopSummary[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** 各次模型调用 `usage.reasoning` 之和：思考档位对照要它。 */
  readonly reasoningTokens: number;
  readonly totalMs: number;
  /** 首包延迟：本轮开始到首个助手 `message_start`；拿不到（会话没起来）就是 null。 */
  readonly firstByteMs: number | null;
  /** 本轮模型发起 `codemode` 的次数：旁听会话消息里的工具调用得到。 */
  readonly codemodeCalls: number;
  /** 脚本里的 `tools.<name>`：每次出现记一条（`scriptUsageOf` 解析）。 */
  readonly scriptToolNames: readonly string[];
  /** 本轮 `web_search` 的调用次数：`tool` 步里数出来的真调用（不是脚本里的出现次数）。 */
  readonly webCalls: number;
  /** 本轮联网工具（`web_search` + `web_fetch`）的耗时合计。 */
  readonly webMs: number;
  readonly error?: string;
}

/** 命令行参数：`--go` 才真跑，`--repeat` 缺省 3，`--seed` 不给就随机。 */
export interface Args {
  readonly go: boolean;
  readonly repeat: number;
  readonly seed?: number;
  /** `--modes`：轴从「两个计划」换成「两个 `codemode.mode`」，计划固定为 `SAG-1`。 */
  readonly modes: boolean;
  /** `--thinking`：轴换成「两个思考档位」，计划固定为 `SAG-1`；空数组表示不换这条轴。 */
  readonly thinking: readonly EvalThinking[];
  /** `--forced-search`：轴换成「现状 vs 首轮强制并行联网」，计划固定为 `SAG-1`。 */
  readonly forcedSearch: boolean;
  /** `--format`：轴换成「现状容器版式 vs 白名单 HTML 版式」，计划固定为 `SAG-1`；空数组表示不换。 */
  readonly format: readonly EvalFormat[];
}

/** 读一个整数参数：`--name <n>` / `--name=<n>`；没写回 undefined，写坏就抛。 */
function intArgOf(
  argv: readonly string[],
  name: "--repeat" | "--seed",
  min: number,
): number | undefined {
  const flag = argv.find((arg) => arg === name || arg.startsWith(`${name}=`));
  if (flag === undefined) {
    return undefined;
  }

  const raw = flag === name ? argv[argv.indexOf(flag) + 1] : flag.slice(name.length + 1);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} 要是 ≥${String(min)} 的整数，收到 ${JSON.stringify(raw)}`);
  }

  return value;
}

/**
 * 解参数：`--repeat <n>` / `--seed <n>`（等号写法也认），`repeat` 必须 ≥1、`seed` 必须 ≥0。
 *
 * 认不出就抛：轮次 / 种子写错会让花费与复现一起错，不该静默退回缺省。
 * `--modes` 与 `--thinking` 一次只能来一条：两条轴同时换，报告说不清比的是什么。
 */
export function parseArgs(argv: readonly string[]): Args {
  const repeat = intArgOf(argv, "--repeat", 1) ?? DEFAULT_REPEATS;
  const seed = intArgOf(argv, "--seed", 0);
  const modes = argv.includes("--modes");
  const thinking = parseThinkingLevels(argv);
  const format = parseFormatArms(argv);
  const axes =
    Number(modes) +
    Number(thinking.length > 0) +
    Number(argv.includes("--forced-search")) +
    // Stryker disable next-line ConditionalExpression, EqualityOperator: 该值只在 `format.length > 0` 的守卫内被读；此时 >0 与恒真都贡献 1，等价
    Number(format.length > 0);
  if (modes && thinking.length > 0) {
    throw new Error("--modes 与 --thinking 一次只能换一条轴");
  }

  if (format.length > 0 && axes > 1) {
    throw new Error("--format 与其它换轴开关一次只能来一条");
  }

  return {
    go: argv.includes("--go"),
    repeat,
    modes,
    thinking,
    forcedSearch: argv.includes("--forced-search"),
    format,
    ...(seed === undefined ? {} : { seed }),
  };
}

/** 跑前打印的花费提示：题数 × 计划数 × 轮数，加上评判次数。 */
export function costHintOf(questionCount: number, repeats: number): string {
  const runs = questionCount * PLANS.length * repeats;
  const judgements = questionCount * repeats;

  return `题单 ${QUESTIONS_PATH}：${String(questionCount)} 题 × ${String(PLANS.length)} 计划 × ${String(repeats)} 轮问答 = ${String(runs)} 轮真实问答 + ${String(judgements)} 次盲评（花真钱）`;
}

/** `--modes` 的花费提示：题数 × 2 模式 × 轮数，计划固定 `SAG-1`。 */
export function modeCostHintOf(questionCount: number, repeats: number): string {
  const runs = questionCount * CODEMODE_MODES.length * repeats;

  return `题单 ${QUESTIONS_PATH}：${String(questionCount)} 题 × ${String(CODEMODE_MODES.length)} 模式（${CODEMODE_MODES.join(" / ")}）× ${String(repeats)} 轮问答 = ${String(runs)} 轮真实问答 + ${String(questionCount * repeats)} 次跨模式盲评（计划 ${MODE_PLAN}，花真钱）`;
}

/** `--thinking` 的花费提示：题数 × 2 档 × 轮数，计划固定 `SAG-1`。 */
export function thinkingCostHintOf(
  questionCount: number,
  repeats: number,
  levels: readonly EvalThinking[],
): string {
  const runs = questionCount * levels.length * repeats;

  return `题单 ${QUESTIONS_PATH}：${String(questionCount)} 题 × ${String(levels.length)} 档（${levels.join(" / ")}）× ${String(repeats)} 轮问答 = ${String(runs)} 轮真实问答 + ${String(questionCount * repeats)} 次跨档位盲评（计划 ${THINKING_PLAN}，花真钱）`;
}

/**
 * `--forced-search` 的花费提示：题数 × 2 臂 × 轮数，外加每臂每轮一次溯源标注。
 *
 * 标注单列在提示里：它不是盲评，钱花在哪一清二楚，不然「20 轮问答」看着像只花了 20 次调用。
 */
export function searchCostHintOf(questionCount: number, repeats: number): string {
  const turns = questionCount * SEARCH_ARMS.length * repeats;

  return `题单 ${QUESTIONS_PATH}：${String(questionCount)} 题 × ${String(SEARCH_ARMS.length)} 臂（${SEARCH_ARMS.join(" / ")}）× ${String(repeats)} 轮问答 = ${String(turns)} 轮真实问答 + ${String(questionCount * repeats)} 次跨臂盲评 + ${String(turns)} 次溯源标注（计划 ${SEARCH_PLAN}，花真钱）`;
}

/** `--format` 的花费提示：题数 × 2 臂 × 轮数，外加盲评与逐轮声明核验。 */
export function formatCostHintOf(
  questionCount: number,
  repeats: number,
  formats: readonly EvalFormat[],
): string {
  const turns = questionCount * formats.length * repeats;

  return `题单 ${QUESTIONS_PATH}：${String(questionCount)} 题 × ${String(formats.length)} 臂（${formats.join(" / ")}）× ${String(repeats)} 轮问答 = ${String(turns)} 轮真实问答 + ${String(questionCount * repeats)} 次五轴盲评 + ${String(turns)} 次声明核验 + ${String(turns * 2)} 次即时回忆调用 + 1 次视觉探测（计划 ${FORMAT_PLAN}，花真钱）`;
}

/** 东八区时刻（目录名）：`2026-12-10T17-13-00`，冒号换成短横，方便当路径。 */
export function east8StampOf(date: Date): string {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const iso = shifted.toISOString();

  return `${iso.slice(0, 10)}T${iso.slice(11, 19).replaceAll(":", "-")}`;
}

/** 事件流 → 一轮的产出。`totalMs` 由调用方计时（含会话建立），首包由调用方从会话旁听里取。 */
export function sampleOf(
  events: readonly AgentLoopEvent[],
  totalMs: number,
  firstByteMs: number | null = null,
): TurnSample {
  let answer = "";
  const evidenceUnitIds: string[] = [];
  const hops: HopSummary[] = [];
  let promptTokens = 0;
  let completionTokens = 0;
  let reasoningTokens = 0;
  let error: string | undefined;
  let searches = 0;
  let webCalls = 0;
  let webMs = 0;

  for (const event of events) {
    if (event.type === "error") {
      error = event.message;
      continue;
    }

    if (event.type === "answer") {
      answer = event.text;
      for (const row of event.evidence) {
        if (!evidenceUnitIds.includes(row.unitId)) {
          evidenceUnitIds.push(row.unitId);
        }
      }

      continue;
    }

    // Stryker disable next-line ConditionalExpression: answer / error 已在上面各分支 continue 掉，走到这里的事件恒为 step
    if (event.type !== "step") {
      continue;
    }

    const step = event.step;
    if (step.kind === "llm") {
      promptTokens += step.usage.prompt_tokens;
      completionTokens += step.usage.completion_tokens;
      reasoningTokens += step.usage.reasoning_tokens;
    } else if (step.kind === "retrieval") {
      searches += 1;
      hops.push({
        search: searches,
        rounds: step.trace.rounds.length,
        evidence: new Set(step.trace.rounds.flatMap((round) => round.evidenceUnitIds)).size,
        durationMs: step.trace.durationMs,
        degraded: step.trace.degraded,
        scorer: step.trace.scorer,
      });
    } else if (step.name === WEB_SEARCH_TOOL_NAME || step.name === WEB_FETCH_TOOL_NAME) {
      // 只数联网工具：没跑出 trace 的 `sag_search` 也走 `tool` 步，混进来会把 web 耗时算成检索耗时
      webMs += step.durationMs;
      // Stryker disable next-line ConditionalExpression: 走到这里 name 只是两个联网工具之一，web_search 与 web_fetch 的分流；fetch 不计调用次数
      if (step.name === WEB_SEARCH_TOOL_NAME) {
        webCalls += 1;
      }
    }
  }

  return {
    answer,
    evidenceUnitIds,
    hops,
    promptTokens,
    completionTokens,
    reasoningTokens,
    totalMs,
    firstByteMs,
    // 事件流里没有脚本正文：`runTurnOf` 旁听会话后覆盖 `codemodeCalls` 与 `scriptToolNames`
    codemodeCalls: 0,
    scriptToolNames: [],
    webCalls,
    webMs,
    ...(error === undefined ? {} : { error }),
  };
}

/** 跑一轮问答的入口：生产是 `runAgentLoop`，测试注入假事件流。 */
export type LoopRunner = (
  input: Parameters<typeof runAgentLoop>[0],
) => AsyncIterable<AgentLoopEvent>;

/** 一轮问答的最小依赖：检索与开会话由调用方装配好。 */
export interface TurnDeps {
  readonly question: EvalQuestion;
  readonly plan: EvalPlan;
  readonly round: number;
  /** 思考档位（`--thinking` 轴）：不给就是生产缺省（`off`）。 */
  readonly thinking?: EvalThinking;
  /** 排版对照臂（`--format` 轴）：仅用于 requestId 区分两臂，不给时 requestId 与旧口径逐字相同。 */
  readonly format?: EvalFormat;
  readonly search: Parameters<typeof runAgentLoop>[0]["search"];
  readonly openSession: OpenLoopSession;
  readonly runLoop?: LoopRunner;
}

/**
 * 会话旁听的两个观测点：`codemode` 脚本正文，与首个助手 `message_start` 的时刻。
 *
 * 首包只能用会话事件量：agent-loop 的事件流里没有它（`message_start` 只用来给模型调用计时）。
 */
export interface SessionProbe {
  /** 首个助手 `message_start` 的 `performance.now()`；没等到就是 null。 */
  firstAssistantAt: number | null;
}

/**
 * 旁听会话消息收集 `codemode` 脚本：agent-loop 的事件里只有工具名，没有脚本正文。
 *
 * 每次 `codemode` 调用记一条脚本；取不到 `code` 时记空串，仍算一次调用。给了 `probe` 时
 * 顺带记住首个助手消息开始的时刻（首包延迟）。
 */
export function withCodemodeCodes(
  open: OpenLoopSession,
  codes: string[],
  probe?: SessionProbe,
): OpenLoopSession {
  return async (request) => {
    const session = await open(request);
    session.subscribe((event) => {
      if (event.type === "message_start" && event.message?.role === "assistant") {
        // pi 在响应流 start（响应头到达、首个增量之前）发它：首包的上界，不是首个正文 token
        if (probe !== undefined && probe.firstAssistantAt === null) {
          probe.firstAssistantAt = performance.now();
        }

        return;
      }

      if (event.type !== "message_end" || event.message?.role !== "assistant") {
        return;
      }

      for (const block of event.message.content ?? []) {
        if (block.type !== "toolCall" || block.name !== "codemode") {
          continue;
        }

        const args = (block as { readonly arguments?: { readonly code?: unknown } }).arguments;
        codes.push(typeof args?.code === "string" ? args.code : "");
      }
    });

    return session;
  };
}

/** 跑一轮问答：把事件流折成 {@link TurnSample}。 */
export async function runTurnOf(deps: TurnDeps): Promise<TurnSample> {
  const runLoop = deps.runLoop ?? runAgentLoop;
  // Stryker disable next-line ArrayDeclaration: 多塞一个非事件元素会被 sampleOf 跳过，等价（所有真事件都是 push 进来的）
  const events: AgentLoopEvent[] = [];
  const codes: string[] = [];
  const probe: SessionProbe = { firstAssistantAt: null };
  const startedAt = performance.now();
  for await (const event of runLoop({
    question: deps.question.text,
    requestId: `quality-${deps.question.id}-${deps.plan}-${String(deps.round)}${deps.format === undefined ? "" : `-${deps.format}`}`,
    history: [],
    plan: deps.plan,
    ...(deps.thinking === undefined ? {} : { thinking: deps.thinking as ChatThinking }),
    search: deps.search,
    openSession: withCodemodeCodes(deps.openSession, codes, probe),
  })) {
    events.push(event);
  }

  return {
    ...sampleOf(
      events,
      Math.round(performance.now() - startedAt),
      probe.firstAssistantAt === null ? null : Math.round(probe.firstAssistantAt - startedAt),
    ),
    ...scriptUsageOf(codes),
  };
}

/** 跑整轮对照所需的全部口子：测试整盒替掉，不碰库、不联网。 */
export interface CollectDeps {
  readonly questions: readonly EvalQuestion[];
  readonly repeats: number;
  readonly seed: number;
  readonly createdAt: string;
  readonly runTurn: (input: {
    readonly question: EvalQuestion;
    readonly plan: EvalPlan;
    readonly round: number;
  }) => Promise<TurnSample>;
  readonly judge: (bundle: BlindBundle) => Promise<PairJudgement>;
  readonly excerptsOf: (citedIds: readonly string[]) => readonly CitationExcerpt[];
  readonly writeBundle: (name: string, text: string) => Promise<void>;
}

/** 一轮问答 → `runs` 里的一条 + 盲评材料的一侧。 */
async function recordTurn(
  deps: CollectDeps,
  runs: TurnRun[],
  question: EvalQuestion,
  plan: EvalPlan,
  round: number,
): Promise<BundleSide> {
  const sample = await deps.runTurn({ question, plan, round });
  const check = hardCheckOf(sample.answer, sample.evidenceUnitIds);
  runs.push({
    questionId: question.id,
    plan,
    round,
    answer: sample.answer,
    citedUnitIds: check.citedUnitIds,
    evidenceUnitIds: sample.evidenceUnitIds,
    sentences: check.sentences,
    uncitedSentences: check.uncitedSentences,
    hallucinated: check.hallucinated,
    hardCheckFailed: !check.ok,
    promptTokens: sample.promptTokens,
    completionTokens: sample.completionTokens,
    totalMs: sample.totalMs,
    hops: sample.hops,
    ...(sample.error === undefined ? {} : { error: sample.error }),
  });

  return { answer: sample.answer, citations: deps.excerptsOf(check.citedUnitIds) };
}

/**
 * 逐题逐轮跑完两个计划：每题每轮相邻跑（机器负载差异小一些），然后立刻盲评并写材料。
 *
 * 评判失败不中断：`judge` 回 `verdict: null` 就照常进入下一轮，失败数留给汇总。
 */
export async function collectOf(deps: CollectDeps): Promise<RunsFile> {
  const runs: TurnRun[] = [];
  const pairs: PairRun[] = [];
  for (const question of deps.questions) {
    for (let round = 1; round <= deps.repeats; round += 1) {
      const order = blindOrderOf(deps.seed, question.id, round);
      // 先跑的那一侧也按解盲顺序掷：不然后跑的恒吃热缓存，`totalMs` 不可横向比
      const first = await recordTurn(deps, runs, question, order.jia, round);
      const second = await recordTurn(deps, runs, question, order.yi, round);
      const sides: Readonly<Record<EvalPlan, BundleSide>> =
        order.jia === "SAG-1"
          ? { "SAG-1": first, "shallow-2": second }
          : { "SAG-1": second, "shallow-2": first };
      const bundle = bundleOf({
        questionId: question.id,
        round,
        question: question.text,
        order,
        sides,
      });
      await deps.writeBundle(
        `bundle-${question.id}-${String(round)}.json`,
        `${JSON.stringify(bundle, null, 2)}\n`,
      );
      const judged = await deps.judge(bundle);
      pairs.push({
        questionId: question.id,
        round,
        jiaPlan: order.jia,
        yiPlan: order.yi,
        judgeFailed: judged.verdict === null,
        verdict: judged.verdict,
        ...(judged.error === undefined ? {} : { judgeError: judged.error }),
        promptTokens: judged.promptTokens,
        completionTokens: judged.completionTokens,
      });
    }
  }

  return {
    createdAt: deps.createdAt,
    seed: deps.seed,
    repeats: deps.repeats,
    runs,
    pairs,
  };
}

/** 一次真跑要用的外部依赖：测试传假实现，生产走 {@link realDeps}。 */
export interface RealDeps {
  readonly searchJudge: () => ChatJudge | null;
  readonly llm: () => LlmClient;
  readonly openDb: () => Database;
  readonly openStore: () => FtsStore;
  /** 第二个参数给模式：`--modes` 用它把同一条会话装配换成 `on` / `only`。 */
  readonly openSession: (
    request: OpenSessionRequest,
    options?: OpenChatSessionOptions,
  ) => Promise<LoopSession>;
  readonly sync: typeof syncBook;
  /** `--format` 轴用的浏览器渲染器（真跑起 headless Chrome，单测注入假实现）。 */
  readonly openRenderer: () => Promise<AnswerRenderer>;
}

/** 真跑的参数：题单、轮数、种子、落盘目录。 */
export interface CollectRequest {
  readonly questions: readonly EvalQuestion[];
  readonly repeats: number;
  readonly seed: number;
  readonly dir: string;
  readonly createdAt: string;
}

/** 思考档位对照的请求：`levels` 是 `--thinking` 给的两臂，顺序即表格与文件名顺序。 */
export interface ThinkingRequest extends CollectRequest {
  readonly levels: readonly EvalThinking[];
}

/** 排版对照的请求：`formats` 是 `--format` 给的两臂。 */
export interface FormatRequest extends CollectRequest {
  readonly formats: readonly EvalFormat[];
}

/** 生产装配：证据评判器、盲评模型、主库与索引库、真 pi 会话。 */
export function realDeps(): RealDeps {
  return {
    searchJudge: () => chatJudgeFromViper(),
    llm: () => judgeClientOf(),
    openDb: () => new Database(viper.getString("db.path", DEFAULT_DB_PATH), { create: false }),
    openStore: () => openRagStore(),
    openSession: openChatSession,
    sync: syncBook,
    openRenderer: () => {
      const chromePath = viper.getString("server.chrome_path", "");

      return createBrowserRenderer(chromePath === "" ? {} : { chromePath });
    },
  };
}

/**
 * 盲评用的模型：与生成流程同一份装配（`llm.provider` 指到的那一家、占位 key 判没配、
 * 带 `llm.session_header`），JSON 模式由 `judgePairOf` 的请求参数决定。
 *
 * 参数是注入点：生产读 `currentLlmSettings()` / `tuningFromViper()`，单测喂固定值。
 */
export function judgeClientOf(
  settings: LlmSettings = currentLlmSettings(),
  tuning: LlmTuning = tuningFromViper(),
): LlmClient {
  const client = llmClientOf(settings, tuning);
  if (client === null) {
    throw new Error(missingLlmApiKeyMessage());
  }

  return client;
}

/** 真跑共用的世界：库、索引库、盲评模型、按书取检索入口与引用正文。 */
interface RealWorld {
  readonly llm: LlmClient;
  readonly searchOf: (bookId: string) => Parameters<typeof runAgentLoop>[0]["search"];
  readonly excerptsOf: (citedIds: readonly string[]) => readonly CitationExcerpt[];
}

/**
 * 开库 → 建索引 → 跑体 → 无论成败关库与索引库。
 *
 * 计划对照与模式对照共用这一段；差别只在跑体里怎么组合 `collectOf` / `collectModesOf`。
 */
async function withRealWorld<T>(
  request: CollectRequest,
  deps: RealDeps,
  body: (world: RealWorld) => Promise<T>,
): Promise<T> {
  const chatJudge = deps.searchJudge();
  if (chatJudge === null) {
    throw new Error("缺证据评判器的 key（retrieval.systemone 那一段的 api_key）：无法检索");
  }

  const db = deps.openDb();
  const store = deps.openStore();
  try {
    // 索引先建好：拿半成品索引跑出来的两组数值没法比
    for (const bookId of new Set(request.questions.map((question) => question.bookId))) {
      await deps.sync(store, db, bookId);
    }

    const cache = new Map<string, readonly UnitRow[]>();

    return await body({
      llm: deps.llm(),
      // Stryker disable next-line ArrowFunction: 真跑检索接线：searchForChat 依赖 viper 配置与真 FTS 索引，单测无法注入，由 e2e 手工验证
      searchOf: (bookId) => (queries, rounds, deadlineAt) =>
        searchForChat({
          store,
          judge: chatJudge.judge,
          candidateK: chatJudge.candidateK,
          scorer: chatJudge.kind,
          queries,
          rounds,
          scope: { kind: "book" },
          subtree: new Set<string>(),
          units: unitsOf(db, cache, bookId),
          ...(deadlineAt === undefined ? {} : { deadlineAt }),
        }),
      excerptsOf: (citedIds) =>
        // Stryker disable next-line ArrowFunction: 非空 unit 正文要真库与真检索；单测里 citedIds 恒空
        citationExcerptsOf(citedIds, (unitId) => getUnit(db, unitId)?.text ?? null),
    });
  } finally {
    store.close();
    db.close();
  }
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

/** 真跑：开库 → 建索引 → 逐题逐轮问答 → 盲评 → 写材料。 */
export async function collectReal(
  request: CollectRequest,
  deps: RealDeps = realDeps(),
): Promise<RunsFile> {
  return await withRealWorld(request, deps, (world) =>
    collectOf({
      questions: request.questions,
      repeats: request.repeats,
      seed: request.seed,
      createdAt: request.createdAt,
      runTurn: ({ question, plan, round }) =>
        runTurnOf({
          question,
          plan,
          round,
          openSession: (sessionRequest) => deps.openSession(sessionRequest),
          search: world.searchOf(question.bookId),
        }),
      judge: (bundle) => judgePairOf(world.llm, bundle),
      excerptsOf: world.excerptsOf,
      writeBundle: (name, text) => writeArtifact(join(request.dir, name), text),
    }),
  );
}

/** 一轮问答 → 模式对照要的样本：去掉与计划相关的字段，补上脚本调用形态。 */
function modeSampleOf(sample: TurnSample): ModeTurnSample {
  return {
    answer: sample.answer,
    evidenceUnitIds: sample.evidenceUnitIds,
    promptTokens: sample.promptTokens,
    completionTokens: sample.completionTokens,
    totalMs: sample.totalMs,
    codemodeCalls: sample.codemodeCalls,
    scriptToolNames: sample.scriptToolNames,
    // Stryker disable next-line ConditionalExpression: 这一路只接 runTurnOf 的产出，成功轮要真检索；单测无从造出不带 error 的样本
    ...(sample.error === undefined ? {} : { error: sample.error }),
  };
}

/** 模式对照的真跑：同一批题、同一计划 `SAG-1`，两侧只差 `codemode.mode`。 */
export async function collectModesReal(
  request: CollectRequest,
  deps: RealDeps = realDeps(),
): Promise<ModeRuns> {
  return await withRealWorld(request, deps, (world) =>
    collectModesOf({
      questions: request.questions,
      repeats: request.repeats,
      seed: request.seed,
      createdAt: request.createdAt,
      runTurn: async ({ question, mode, round }) =>
        modeSampleOf(
          await runTurnOf({
            question,
            plan: MODE_PLAN,
            round,
            // 系统提示按模式换（spec 12-13T07-35）：agent-loop 只给计划那一份，这里按模式覆写；
            // `only` 侧覆写的就是生产文案本身（`modeSystemPromptOf("only")` 逐字相等）
            openSession: (sessionRequest) =>
              deps.openSession(
                { ...sessionRequest, systemPrompt: modeSystemPromptOf(mode) },
                { mode },
              ),
            search: world.searchOf(question.bookId),
          }),
        ),
      judge: (bundle) => judgePairOf(world.llm, bundle),
      excerptsOf: world.excerptsOf,
      writeBundle: (name, text) => writeArtifact(join(request.dir, name), text),
    }),
  );
}

/** 一轮问答 → 思考档位对照要的样本：去掉计划相关字段，补上 `reasoningTokens` 与首包。 */
function thinkingSampleOf(sample: TurnSample): ThinkingTurnSample {
  return {
    answer: sample.answer,
    evidenceUnitIds: sample.evidenceUnitIds,
    promptTokens: sample.promptTokens,
    completionTokens: sample.completionTokens,
    reasoningTokens: sample.reasoningTokens,
    totalMs: sample.totalMs,
    firstByteMs: sample.firstByteMs,
    // Stryker disable next-line ConditionalExpression: 这一路只接 runTurnOf 的产出，成功轮要真检索；单测无从造出不带 error 的样本
    ...(sample.error === undefined ? {} : { error: sample.error }),
  };
}

/** 一轮问答 → 强制并行对照要的样本：去掉 hop 摘要，补上联网调用与脚本形态。 */
function searchSampleOf(sample: TurnSample): SearchTurnSample {
  return {
    answer: sample.answer,
    evidenceUnitIds: sample.evidenceUnitIds,
    promptTokens: sample.promptTokens,
    completionTokens: sample.completionTokens,
    totalMs: sample.totalMs,
    webCalls: sample.webCalls,
    webMs: sample.webMs,
    codemodeCalls: sample.codemodeCalls,
    scriptToolNames: sample.scriptToolNames,
    // Stryker disable next-line ConditionalExpression: 这一路只接 runTurnOf 的产出，成功轮要真检索；单测无从造出不带 error 的样本
    ...(sample.error === undefined ? {} : { error: sample.error }),
  };
}

/** 一轮问答 → 排版对照要的样本：把 `TurnSample` 补上浏览器渲染产物。 */
function formatSampleOf(sample: TurnSample, rendered: RenderArtifact): FormatTurnSample {
  return {
    answer: sample.answer,
    evidenceUnitIds: sample.evidenceUnitIds,
    promptTokens: sample.promptTokens,
    completionTokens: sample.completionTokens,
    reasoningTokens: sample.reasoningTokens,
    totalMs: sample.totalMs,
    firstByteMs: sample.firstByteMs,
    rendered,
    // Stryker disable next-line ConditionalExpression: 这一路只接 runTurnOf 的产出，单测无从造出不带 error 的样本
    ...(sample.error === undefined ? {} : { error: sample.error }),
  };
}

/** 排版对照的真跑：同一批题、同一计划 `SAG-1`，两臂只差系统提示里的排版约定段。 */
export async function collectFormatsReal(
  request: FormatRequest,
  deps: RealDeps = realDeps(),
): Promise<FormatRuns> {
  return await withRealWorld(request, deps, async (world) => {
    const renderer = await deps.openRenderer();
    try {
      const vision = await probeVisionSupportOf(world.llm);
      const collectDeps: FormatCollectDeps = {
        questions: request.questions,
        arms: request.formats,
        repeats: request.repeats,
        seed: request.seed,
        createdAt: request.createdAt,
        blindInput: vision ? "vision" : "visible-text",
        runTurn: async ({ question, format, round }) => {
          const sample = await runTurnOf({
            question,
            plan: FORMAT_PLAN,
            round,
            format,
            openSession: (sessionRequest) =>
              deps.openSession({
                ...sessionRequest,
                systemPrompt: formatSystemPromptOf(format),
              }),
            search: world.searchOf(question.bookId),
          });

          // 渲染失败直接抛错终止整轮，不静默回退成不含结构信息的文本
          return formatSampleOf(sample, await renderer.render({ answer: sample.answer, format }));
        },
        judge: (bundle) => judgeFormatPairOf(world.llm, bundle, { includeImages: vision }),
        verifyClaims: ({ questionId, format, round, answer, citations }) =>
          verifyClaimsOf(world.llm, {
            answer,
            citations,
            requestId: `format-claim-${questionId}-${format}-${String(round)}`,
          }),
        immediateRecall: (input) =>
          immediateRecallOf(world.llm, {
            questionId: input.questionId,
            format: input.format,
            round: input.round,
            question: input.question,
            visibleText: input.visibleText,
            structureSummary: input.structureSummary,
            expects: input.expects,
          }),
        excerptsOf: world.excerptsOf,
        writeBundle: (name, text) => writeArtifact(join(request.dir, name), text),
        writeRender: (name, data) => writeArtifact(join(request.dir, name), data),
      };

      return await collectFormatsOf(collectDeps);
    } finally {
      renderer.close();
    }
  });
}

/** 思考档位对照的真跑：同一批题、同一计划 `SAG-1`，两臂只差 `thinkingLevel`。 */
export async function collectThinkingsReal(
  request: ThinkingRequest,
  deps: RealDeps = realDeps(),
): Promise<ThinkingRuns> {
  return await withRealWorld(request, deps, (world) =>
    collectThinkingsOf({
      questions: request.questions,
      levels: request.levels,
      repeats: request.repeats,
      seed: request.seed,
      createdAt: request.createdAt,
      runTurn: async ({ question, thinking, round }) =>
        thinkingSampleOf(
          await runTurnOf({
            question,
            plan: THINKING_PLAN,
            round,
            thinking,
            openSession: (sessionRequest) => deps.openSession(sessionRequest),
            search: world.searchOf(question.bookId),
          }),
        ),
      judge: (bundle) => judgePairOf(world.llm, bundle),
      excerptsOf: world.excerptsOf,
      writeBundle: (name, text) => writeArtifact(join(request.dir, name), text),
    }),
  );
}

/**
 * 强制并行对照的真跑：同一批题、同一计划 `SAG-1`、联网恒开，只差首轮提示词末尾那一句。
 *
 * 那一句拼在问题串末尾（评测里 `history` 恒空，`promptTextOf` 逐字返回问题），生产 `agent-loop` 不动。
 */
export async function collectSearchReal(
  request: CollectRequest,
  deps: RealDeps = realDeps(),
): Promise<SearchRuns> {
  return await withRealWorld(request, deps, (world) =>
    collectSearchOf({
      questions: request.questions,
      repeats: request.repeats,
      seed: request.seed,
      createdAt: request.createdAt,
      runTurn: async ({ question, arm, round }) =>
        searchSampleOf(
          await runTurnOf({
            question: {
              ...question,
              text: forcedSearchPromptOf(question.text, arm === "forced"),
            },
            plan: SEARCH_PLAN,
            round,
            openSession: (sessionRequest) => deps.openSession(sessionRequest),
            search: world.searchOf(question.bookId),
          }),
        ),
      judge: (bundle) => judgePairOf(world.llm, bundle),
      annotate: (input, requestId) => annotateOf(world.llm, input, requestId),
      excerptsOf: world.excerptsOf,
      writeBundle: (name, text) => writeArtifact(join(request.dir, name), text),
    }),
  );
}

/** 写文件：父目录不存在就建（`reports/` 不在仓库里）；文本与截图字节都走这里。 */
async function writeArtifact(path: string, text: string | Uint8Array): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  await Bun.write(path, text);
}

/** 入口的依赖盒：生产用 {@link defaultMainDeps}，测试整盒替掉。 */
export interface MainDeps {
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
  readonly loadQuestions: () => Promise<readonly EvalQuestion[]>;
  readonly collect: (request: CollectRequest) => Promise<RunsFile>;
  readonly collectModes: (request: CollectRequest) => Promise<ModeRuns>;
  readonly collectThinkings: (request: ThinkingRequest) => Promise<ThinkingRuns>;
  readonly collectSearch: (request: CollectRequest) => Promise<SearchRuns>;
  readonly collectFormats: (request: FormatRequest) => Promise<FormatRuns>;
  readonly writeFile: (path: string, text: string) => Promise<void>;
  readonly now: () => Date;
}

export function defaultMainDeps(): MainDeps {
  return {
    write: (text) => {
      process.stdout.write(text);
    },
    writeError: (text) => {
      process.stderr.write(text);
    },
    loadQuestions: async () => parseQuestions(await Bun.file(QUESTIONS_PATH).text()),
    // Stryker disable next-line ArrowFunction: 入口默认装配指向真实现（开库 / 联网），单测只走 main 的 overrides 注入面
    collect: (request) => collectReal(request),
    // Stryker disable next-line ArrowFunction: 同上
    collectModes: (request) => collectModesReal(request),
    // Stryker disable next-line ArrowFunction: 同上
    collectThinkings: (request) => collectThinkingsReal(request),
    // Stryker disable next-line ArrowFunction: 同上
    collectSearch: (request) => collectSearchReal(request),
    // Stryker disable next-line ArrowFunction: 同上
    collectFormats: (request) => collectFormatsReal(request),
    writeFile: writeArtifact,
    now: () => new Date(),
  };
}

/** 入口：解参数 → 花费提示 →（带 `--go`）跑完整对照 → 写 `runs.json` 并打印结论。 */
export async function main(
  argv: readonly string[],
  overrides: Partial<MainDeps> = {},
): Promise<number> {
  const deps = { ...defaultMainDeps(), ...overrides };
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (cause) {
    deps.writeError(`${cause instanceof Error ? cause.message : String(cause)}\n`);

    return 2;
  }

  const questions = await deps.loadQuestions();
  const hint =
    args.format.length > 0
      ? formatCostHintOf(questions.length, args.repeat, args.format)
      : args.thinking.length > 0
        ? thinkingCostHintOf(questions.length, args.repeat, args.thinking)
        : args.modes
          ? modeCostHintOf(questions.length, args.repeat)
          : args.forcedSearch
            ? searchCostHintOf(questions.length, args.repeat)
            : costHintOf(questions.length, args.repeat);
  deps.write(`${hint}\n`);
  if (!args.go) {
    for (const question of questions) {
      deps.write(`  ${question.id} [${question.kind}] ${question.text}\n`);
    }

    deps.write("只打印题单与花费，没有跑。确认后加 --go 再执行。\n");

    return 0;
  }

  const now = deps.now();
  // 种子只用于甲乙顺序与先跑哪一侧；`--seed` 固定它就能复现，不给则随机并落盘
  const seed = args.seed ?? Math.floor(Math.random() * 2_147_483_647);
  if (args.format.length > 0) {
    return await runFormats(deps, questions, {
      formats: args.format,
      repeats: args.repeat,
      seed,
      dir: `${FORMAT_REPORTS_ROOT}/${east8StampOf(now)}`,
      createdAt: now.toISOString(),
    });
  }

  if (args.thinking.length > 0) {
    return await runThinkings(deps, questions, {
      levels: args.thinking,
      repeats: args.repeat,
      seed,
      dir: `${THINKING_REPORTS_ROOT}/${east8StampOf(now)}`,
      createdAt: now.toISOString(),
    });
  }

  if (args.modes) {
    return await runModes(deps, questions, {
      repeats: args.repeat,
      seed,
      dir: `${MODE_REPORTS_ROOT}/${east8StampOf(now)}`,
      createdAt: now.toISOString(),
    });
  }

  if (args.forcedSearch) {
    return await runForcedSearch(deps, questions, {
      repeats: args.repeat,
      seed,
      dir: `${SEARCH_REPORTS_ROOT}/${east8StampOf(now)}`,
      createdAt: now.toISOString(),
    });
  }

  const dir = `${REPORTS_ROOT}/${east8StampOf(now)}`;
  let file: RunsFile;
  try {
    file = await deps.collect({
      questions,
      repeats: args.repeat,
      seed,
      dir,
      createdAt: now.toISOString(),
    });
  } catch (cause) {
    deps.writeError(`${cause instanceof Error ? cause.message : String(cause)}\n`);

    return 1;
  }

  const runsPath = join(dir, "runs.json");
  await deps.writeFile(runsPath, `${JSON.stringify(file, null, 2)}\n`);
  deps.write(`\n${reportOf(file)}\n`);
  deps.write(`落盘：${runsPath}（盲评材料 bundle-<题>-<轮>.json 同目录）\n`);
  deps.write(`随机种子：${String(file.seed)}\n`);

  return 0;
}

/** `--format current,html` 的分支：跑两份 runs-<臂>.json + report.md + viewer.html。 */
async function runFormats(
  deps: MainDeps,
  questions: readonly EvalQuestion[],
  request: Omit<FormatRequest, "questions">,
): Promise<number> {
  let runs: FormatRuns;
  try {
    runs = await deps.collectFormats({ ...request, questions });
  } catch (cause) {
    deps.writeError(`${cause instanceof Error ? cause.message : String(cause)}\n`);

    return 1;
  }

  const write = async (name: string, text: string): Promise<void> => {
    await deps.writeFile(join(request.dir, name), text);
  };

  const report = reportOfFormatAb(runs);

  await write("runs-current.json", `${JSON.stringify(runs.current, null, 2)}\n`);
  await write("runs-html.json", `${JSON.stringify(runs.html, null, 2)}\n`);
  await write("report.md", `${report}\n`);
  await write("viewer.html", viewerHtmlOf(runs));
  deps.write(`\n${report}\n`);
  deps.write(
    `落盘：${request.dir}/runs-current.json / runs-html.json / report.md / viewer.html（盲评材料 bundle-<题>-<轮>.json 同目录）\n`,
  );
  deps.write(`人工查看：直接用浏览器打开 ${request.dir}/viewer.html\n`);
  deps.write(`随机种子：${String(request.seed)}\n`);

  return 0;
}

/** `--thinking` 的分支：跑两份 runs.json + 报告，打印对比结论。 */
async function runThinkings(
  deps: MainDeps,
  questions: readonly EvalQuestion[],
  request: Omit<ThinkingRequest, "questions">,
): Promise<number> {
  let runs: ThinkingRuns;
  try {
    runs = await deps.collectThinkings({ ...request, questions });
  } catch (cause) {
    deps.writeError(`${cause instanceof Error ? cause.message : String(cause)}\n`);

    return 1;
  }

  const write = async (name: string, text: string): Promise<void> => {
    await deps.writeFile(join(request.dir, name), text);
  };

  await write(`runs-${runs.left.thinking}.json`, `${JSON.stringify(runs.left, null, 2)}\n`);
  await write(`runs-${runs.right.thinking}.json`, `${JSON.stringify(runs.right, null, 2)}\n`);
  await write("report.md", `${reportOfThinkings(runs)}\n`);
  deps.write(`\n${reportOfThinkings(runs)}\n`);
  deps.write(
    `落盘：${request.dir}/runs-${runs.left.thinking}.json / runs-${runs.right.thinking}.json / report.md（盲评材料 bundle-<题>-<轮>.json 同目录）\n`,
  );
  deps.write(`随机种子：${String(request.seed)}\n`);

  return 0;
}

/** `--modes` 的分支：跑两份 runs.json + 报告，打印对比结论。 */
async function runModes(
  deps: MainDeps,
  questions: readonly EvalQuestion[],
  request: Omit<CollectRequest, "questions">,
): Promise<number> {
  let runs: ModeRuns;
  try {
    runs = await deps.collectModes({ ...request, questions });
  } catch (cause) {
    deps.writeError(`${cause instanceof Error ? cause.message : String(cause)}\n`);

    return 1;
  }

  const write = async (name: string, text: string): Promise<void> => {
    await deps.writeFile(join(request.dir, name), text);
  };

  await write("runs-on.json", `${JSON.stringify(runs.on, null, 2)}\n`);
  await write("runs-only.json", `${JSON.stringify(runs.only, null, 2)}\n`);
  await write("report.md", `${reportOfModes(runs)}\n`);
  deps.write(`\n${reportOfModes(runs)}\n`);
  deps.write(
    `落盘：${request.dir}/runs-on.json / runs-only.json / report.md（盲评材料 bundle-<题>-<轮>.json 同目录）\n`,
  );
  deps.write(`随机种子：${String(request.seed)}\n`);

  return 0;
}

/** `--forced-search` 的分支：跑两份 runs.json + 报告，打印对比结论。 */
async function runForcedSearch(
  deps: MainDeps,
  questions: readonly EvalQuestion[],
  request: Omit<CollectRequest, "questions">,
): Promise<number> {
  let runs: SearchRuns;
  try {
    runs = await deps.collectSearch({ ...request, questions });
  } catch (cause) {
    deps.writeError(`${cause instanceof Error ? cause.message : String(cause)}\n`);

    return 1;
  }

  const write = async (name: string, text: string): Promise<void> => {
    await deps.writeFile(join(request.dir, name), text);
  };

  await write("runs-baseline.json", `${JSON.stringify(runs.baseline, null, 2)}\n`);
  await write("runs-forced.json", `${JSON.stringify(runs.forced, null, 2)}\n`);
  await write("report.md", `${reportOfSearch(runs)}\n`);
  deps.write(`\n${reportOfSearch(runs)}\n`);
  deps.write(
    `落盘：${request.dir}/runs-baseline.json / runs-forced.json / report.md（盲评材料 bundle-<题>-<轮>.json 同目录）\n`,
  );
  deps.write(`随机种子：${String(request.seed)}\n`);

  return 0;
}

// 只有 `bun run` 才走这里：被单测 import 时不跑网络、不读库
if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
