/**
 * 三臂对照的指标汇总与报告（spec 12-23T10-34-benchmark-ab-3arm）：
 * 纯函数，喂合成 turns / judgements 就能算分、配对差 CI 与 markdown 表。
 */
import type { BenchmarkQuestion, CorpusFingerprint, EnvInfo, UsageSummary } from "./benchmark.ts";
import {
  AB_ARMS,
  type AbArm,
  type BlindSlot,
  type BlindVerdict,
  JUDGE_AXES,
  JUDGE_PROMPT_VERSION,
  type JudgeAxis,
  type JudgeSideScore,
} from "./benchmark-ab-blind.ts";
import { type Interval, meanOf, pairedSummaryOf, summaryOf } from "./format-stats.ts";
import { citedIds, rubricOf, type RubricResult } from "./rubric.ts";

const TOP_K = 8;

export interface AbSample {
  readonly answer: string;
  readonly evidenceUnitIds: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens?: number;
  readonly modelCalls: number;
  readonly retrievalCalls: number;
  readonly retrievalMs: number;
  readonly totalMs: number;
  readonly firstByteMs: number | null;
  readonly formatValid: boolean;
  readonly error?: string;
}

export interface AbTurnBlind {
  readonly slot: BlindSlot;
  readonly scores: JudgeSideScore | null;
  readonly winner: AbArm | "tie" | null;
  readonly judgeFailed: boolean;
  readonly judgeError?: string;
}

export interface AbTurnRecord {
  readonly arm: AbArm;
  readonly questionId: string;
  readonly kind: BenchmarkQuestion["kind"];
  readonly round: number;
  readonly answer: string;
  readonly citedIds: readonly string[];
  readonly evidenceUnitIds: readonly string[];
  readonly hallucinated: readonly string[];
  readonly invalidCitations: number;
  readonly citedFromEvidence: number;
  readonly recallAt8: number | null;
  readonly precisionAt8: number | null;
  readonly usage: UsageSummary;
  readonly modelCalls: number;
  readonly retrievalCalls: number;
  readonly retrievalMs: number;
  readonly totalMs: number;
  readonly firstByteMs: number | null;
  readonly formatValid: boolean;
  readonly error?: string;
  readonly rubric: RubricResult;
  readonly pass: boolean;
  readonly hardGatePassed: boolean;
  readonly expectsHitRate: number | null;
  readonly citationDensity: number;
  readonly evidenceUtilization: number;
  readonly blind?: AbTurnBlind;
}

export interface AbJudgementRecord {
  readonly questionId: string;
  readonly round: number;
  readonly slots: readonly BlindSlot[];
  readonly armBySlot: Readonly<Record<string, AbArm>>;
  readonly judgeFailed: boolean;
  readonly verdict: BlindVerdict | null;
  readonly winner: AbArm | "tie" | null;
  readonly judgeError?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
}

export interface AbManifest {
  readonly suite: string;
  readonly version: string;
  readonly dataset: { readonly file: string; readonly sha256: string };
  readonly arms: readonly AbArm[];
  readonly git: { readonly sha: string | null; readonly dirty: boolean | null };
  readonly corpus: CorpusFingerprint;
  readonly schemaVersion: number;
  readonly config: {
    readonly provider: string | null;
    readonly model: string | null;
    readonly thinkingLevel: string;
    readonly judgeModel: string | null;
    readonly judgePromptVersion: string;
    readonly judgeSelf: boolean;
  };
  readonly judge: {
    readonly enabled: true;
    readonly model: string | null;
    readonly promptVersion: string;
    readonly self: boolean;
  };
  readonly seed: number;
  readonly repeat: number;
  readonly env: EnvInfo;
  readonly createdAt: string;
  readonly hardLimit: {
    readonly maxTokens: number;
    readonly pricePerKToken: number | null;
  };
}

export interface AbPairDiff {
  readonly diffMean: number | null;
  readonly ci: Interval | null;
}

export interface AbPairwiseSummary {
  readonly left: AbArm;
  readonly right: AbArm;
  readonly judged: number;
  readonly leftWins: number;
  readonly rightWins: number;
  readonly ties: number;
  readonly otherWins: number;
  readonly axes: Readonly<Record<JudgeAxis, AbPairDiff>>;
  readonly overall: AbPairDiff;
}

export interface AbArmSummary {
  readonly arm: AbArm;
  readonly turns: number;
  readonly errorTurns: number;
  readonly passRate: number;
  readonly hardGateFailures: number;
  readonly recallAt8: number | null;
  readonly precisionAt8: number | null;
  readonly goldTurns: number;
  readonly invalidCitations: number;
  readonly citedFromEvidenceMean: number | null;
  readonly retrievalCallsTotal: number;
  readonly retrievalMsMean: number | null;
  readonly retrievalMsP50: number | null;
  readonly retrievalMsP90: number | null;
  readonly totalMsMean: number | null;
  readonly totalMsP50: number | null;
  readonly totalMsP90: number | null;
  readonly firstByteMsMean: number | null;
  readonly firstByteMsP50: number | null;
  readonly firstByteMsP90: number | null;
  readonly modelCallsTotal: number;
  readonly promptTokensTotal: number;
  readonly completionTokensTotal: number;
  readonly reasoningTokensTotal: number;
  readonly totalTokensTotal: number;
  readonly estimatedCost: number | null;
  readonly expectsHitRate: number | null;
  readonly citationDensity: number | null;
  readonly evidenceUtilization: number | null;
  readonly rubricScoreMean: number | null;
  readonly quality: {
    readonly judged: number;
    readonly win: number;
    readonly tie: number;
    readonly loss: number;
    readonly winRate: number;
    readonly axes: Readonly<Record<JudgeAxis, number>>;
  };
}

export interface AbQuestionArmSummary {
  readonly arm: AbArm;
  readonly rounds: number;
  readonly passRate: number;
  readonly errorCount: number;
  readonly hardGateFailures: number;
  readonly recallAt8: number | null;
  readonly precisionAt8: number | null;
  readonly totalMsMean: number | null;
}

export interface AbQuestionSummary {
  readonly id: string;
  readonly kind: BenchmarkQuestion["kind"];
  readonly arms: readonly AbQuestionArmSummary[];
}

export interface AbSummary {
  readonly suite: string;
  readonly version: string;
  readonly sha256: string;
  readonly seed: number;
  readonly repeat: number;
  readonly arms: readonly AbArm[];
  readonly createdAt: string;
  readonly turns: number;
  readonly questions: readonly AbQuestionSummary[];
  readonly metrics: readonly AbArmSummary[];
  readonly pairwise: readonly AbPairwiseSummary[];
  readonly judge: {
    readonly promptVersion: string;
    readonly calls: number;
    readonly judged: number;
    readonly failures: number;
    readonly failureRate: number;
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly reasoningTokens: number;
    readonly totalTokens: number;
    readonly estimatedCost: number | null;
  };
  readonly cost: {
    readonly pricePerKToken: number | null;
    readonly armsEstimatedCost: number | null;
    readonly judgeEstimatedCost: number | null;
    readonly totalEstimatedCost: number | null;
  };
  readonly blocking: readonly string[];
  readonly verdict: "pass" | "blocked";
  readonly conclusion: readonly string[];
}

export function recallPrecisionOf(
  evidenceUnitIds: readonly string[],
  goldUnitIds: readonly string[],
): { readonly recallAt8: number | null; readonly precisionAt8: number | null } {
  if (goldUnitIds.length === 0) {
    return { recallAt8: null, precisionAt8: null };
  }

  const top = evidenceUnitIds.slice(0, TOP_K);
  const topSet = new Set(top);
  const hits = goldUnitIds.filter((id) => topSet.has(id)).length;

  return {
    recallAt8: hits / goldUnitIds.length,
    precisionAt8: top.length === 0 ? 0 : hits / top.length,
  };
}

function rubricItemValueOf(rubric: RubricResult, name: string): number | null {
  // Stryker disable next-line OptionalChaining: rubric items 恒含这三个 name，find 不会返回 undefined
  return rubric.items.find((item) => item.name === name)?.value ?? null;
}

export function turnRecordOf(input: {
  readonly question: BenchmarkQuestion;
  readonly round: number;
  readonly arm: AbArm;
  readonly sample: AbSample;
  readonly blind?: AbTurnBlind;
}): AbTurnRecord {
  const { question, round, arm, sample } = input;
  const evidence = [...new Set(sample.evidenceUnitIds)];
  const promptTokens = sample.promptTokens;
  const completionTokens = sample.completionTokens;
  const reasoningTokens = sample.reasoningTokens ?? 0;
  const answerCited = citedIds(sample.answer);
  const rubric = rubricOf({
    answer: sample.answer,
    expects: question.expects,
    evidence,
    metrics: { promptTokens, completionTokens },
    costBudget: question.costBudget,
    error: sample.error ?? null,
    formatValid: sample.formatValid,
    goldUnitIds: question.goldUnitIds,
    evidenceUnitIds: evidence,
    mustCite: question.mustCite,
    answerable: question.answerable,
  });
  const hardGate = rubric.items[0];
  const evidenceSet = new Set(evidence);
  const recallPrecision = recallPrecisionOf(evidence, question.goldUnitIds);

  return {
    arm,
    questionId: question.id,
    kind: question.kind,
    round,
    answer: sample.answer,
    citedIds: answerCited,
    evidenceUnitIds: evidence,
    hallucinated: rubric.hallucinated,
    invalidCitations: rubric.hallucinated.length,
    citedFromEvidence: answerCited.filter((id) => evidenceSet.has(id)).length,
    recallAt8: recallPrecision.recallAt8,
    precisionAt8: recallPrecision.precisionAt8,
    usage: {
      promptTokens,
      completionTokens,
      reasoningTokens,
      totalTokens: promptTokens + completionTokens,
    },
    modelCalls: sample.modelCalls,
    retrievalCalls: sample.retrievalCalls,
    retrievalMs: sample.retrievalMs,
    totalMs: sample.totalMs,
    firstByteMs: sample.firstByteMs,
    formatValid: sample.formatValid,
    ...(sample.error === undefined ? {} : { error: sample.error }),
    rubric,
    pass: rubric.pass,
    // Stryker disable next-line OptionalChaining: rubric items 恒含 hard-gate 且为首项，索引 0 不会越界
    hardGatePassed: hardGate?.pass ?? false,
    expectsHitRate: rubricItemValueOf(rubric, "expects-coverage"),
    citationDensity: rubricItemValueOf(rubric, "citation-density") ?? 0,
    evidenceUtilization: rubricItemValueOf(rubric, "evidence-utilization") ?? 0,
    ...(input.blind === undefined ? {} : { blind: input.blind }),
  };
}

function meanOrNull(values: readonly (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length === 0 ? null : meanOf(present);
}

function qualityAxesOf(
  arm: AbArm,
  judgements: readonly AbJudgementRecord[],
): {
  readonly judged: number;
  readonly win: number;
  readonly tie: number;
  readonly loss: number;
  readonly axes: Readonly<Record<JudgeAxis, number>>;
} {
  const scores: Record<JudgeAxis, number[]> = {
    factual: [],
    coverage: [],
    supported: [],
    readability: [],
  };
  let win = 0;
  let tie = 0;
  let loss = 0;
  for (const judgement of judgements) {
    if (judgement.judgeFailed || judgement.verdict === null) {
      continue;
    }

    const slot = Object.entries(judgement.armBySlot).find(([, value]) => value === arm)?.[0];
    if (slot === undefined) {
      continue;
    }

    const side = judgement.verdict.sides[slot];
    if (side === undefined) {
      continue;
    }

    for (const axis of JUDGE_AXES) {
      scores[axis].push(side[axis]);
    }

    if (judgement.winner === arm) {
      win += 1;
    } else if (judgement.winner === "tie") {
      tie += 1;
    } else {
      loss += 1;
    }
  }

  const judged = win + tie + loss;

  return {
    judged,
    win,
    tie,
    loss,
    axes: {
      factual: meanOf(scores.factual),
      coverage: meanOf(scores.coverage),
      supported: meanOf(scores.supported),
      readability: meanOf(scores.readability),
    },
  };
}

function armSummaryOf(input: {
  readonly arm: AbArm;
  readonly turns: readonly AbTurnRecord[];
  readonly judgements: readonly AbJudgementRecord[];
  readonly pricePerKToken?: number;
}): AbArmSummary {
  const mine = input.turns.filter((turn) => turn.arm === input.arm);
  const retrievalMs = summaryOf(mine.map((turn) => turn.retrievalMs));
  const totalMs = summaryOf(mine.map((turn) => turn.totalMs));
  const firstByteMs = summaryOf(mine.map((turn) => turn.firstByteMs));
  const promptTokensTotal = mine.reduce((sum, turn) => sum + turn.usage.promptTokens, 0);
  const completionTokensTotal = mine.reduce((sum, turn) => sum + turn.usage.completionTokens, 0);
  const reasoningTokensTotal = mine.reduce((sum, turn) => sum + turn.usage.reasoningTokens, 0);
  const totalTokensTotal = mine.reduce((sum, turn) => sum + turn.usage.totalTokens, 0);
  const quality = qualityAxesOf(input.arm, input.judgements);

  return {
    arm: input.arm,
    turns: mine.length,
    errorTurns: mine.filter((turn) => turn.error !== undefined).length,
    passRate: mine.length === 0 ? 0 : mine.filter((turn) => turn.pass).length / mine.length,
    hardGateFailures: mine.filter((turn) => !turn.hardGatePassed).length,
    recallAt8: meanOrNull(mine.map((turn) => turn.recallAt8)),
    precisionAt8: meanOrNull(mine.map((turn) => turn.precisionAt8)),
    goldTurns: mine.filter((turn) => turn.recallAt8 !== null).length,
    invalidCitations: mine.reduce((sum, turn) => sum + turn.invalidCitations, 0),
    citedFromEvidenceMean: meanOrNull(mine.map((turn) => turn.citedFromEvidence)),
    retrievalCallsTotal: mine.reduce((sum, turn) => sum + turn.retrievalCalls, 0),
    retrievalMsMean: retrievalMs.mean,
    retrievalMsP50: retrievalMs.p50,
    retrievalMsP90: retrievalMs.p90,
    totalMsMean: totalMs.mean,
    totalMsP50: totalMs.p50,
    totalMsP90: totalMs.p90,
    firstByteMsMean: firstByteMs.mean,
    firstByteMsP50: firstByteMs.p50,
    firstByteMsP90: firstByteMs.p90,
    modelCallsTotal: mine.reduce((sum, turn) => sum + turn.modelCalls, 0),
    promptTokensTotal,
    completionTokensTotal,
    reasoningTokensTotal,
    totalTokensTotal,
    estimatedCost:
      input.pricePerKToken === undefined ? null : (totalTokensTotal / 1000) * input.pricePerKToken,
    expectsHitRate: meanOrNull(mine.map((turn) => turn.expectsHitRate)),
    citationDensity: meanOrNull(mine.map((turn) => turn.citationDensity)),
    evidenceUtilization: meanOrNull(mine.map((turn) => turn.evidenceUtilization)),
    rubricScoreMean: meanOrNull(mine.map((turn) => turn.rubric.score)),
    quality: {
      ...quality,
      winRate: quality.judged === 0 ? 0 : quality.win / quality.judged,
    },
  };
}

function questionSummariesOf(
  questions: readonly BenchmarkQuestion[],
  arms: readonly AbArm[],
  turns: readonly AbTurnRecord[],
): AbQuestionSummary[] {
  return questions.map((question) => ({
    id: question.id,
    kind: question.kind,
    arms: arms.map((arm) => {
      const mine = turns.filter((turn) => turn.questionId === question.id && turn.arm === arm);
      return {
        arm,
        rounds: mine.length,
        passRate: mine.length === 0 ? 0 : mine.filter((turn) => turn.pass).length / mine.length,
        errorCount: mine.filter((turn) => turn.error !== undefined).length,
        hardGateFailures: mine.filter((turn) => !turn.hardGatePassed).length,
        recallAt8: meanOrNull(mine.map((turn) => turn.recallAt8)),
        precisionAt8: meanOrNull(mine.map((turn) => turn.precisionAt8)),
        totalMsMean: summaryOf(mine.map((turn) => turn.totalMs)).mean,
      };
    }),
  }));
}

function overallOf(side: JudgeSideScore): number {
  return meanOf(JUDGE_AXES.map((axis) => side[axis]));
}

function pairDiffOf(
  leftValues: readonly number[],
  rightValues: readonly number[],
  seed: number,
): AbPairDiff {
  const summary = pairedSummaryOf(leftValues, rightValues, seed);
  return { diffMean: summary.diffMean, ci: summary.diffMeanCi };
}

function pairwiseOf(input: {
  readonly arms: readonly AbArm[];
  readonly judgements: readonly AbJudgementRecord[];
  readonly seed: number;
}): AbPairwiseSummary[] {
  const judged = input.judgements.filter(
    (judgement) => !judgement.judgeFailed && judgement.verdict !== null,
  );
  const result: AbPairwiseSummary[] = [];
  let leftIndex = 0;
  while (leftIndex !== input.arms.length) {
    for (let rightIndex = leftIndex + 1; rightIndex < input.arms.length; rightIndex += 1) {
      const left = input.arms[leftIndex] as AbArm;
      const right = input.arms[rightIndex] as AbArm;
      const leftAxes: Record<JudgeAxis, number[]> = {
        factual: [],
        coverage: [],
        supported: [],
        readability: [],
      };
      const rightAxes: Record<JudgeAxis, number[]> = {
        factual: [],
        coverage: [],
        supported: [],
        readability: [],
      };
      const leftOverall: number[] = [];
      const rightOverall: number[] = [];
      let leftWins = 0;
      let rightWins = 0;
      let ties = 0;
      let otherWins = 0;

      for (const judgement of judged) {
        const verdict = judgement.verdict as BlindVerdict;
        const leftSlot = Object.entries(judgement.armBySlot).find(([, arm]) => arm === left)?.[0];
        const rightSlot = Object.entries(judgement.armBySlot).find(([, arm]) => arm === right)?.[0];
        if (leftSlot === undefined || rightSlot === undefined) {
          continue;
        }

        const leftSide = verdict.sides[leftSlot] as JudgeSideScore;
        const rightSide = verdict.sides[rightSlot] as JudgeSideScore;
        for (const axis of JUDGE_AXES) {
          leftAxes[axis].push(leftSide[axis]);
          rightAxes[axis].push(rightSide[axis]);
        }

        leftOverall.push(overallOf(leftSide));
        rightOverall.push(overallOf(rightSide));
        if (judgement.winner === left) {
          leftWins += 1;
        } else if (judgement.winner === right) {
          rightWins += 1;
        } else if (judgement.winner === "tie") {
          ties += 1;
        } else {
          otherWins += 1;
        }
      }

      const axes = {} as Record<JudgeAxis, AbPairDiff>;
      for (const axis of JUDGE_AXES) {
        axes[axis] = pairDiffOf(leftAxes[axis], rightAxes[axis], input.seed);
      }

      result.push({
        left,
        right,
        judged: leftOverall.length,
        leftWins,
        rightWins,
        ties,
        otherWins,
        axes,
        overall: pairDiffOf(leftOverall, rightOverall, input.seed),
      });
    }

    leftIndex += 1;
  }

  return result;
}

function fmt(value: number | null, digits = 3): string {
  return value === null ? "-" : value.toFixed(digits);
}

function rankingLineOf(
  label: string,
  summaries: readonly AbArmSummary[],
  valueOf: (summary: AbArmSummary) => number | null,
  higherBetter: boolean,
  digits = 3,
): string {
  const ranked = summaries
    .map((summary) => ({ arm: summary.arm, value: valueOf(summary) }))
    .sort((left, right) => {
      if (left.value === null) {
        return 1;
      }

      if (right.value === null) {
        return -1;
      }

      return higherBetter ? right.value - left.value : left.value - right.value;
    });
  const parts = ranked.map((item) => `${item.arm}=${fmt(item.value, digits)}`);

  return `- ${label}：${parts.join(" > ")}`;
}

function qualityOverallOf(summary: AbArmSummary): number | null {
  if (summary.quality.judged === 0) {
    return null;
  }

  return meanOf(JUDGE_AXES.map((axis) => summary.quality.axes[axis]));
}

function conclusionOf(summaries: readonly AbArmSummary[]): string[] {
  return [
    rankingLineOf("召回@8（高者好，仅 gold 题）", summaries, (item) => item.recallAt8, true),
    rankingLineOf("精准@8（高者好，仅 gold 题）", summaries, (item) => item.precisionAt8, true),
    rankingLineOf("检索耗时均值 ms（低者好）", summaries, (item) => item.retrievalMsMean, false, 0),
    rankingLineOf("总耗时均值 ms（低者好）", summaries, (item) => item.totalMsMean, false, 0),
    rankingLineOf("确定性 rubric 通过率（高者好）", summaries, (item) => item.passRate, true),
    rankingLineOf("盲评四轴总均值（高者好）", summaries, qualityOverallOf, true, 2),
    rankingLineOf("盲评胜率（高者好）", summaries, (item) => item.quality.winRate, true),
    rankingLineOf("总 token（低者好）", summaries, (item) => item.totalTokensTotal, false, 0),
  ];
}

export interface SummarizeAbInput {
  readonly suite: string;
  readonly version: string;
  readonly sha256: string;
  readonly seed: number;
  readonly repeat: number;
  readonly arms: readonly AbArm[];
  readonly createdAt: string;
  readonly questions: readonly BenchmarkQuestion[];
  readonly turns: readonly AbTurnRecord[];
  readonly judgements: readonly AbJudgementRecord[];
  readonly aborted?: boolean;
  readonly abortReason?: string;
  readonly pricePerKToken?: number;
}

/** turns + judgements → 每臂汇总、两两配对差 CI、阻断项与结论。 */
export function summarizeAbOf(input: SummarizeAbInput): AbSummary {
  const metrics = input.arms.map((arm) =>
    armSummaryOf({
      arm,
      turns: input.turns,
      judgements: input.judgements,
      pricePerKToken: input.pricePerKToken,
    }),
  );
  const judgedCount = input.judgements.filter(
    (judgement) => !judgement.judgeFailed && judgement.verdict !== null,
  ).length;
  const judgePromptTokens = input.judgements.reduce(
    (sum, judgement) => sum + judgement.promptTokens,
    0,
  );
  const judgeCompletionTokens = input.judgements.reduce(
    (sum, judgement) => sum + judgement.completionTokens,
    0,
  );
  const judgeReasoningTokens = input.judgements.reduce(
    (sum, judgement) => sum + judgement.reasoningTokens,
    0,
  );
  const judgeTotalTokens = judgePromptTokens + judgeCompletionTokens;
  const price = input.pricePerKToken;
  const armsEstimatedCost =
    price === undefined
      ? null
      : (metrics.reduce((sum, item) => sum + item.totalTokensTotal, 0) / 1000) * price;
  const judgeEstimatedCost = price === undefined ? null : (judgeTotalTokens / 1000) * price;
  const blocking: string[] = [];
  if (input.aborted === true) {
    blocking.push(input.abortReason ?? "运行中止");
  }

  const errorTurns = input.turns.filter((turn) => turn.error !== undefined).length;
  if (errorTurns > 0) {
    blocking.push(`存在 error 轮次：${String(errorTurns)}`);
  }

  return {
    suite: input.suite,
    version: input.version,
    sha256: input.sha256,
    seed: input.seed,
    repeat: input.repeat,
    arms: input.arms,
    createdAt: input.createdAt,
    turns: input.turns.length,
    questions: questionSummariesOf(input.questions, input.arms, input.turns),
    metrics,
    pairwise: pairwiseOf({ arms: input.arms, judgements: input.judgements, seed: input.seed }),
    judge: {
      promptVersion: JUDGE_PROMPT_VERSION,
      calls: input.judgements.length,
      judged: judgedCount,
      failures: input.judgements.length - judgedCount,
      failureRate:
        input.judgements.length === 0
          ? 0
          : (input.judgements.length - judgedCount) / input.judgements.length,
      promptTokens: judgePromptTokens,
      completionTokens: judgeCompletionTokens,
      reasoningTokens: judgeReasoningTokens,
      totalTokens: judgeTotalTokens,
      estimatedCost: judgeEstimatedCost,
    },
    cost: {
      pricePerKToken: price ?? null,
      armsEstimatedCost,
      judgeEstimatedCost,
      totalEstimatedCost:
        price === undefined ? null : (armsEstimatedCost as number) + (judgeEstimatedCost as number),
    },
    blocking,
    verdict: blocking.length > 0 ? "blocked" : "pass",
    conclusion: conclusionOf(metrics),
  };
}

function metricCellOf(
  summary: AbArmSummary,
  valueOf: (item: AbArmSummary) => number | null,
  digits = 3,
): string {
  return fmt(valueOf(summary), digits);
}

function tableRowOf(
  label: string,
  summaries: readonly AbArmSummary[],
  valueOf: (item: AbArmSummary) => number | null,
  digits = 3,
): string {
  return `| ${label} | ${summaries.map((summary) => metricCellOf(summary, valueOf, digits)).join(" | ")} |`;
}

/** 三臂并排表 + 两两配对差 + 逐题结果 + 结论。 */
export function abReportMarkdownOf(summary: AbSummary, manifest: AbManifest): string {
  const header = `| 指标 | ${summary.arms.join(" | ")} |`;
  const divider = `| --- | ${summary.arms.map(() => "---").join(" | ")} |`;
  const summaries = summary.arms.map(
    (arm) => summary.metrics.find((item) => item.arm === arm) as AbArmSummary,
  );
  const judgeModel = manifest.judge.model ?? "-";
  const lines = [
    "# Benchmark AB 三臂对照报告",
    "",
    `- 结论：**${summary.verdict}**`,
    `- 生成时刻：${summary.createdAt}`,
    `- 题集：${summary.suite}（${summary.version}）sha256=${summary.sha256}`,
    `- 臂：${summary.arms.join(" / ")}`,
    `- 轮次：${String(summary.turns)}；seed=${String(summary.seed)}；repeat=${String(summary.repeat)}`,
    `- 模型：${manifest.config.provider ?? "-"} / ${manifest.config.model ?? "-"}`,
    `- 评委：${judgeModel}（prompt=${manifest.judge.promptVersion}，judgeSelf=${String(manifest.judge.self)}）`,
    `- 环境：${manifest.env.state}（load=${manifest.env.loadavg.toFixed(2)}，并发门禁=${String(manifest.env.concurrentGates)}，空载可比=${String(manifest.env.emptyLoad)}）`,
    "",
    "## 阻断项",
    "",
    ...(summary.blocking.length === 0 ? ["无"] : summary.blocking.map((item) => `- ${item}`)),
    "",
    "## 三臂并排表",
    "",
    header,
    divider,
    tableRowOf("轮数", summaries, (item) => item.turns, 0),
    tableRowOf("error 轮数", summaries, (item) => item.errorTurns, 0),
    tableRowOf("rubric 通过率", summaries, (item) => item.passRate),
    tableRowOf("硬闸失败轮数", summaries, (item) => item.hardGateFailures, 0),
    tableRowOf("expectsHitRate 均值", summaries, (item) => item.expectsHitRate),
    tableRowOf("citationDensity 均值", summaries, (item) => item.citationDensity),
    tableRowOf("evidenceUtilization 均值", summaries, (item) => item.evidenceUtilization),
    tableRowOf("rubric 分数均值", summaries, (item) => item.rubricScoreMean),
    tableRowOf("recall@8（gold 题）", summaries, (item) => item.recallAt8),
    tableRowOf("precision@8（gold 题）", summaries, (item) => item.precisionAt8),
    tableRowOf("invalidCitations 合计", summaries, (item) => item.invalidCitations, 0),
    tableRowOf("citedFromEvidence 均值", summaries, (item) => item.citedFromEvidenceMean),
    tableRowOf("检索调用合计", summaries, (item) => item.retrievalCallsTotal, 0),
    tableRowOf("检索耗时 mean ms", summaries, (item) => item.retrievalMsMean, 0),
    tableRowOf("检索耗时 p50 ms", summaries, (item) => item.retrievalMsP50, 0),
    tableRowOf("检索耗时 p90 ms", summaries, (item) => item.retrievalMsP90, 0),
    tableRowOf("totalMs mean ms", summaries, (item) => item.totalMsMean, 0),
    tableRowOf("totalMs p50 ms", summaries, (item) => item.totalMsP50, 0),
    tableRowOf("totalMs p90 ms", summaries, (item) => item.totalMsP90, 0),
    tableRowOf("首包 mean ms", summaries, (item) => item.firstByteMsMean, 0),
    tableRowOf("模型调用合计", summaries, (item) => item.modelCallsTotal, 0),
    tableRowOf("prompt tokens 合计", summaries, (item) => item.promptTokensTotal, 0),
    tableRowOf("completion tokens 合计", summaries, (item) => item.completionTokensTotal, 0),
    tableRowOf("reasoning tokens 合计", summaries, (item) => item.reasoningTokensTotal, 0),
    tableRowOf("总 tokens 合计", summaries, (item) => item.totalTokensTotal, 0),
    tableRowOf("估算金额", summaries, (item) => item.estimatedCost, 4),
    tableRowOf("盲评 factual", summaries, (item) => item.quality.axes.factual, 2),
    tableRowOf("盲评 coverage", summaries, (item) => item.quality.axes.coverage, 2),
    tableRowOf("盲评 supported", summaries, (item) => item.quality.axes.supported, 2),
    tableRowOf("盲评 readability", summaries, (item) => item.quality.axes.readability, 2),
    `| 盲评胜 / 平 / 负 | ${summaries.map((item) => `${String(item.quality.win)} / ${String(item.quality.tie)} / ${String(item.quality.loss)}`).join(" | ")} |`,
    tableRowOf("盲评胜率", summaries, (item) => item.quality.winRate, 2),
    "",
    "## 盲评",
    "",
    `- 调用：${String(summary.judge.calls)}；有效：${String(summary.judge.judged)}；失败：${String(summary.judge.failures)}（${(summary.judge.failureRate * 100).toFixed(1)}%）`,
    `- 评委 token：prompt=${String(summary.judge.promptTokens)} / completion=${String(summary.judge.completionTokens)} / reasoning=${String(summary.judge.reasoningTokens)}（合计 ${String(summary.judge.totalTokens)}）`,
    `- 估算金额：臂=${fmt(summary.cost.armsEstimatedCost, 4)} / 评委=${fmt(summary.cost.judgeEstimatedCost, 4)} / 合计=${fmt(summary.cost.totalEstimatedCost, 4)}（price=${summary.cost.pricePerKToken === null ? "-" : String(summary.cost.pricePerKToken)} /K）`,
    "",
    "| 配对（右 − 左） | 有效轮 | 左胜 | 右胜 | 平（tie） | 其它臂胜 | factual 差 [95% CI] | coverage 差 [95% CI] | supported 差 [95% CI] | readability 差 [95% CI] | 总均值差 [95% CI] |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...summary.pairwise.map((pair) => {
      const axisCell = (axis: JudgeAxis): string => {
        const diff = pair.axes[axis];
        return `${fmt(diff.diffMean, 2)} [${fmt(diff.ci?.low ?? null, 2)}, ${fmt(diff.ci?.high ?? null, 2)}]`;
      };

      const overall = `${fmt(pair.overall.diffMean, 2)} [${fmt(pair.overall.ci?.low ?? null, 2)}, ${fmt(pair.overall.ci?.high ?? null, 2)}]`;

      return `| ${pair.left} → ${pair.right} | ${String(pair.judged)} | ${String(pair.leftWins)} | ${String(pair.rightWins)} | ${String(pair.ties)} | ${String(pair.otherWins)} | ${axisCell("factual")} | ${axisCell("coverage")} | ${axisCell("supported")} | ${axisCell("readability")} | ${overall} |`;
    }),
    "",
    "## 逐题结果",
    "",
    `| 题号 | kind | ${summary.arms.map((arm) => `${arm} 通过率 / recall@8 / precision@8 / totalMs`).join(" | ")} |`,
    `| --- | --- | ${summary.arms.map(() => "---").join(" | ")} |`,
    ...summary.questions.map((question) => {
      const cells = question.arms.map(
        (item) =>
          `${fmt(item.passRate, 2)} / ${fmt(item.recallAt8)} / ${fmt(item.precisionAt8)} / ${fmt(item.totalMsMean, 0)}`,
      );
      return `| ${question.id} | ${question.kind} | ${cells.join(" | ")} |`;
    }),
    "",
    "## 结论",
    "",
    ...summary.conclusion,
    "",
    "## 口径",
    "",
    "- 召回 / 精准只在有 gold 的题上统计：取 evidenceUnitIds 前 8 条与 goldUnitIds 比较；无 gold 的题记空、不进均值。",
    "- 检索耗时：SAG-1 / shallow-2 计 sag_search / sag_search_by_llm 调用耗时（trace.durationMs），bitter-3 计 raw_search / raw_read / raw_query 工具耗时；不含模型生成。",
    "- 盲评：同题每轮三臂答案按 seed 随机成甲乙丙，评委只看匿名答案与引用正文；评委模型不得等于被测模型；甲/乙/丙映射由 seed 决定。",
    "- 配对差 CI：bootstrap 2000 次、种子化复现（复用 format-stats.ts 的 pairedSummaryOf）；差值 = 右 − 左。",
    "- 本对照实验不设基线阈值阻断；有 error 轮次或运行中止才记 blocked。",
    "",
  ];

  return lines.join("\n");
}

export { AB_ARMS, JUDGE_AXES, JUDGE_PROMPT_VERSION };
