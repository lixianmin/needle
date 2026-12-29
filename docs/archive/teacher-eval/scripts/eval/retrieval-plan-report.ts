/**
 * `retrieval-plan-ab` 的报告层：事件 → 每题指标、按计划汇总、两张表。
 *
 * 与采集层（`retrieval-plan-ab.ts`）分开的理由：采集要开库、真检索、真模型，报告只要算式。
 * 单测直接喂合成的 `AgentLoopEvent`，不起库、不联网。
 *
 * 指标口径与生产同一份：
 * - `sentences` / 引用沿用 `core/chat/sentence.ts` 与 `core/chat/citation.ts`，与落库那一份同源；
 * - `cited` 数的是正文里写出的 id（编造的也算），`citedFromEvidence` 只数落在证据集里的——
 *   两者差值是「编了不在证据里的 id」的体量；两个数都走 `core/chat/citation.ts` 的同一套正则；
 * - `hops` 是各次检索 trace 的轮数之和（`rounds` 的条数），不是调用次数。
 */
import type { AgentLoopEvent } from "../../app/chat/agent-loop.ts";
import { SAG_BY_LLM_TOOL_NAME, SAG_TOOL_NAME } from "../../core/ai/tools/sag.ts";
import { citedIdsOf, extractCitations } from "../../core/chat/citation.ts";
import { splitSentences } from "../../core/chat/sentence.ts";
import { distributionOf, type Distribution } from "./ab-report.ts";

/** 对照的两个计划：`auto` 不参与对照（它就是老路径）。 */
export type EvalPlan = "SAG-1" | "shallow-2";

/** 题目类型：事实 / 多跳 / 概念。样题按这三类各取几条。 */
export type QuestionKind = "fact" | "multi-hop" | "concept";

/** 一条固定题：`expects` 是人工判读用的要点，不参与自动打分（本单只比指标）。 */
export interface EvalQuestion {
  readonly id: string;
  readonly bookId: string;
  readonly kind: QuestionKind;
  readonly text: string;
  readonly expects: readonly string[];
}

/** 一次（题 × 计划）的指标。 */
export interface TurnMetrics {
  readonly plan: EvalPlan;
  readonly questionId: string;
  readonly kind: QuestionKind;
  /** 模型调用次数（`llm` 步）。 */
  readonly llmCalls: number;
  /** `sag_search` / `sag_search_by_llm` 调用次数（含被计划闸拦下的那次）。 */
  readonly sagCalls: number;
  /** 各次检索的轮数之和。 */
  readonly hops: number;
  /** 最终回答带的证据单元数（去重）。 */
  readonly evidence: number;
  /** 正文里写出的引用 id 数（含编造的）。 */
  readonly cited: number;
  /** 引用里落在证据集内的 id 数。 */
  readonly citedFromEvidence: number;
  readonly sentences: number;
  readonly totalMs: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** 失败原因：非空时其余指标按已经发生的步照实统计。 */
  readonly error?: string;
}

/** 汇总里逐字段统计的指标名。 */
export const METRIC_FIELDS = [
  "llmCalls",
  "sagCalls",
  "hops",
  "evidence",
  "cited",
  "citedFromEvidence",
  "sentences",
  "totalMs",
  "promptTokens",
  "completionTokens",
] as const;

export type MetricField = (typeof METRIC_FIELDS)[number];

/** 一个计划的汇总：题数、失败数、各指标的分布。 */
export interface PlanSummary {
  readonly plan: EvalPlan;
  readonly count: number;
  readonly errorCount: number;
  readonly fields: Readonly<Record<MetricField, Distribution>>;
}

/**
 * 正文里写出的引用 id（按出现顺序去重）与其中落在证据集内的那些。
 *
 * 标记解析走 `core/chat/citation.ts` 的 `citedIdsOf`：与落库口径同一套正则，不另抄一份。
 */
export function citationsOf(
  text: string,
  knownIds: ReadonlySet<string>,
): { readonly cited: readonly string[]; readonly fromEvidence: readonly string[] } {
  const cited = citedIdsOf(text);

  return { cited, fromEvidence: cited.filter((id) => knownIds.has(id)) };
}

/** 一次问答的事件流 → 指标。`totalMs` 由调用方计时（含会话建立）。 */
export function metricsOf(
  plan: EvalPlan,
  question: EvalQuestion,
  events: readonly AgentLoopEvent[],
  totalMs: number,
): TurnMetrics {
  let llmCalls = 0;
  let sagCalls = 0;
  let hops = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let text = "";
  let error: string | undefined;
  const evidence = new Set<string>();
  const traced = new Set<string>();

  for (const event of events) {
    if (event.type === "error") {
      error = event.message;
      continue;
    }

    if (event.type === "answer") {
      text = event.text;
      for (const row of event.evidence) {
        evidence.add(row.unitId);
      }

      continue;
    }

    if (event.type !== "step") {
      continue;
    }

    const step = event.step;
    if (step.kind === "llm") {
      llmCalls += 1;
      promptTokens += step.usage.prompt_tokens;
      completionTokens += step.usage.completion_tokens;
    } else if (step.kind === "retrieval") {
      sagCalls += 1;
      hops += step.trace.rounds.length;
      for (const round of step.trace.rounds) {
        for (const unitId of round.evidenceUnitIds) {
          traced.add(unitId);
        }
      }
    } else if (step.name === SAG_TOOL_NAME || step.name === SAG_BY_LLM_TOOL_NAME) {
      // 没跑出 trace 的检索（校验失败 / 计划闸拦下）：算一次调用，不算轮数
      sagCalls += 1;
    }
  }

  const known = evidence.size > 0 ? evidence : traced;
  const citations = citationsOf(text, known);

  return {
    plan,
    questionId: question.id,
    kind: question.kind,
    llmCalls,
    sagCalls,
    hops,
    evidence: known.size,
    cited: citations.cited.length,
    citedFromEvidence: citations.fromEvidence.length,
    sentences: sentencesAfterCitations(text, known),
    totalMs,
    promptTokens,
    completionTokens,
    ...(error === undefined ? {} : { error }),
  };
}

/** 与落库同口径的句子数：抽掉引用标记后为空的不算一句。 */
function sentencesAfterCitations(text: string, known: ReadonlySet<string>): number {
  return splitSentences(text).filter((raw) => extractCitations(raw, known).text !== "").length;
}

/** 按计划汇总：`SAG-1` / `shallow-2` 各一行，同一字段比分布。 */
export function summarizeOf(rows: readonly TurnMetrics[]): PlanSummary[] {
  return (["SAG-1", "shallow-2"] as const).map((plan) => {
    const mine = rows.filter((row) => row.plan === plan);
    const fields = {} as Record<MetricField, Distribution>;
    for (const field of METRIC_FIELDS) {
      fields[field] = distributionOf(mine.map((row) => row[field]));
    }

    return {
      plan,
      count: mine.length,
      errorCount: mine.filter((row) => row.error !== undefined).length,
      fields,
    };
  });
}

/** 分位表用的数字格式：整数指标不带小数。 */
function num(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(3);
}

/** 每题一行：计划、题号、指标、错误。 */
export function tableOf(rows: readonly TurnMetrics[]): string {
  const header = [
    "plan",
    "id",
    "kind",
    "llmCalls",
    "sagCalls",
    "hops",
    "evidence",
    "cited",
    "citedFromEvidence",
    "sentences",
    "totalMs",
    "promptTokens",
    "completionTokens",
    "err",
  ].join(" ");

  const lines = rows.map((row) =>
    [
      row.plan,
      row.questionId,
      row.kind,
      num(row.llmCalls),
      num(row.sagCalls),
      num(row.hops),
      num(row.evidence),
      num(row.cited),
      num(row.citedFromEvidence),
      num(row.sentences),
      num(row.totalMs),
      num(row.promptTokens),
      num(row.completionTokens),
      row.error === undefined ? "-" : row.error,
    ].join(" "),
  );

  return [header, ...lines].join("\n");
}

/** 汇总表：每个指标一行，两个计划并排比均值 / 中位 / p90。 */
export function summaryTableOf(summaries: readonly PlanSummary[]): string {
  const header = ["metric", ...summaries.map((row) => `${row.plan} n=${String(row.count)}`)].join(
    " ",
  );

  const lines = METRIC_FIELDS.map((field) => {
    const cells = summaries.map((row) => {
      const dist = row.fields[field];
      return `均值=${num(dist.mean)} 中位=${num(dist.median)} p90=${num(dist.p90)}`;
    });

    return [field, ...cells].join(" ");
  });
  const errors = summaries.map((row) => `${row.plan} 失败 ${String(row.errorCount)} 题`).join("，");

  return [header, ...lines, "", errors].join("\n");
}

/** 题单的三种合法类型。 */
const QUESTION_KINDS: ReadonlySet<string> = new Set(["fact", "multi-hop", "concept"]);

/**
 * 题单 JSON → 题数组：坏数据当场抛（空文件、缺字段、类型不认识），不静默跳过。
 *
 * 题单是花钱跑的输入，少一条或拼错一个 `bookId` 都该在跑之前暴露。
 */
export function parseQuestions(text: string): EvalQuestion[] {
  const raw: unknown = JSON.parse(text);
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("题单必须是非空数组");
  }

  return raw.map((item, index) => {
    const row = item as Record<string, unknown>;
    const kind = row["kind"];
    const expects = row["expects"];
    if (
      typeof row["id"] !== "string" ||
      typeof row["bookId"] !== "string" ||
      typeof row["text"] !== "string" ||
      typeof kind !== "string" ||
      !QUESTION_KINDS.has(kind) ||
      !Array.isArray(expects)
    ) {
      throw new Error(
        `第 ${String(index + 1)} 题缺字段或类型不对（要 id / bookId / kind / text / expects）`,
      );
    }

    return {
      id: row["id"],
      bookId: row["bookId"],
      kind: kind as QuestionKind,
      text: row["text"],
      expects: expects.map((row2) => String(row2)),
    };
  });
}
