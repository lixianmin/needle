/**
 * 排版约定对照（spec 12-16T11-45）：同一批题、同一计划（`SAG-1`）各跑一套问答，两臂只差
 * 系统提示里的排版约定段——`current` 逐字沿用线上 `FORMAT_RULES`，`html` 换成开放的自包含 HTML 版。
 *
 * 采集在 `quality-ab.ts`（`--format current,html`）：真 pi 会话、检索、盲评与声明核验都在那边装配；
 * 本文件只要数据形状、甲乙顺序、采集流程、汇总 / 判定与报告（单测直接喂合成数据）。
 *
 * 判定口径（预注册，spec 范围 4）：
 * - R1：胜率差 bootstrap 95% CI 不跨 0，且 `readability` / `richness` 至少一轴均值差 ≥ 0.5；
 * - R2：报 totalMs p50 差与 CI（快了 / 慢了 X ms）；
 * - R3：硬闸失败率不高于 A，且 `claimAccuracy` 差的 CI 下界 ≥ −2 个百分点才可采纳。
 */
import { systemPromptFor } from "../../app/chat/tools/system-prompt.ts";
import {
  type BlindInputMode,
  claimAccuracyOf,
  type ClaimCheck,
  type ClaimOutcome,
  compactBundleOf,
  diagramAccuracyOf,
  type FormatBlindBundle,
  type FormatJudgeVerdict,
  type FormatPairJudgement,
  type FormatVerdictSide,
  type RenderedBlindSide,
} from "./format-blind.ts";
import {
  answerMetricsOf,
  type EvalFormat,
  sentenceTextOf,
  TEXT_SHARE_GOAL,
} from "./format-metrics.ts";
import { type RenderArtifact, structureSummaryTextOf } from "./format-render.ts";
import {
  densityMetricsOf,
  expectsHitRateOf,
  firstScreenMsOf,
  type RecallOutcome,
  supportedClaimsOf,
} from "./format-retention.ts";
import {
  bootstrapCiOf,
  cohenKappaOf,
  type Interval,
  meanOf,
  pairedDiffsOf,
  type PairedSummary,
  pairedSummaryOf,
  type Summary,
  summaryOf,
  wilsonCi,
} from "./format-stats.ts";
import { type CitationExcerpt, hardCheckOf } from "./quality-blind.ts";
import type { EvalPlan, EvalQuestion } from "./retrieval-plan-report.ts";

/** 对照的两臂，顺序即表格顺序。 */
export const FORMAT_ARMS: readonly EvalFormat[] = ["current", "html"];

/** 两臂共用的检索计划：与其他换轴对照同口径（`SAG-1`）。 */
export const FORMAT_PLAN: EvalPlan = "SAG-1";

/** 跨臂盲评只有甲 / 乙两格，所以一次只能比两臂。 */
export const FORMAT_ARMS_COUNT = 2;

/** R3 非劣界：claimAccuracy 差的 CI 下界不得低于 −2 个百分点。 */
export const CLAIM_NONINFERIORITY_MARGIN = 0.02;

/** R1 两轴均值差阈值：至少一轴 ≥ 0.5 才算「更愿意读」。 */
export const ENGAGEMENT_AXIS_THRESHOLD = 0.5;

/** 落盘根目录：相对仓库根，已被 `.gitignore` 忽略。 */
export const FORMAT_REPORTS_ROOT = "reports/format-ab";

/** `--format current,html` 的取值收集：重复写与逗号分隔都认，去重保序。 */
function rawFormatArgsOf(argv: readonly string[]): string[] {
  const raws: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--format") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`--format 要给两臂：${FORMAT_ARMS.join(" / ")}`);
      }

      raws.push(...value.split(","));
      index += 1;
      continue;
    }

    if (arg.startsWith("--format=")) {
      raws.push(...arg.slice("--format=".length).split(","));
    }
  }

  return raws;
}

/** `--format current,html` → 两臂；不写即不换这条轴（返回空）；写坏 / 少于两臂直接抛。 */
export function parseFormatArms(argv: readonly string[]): readonly EvalFormat[] {
  const arms: EvalFormat[] = [];
  for (const raw of rawFormatArgsOf(argv)) {
    const value = raw.trim();
    if (!FORMAT_ARMS.includes(value as EvalFormat)) {
      throw new Error(`--format 只认 ${FORMAT_ARMS.join(" / ")}，收到 ${JSON.stringify(value)}`);
    }

    const arm = value as EvalFormat;
    if (!arms.includes(arm)) {
      arms.push(arm);
    }
  }

  if (arms.length === 0) {
    return arms;
  }

  if (arms.length !== FORMAT_ARMS_COUNT) {
    throw new Error(
      // Stryker disable next-line StringLiteral: 只认 current / html 去重后至多 1 个臂，join(" + ") 的分隔符永远不出现
      `--format 要给 ${String(FORMAT_ARMS_COUNT)} 个臂（跨臂盲评只有甲 / 乙），收到 ${arms.join(" + ")}`,
    );
  }

  return arms;
}

/**
 * 一条臂给模型看的系统提示：`current` 逐字沿用生产文案（零漂移），
 * `html` 只换排版约定段（`systemPromptFor` 的 `format: "html"`）。
 */
export function formatSystemPromptOf(format: EvalFormat): string {
  return format === "html"
    ? systemPromptFor(FORMAT_PLAN, { format: "html" })
    : systemPromptFor(FORMAT_PLAN);
}

/** 盲代号：与盲评材料一致，只写「甲」「乙」。 */
export type FormatSide = "jia" | "yi";

/** 甲乙各是哪条臂。 */
export interface FormatOrder {
  readonly jia: EvalFormat;
  readonly yi: EvalFormat;
}

/** FNV-1a：只用来把「种子 + 题号 + 轮次 + 两臂」搅开，不追求密码学强度。 */
function hashOf(text: string): number {
  let hash = 2_166_136_261;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }

  return hash >>> 0;
}

/** 甲乙顺序：同一 `(seed, 题号, 轮次, 两臂)` 永远同一个顺序，落盘种子可复现。 */
export function formatOrderOf(
  seed: number,
  questionId: string,
  round: number,
  arms: readonly EvalFormat[] = FORMAT_ARMS,
): FormatOrder {
  const first = arms[0] ?? "current";
  const second = arms[1] ?? "html";
  const mixed = hashOf(`${String(seed)}:${questionId}:${String(round)}:${first}:${second}`);

  return mixed % 2 === 0 ? { jia: first, yi: second } : { jia: second, yi: first };
}

/** 一轮问答的原始产出：答案、证据、用量、耗时、首包与浏览器渲染产物。 */
export interface FormatTurnSample {
  readonly answer: string;
  readonly evidenceUnitIds: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
  readonly totalMs: number;
  readonly firstByteMs: number | null;
  readonly rendered: RenderArtifact;
  readonly error?: string;
}

/** 一次（题 × 臂 × 轮）的落盘记录：问答 + 硬闸 + 客观代理 + 声明核验。 */
export interface FormatTurn {
  readonly questionId: string;
  readonly question: string;
  readonly arm: EvalFormat;
  readonly round: number;
  readonly answer: string;
  readonly citedUnitIds: readonly string[];
  readonly evidenceUnitIds: readonly string[];
  readonly sentences: number;
  readonly uncitedSentences: number;
  readonly hallucinated: readonly string[];
  readonly hardCheckFailed: boolean;
  readonly formatValid: boolean;
  readonly visualBlocks: number;
  readonly conclusionFirst: boolean;
  readonly avgParagraphChars: number;
  readonly totalChars: number;
  readonly paragraphCount: number;
  readonly interactiveCount: number;
  readonly animationCount: number;
  readonly textShare: number;
  readonly claims: readonly ClaimCheck[];
  readonly diagram: readonly ClaimCheck[] | null;
  readonly claimAccuracy: number | null;
  readonly diagramAccuracy: number | null;
  readonly claimError?: string;
  readonly supportedClaims: number;
  readonly knowledgePerSec: number | null;
  readonly knowledgePerKTok: number | null;
  readonly firstScreenMs: number | null;
  readonly expectsHitRate: number | null;
  readonly keyPoints: readonly string[];
  readonly immediateRecall: number | null;
  readonly recallError?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
  readonly totalMs: number;
  readonly firstByteMs: number | null;
  readonly renderMs: number | null;
  readonly error?: string;
}

/** 一次跨臂盲评的落盘记录。 */
export interface FormatPair {
  readonly questionId: string;
  readonly round: number;
  readonly jiaArm: EvalFormat;
  readonly yiArm: EvalFormat;
  readonly judgeFailed: boolean;
  readonly verdict: FormatJudgeVerdict | null;
  readonly judgeError?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** 每 rubric 一个机器可读判定对象（写进 `runs-*.json`）。 */
export interface RubricVerdict {
  readonly rubric: "R1" | "R2" | "R3" | "R4" | "R5";
  readonly verdict: string;
  readonly ok: boolean;
  readonly reason: string;
  readonly metrics: Readonly<Record<string, number | null>>;
  readonly ci: Readonly<Record<string, Interval | null>>;
}

/** 一份 `runs-<臂>.json`：该臂逐轮记录 + 跨臂盲评 + 机器可读结论。 */
export interface FormatRunsFile {
  readonly createdAt: string;
  readonly seed: number;
  readonly repeats: number;
  readonly plan: EvalPlan;
  readonly format: EvalFormat;
  readonly blindInput?: BlindInputMode;
  readonly runs: readonly FormatTurn[];
  readonly pairs: readonly FormatPair[];
  readonly conclusions?: readonly RubricVerdict[];
}

/** 一次对照的两份 runs：键就是臂名，文件名 `runs-current.json` / `runs-html.json`。 */
export interface FormatRuns {
  readonly current: FormatRunsFile;
  readonly html: FormatRunsFile;
}

/** 一次采集的全部注入点：测试整盒替掉，不碰库、不联网。 */
export interface FormatCollectDeps {
  readonly questions: readonly EvalQuestion[];
  readonly arms: readonly EvalFormat[];
  readonly repeats: number;
  readonly seed: number;
  readonly createdAt: string;
  readonly blindInput?: BlindInputMode;
  readonly runTurn: (input: {
    readonly question: EvalQuestion;
    readonly format: EvalFormat;
    readonly round: number;
  }) => Promise<FormatTurnSample>;
  readonly judge: (bundle: FormatBlindBundle) => Promise<FormatPairJudgement>;
  readonly verifyClaims: (input: {
    readonly questionId: string;
    readonly format: EvalFormat;
    readonly round: number;
    readonly answer: string;
    readonly citations: readonly CitationExcerpt[];
  }) => Promise<ClaimOutcome>;
  readonly immediateRecall: (input: {
    readonly questionId: string;
    readonly format: EvalFormat;
    readonly round: number;
    readonly question: string;
    readonly visibleText: string;
    readonly structureSummary: string;
    readonly expects: readonly string[];
  }) => Promise<RecallOutcome>;
  readonly excerptsOf: (citedIds: readonly string[]) => readonly CitationExcerpt[];
  readonly writeBundle: (name: string, text: string) => Promise<void>;
  readonly writeRender: (name: string, data: string | Uint8Array) => Promise<void>;
}

interface RecordedTurn {
  readonly side: RenderedBlindSide;
  readonly turn: FormatTurn;
}

/** 一轮问答 → `runs` 里的一条 + 盲评材料的一侧。 */
async function recordFormatTurn(
  deps: FormatCollectDeps,
  runs: FormatTurn[],
  question: EvalQuestion,
  format: EvalFormat,
  round: number,
): Promise<RecordedTurn> {
  const sample = await deps.runTurn({ question, format, round });
  // B 臂引用 / 幻觉 / 句子统计都只看可见正文（剥掉 style/script 与标签）；A 臂引用按原文、句子统计剥容器标记。
  const sentenceText = sentenceTextOf(sample.answer, format);
  const sentenceCheck = hardCheckOf(sentenceText, sample.evidenceUnitIds);
  const citationCheck =
    format === "html" ? sentenceCheck : hardCheckOf(sample.answer, sample.evidenceUnitIds);
  const metrics = answerMetricsOf(sample.answer, format);
  const citations = deps.excerptsOf(citationCheck.citedUnitIds);
  const claimsOutcome = await deps.verifyClaims({
    questionId: question.id,
    format,
    round,
    answer: sample.answer,
    citations,
  });
  const verification = claimsOutcome.verification;
  const claims = verification?.claims ?? [];
  const diagram = verification?.diagram ?? null;
  const rendered = sample.rendered;
  // 模型错误轮 / 声明核验失败轮不算有效轮：密度与记忆代理记 null，不调即时回忆，避免失败多的臂被记成零密度零召回
  const validRetention = sample.error === undefined && verification !== null;
  const density = validRetention
    ? densityMetricsOf({
        claims,
        totalMs: sample.totalMs,
        promptTokens: sample.promptTokens,
        completionTokens: sample.completionTokens,
        firstByteMs: sample.firstByteMs,
        renderMs: rendered.renderMs,
      })
    : null;
  const expectsHitRate = validRetention
    ? expectsHitRateOf(rendered.visibleText, question.expects)
    : null;
  const recall: RecallOutcome = validRetention
    ? await deps.immediateRecall({
        questionId: question.id,
        format,
        round,
        question: question.text,
        visibleText: rendered.visibleText,
        structureSummary: structureSummaryTextOf(rendered.structure),
        expects: question.expects,
      })
    : {
        keyPoints: [],
        hits: [],
        total: question.expects.length,
        immediateRecall: null,
        promptTokens: 0,
        completionTokens: 0,
      };
  const turn: FormatTurn = {
    questionId: question.id,
    question: question.text,
    arm: format,
    round,
    answer: sample.answer,
    citedUnitIds: citationCheck.citedUnitIds,
    evidenceUnitIds: sample.evidenceUnitIds,
    sentences: sentenceCheck.sentences,
    uncitedSentences: sentenceCheck.uncitedSentences,
    hallucinated: citationCheck.hallucinated,
    hardCheckFailed: !citationCheck.ok,
    // 基础设施错误（超时 / 断流）的空答案不算 model 格式失败：否则空 HTML 无元素只扣 B 臂
    formatValid: sample.error === undefined ? metrics.formatValid : true,
    visualBlocks: metrics.visualBlocks,
    conclusionFirst: metrics.conclusionFirst,
    avgParagraphChars: metrics.avgParagraphChars,
    totalChars: metrics.totalChars,
    paragraphCount: metrics.paragraphCount,
    interactiveCount: metrics.interactiveCount,
    animationCount: metrics.animationCount,
    textShare: metrics.textShare,
    claims,
    diagram,
    claimAccuracy: claimAccuracyOf(claims),
    diagramAccuracy: diagramAccuracyOf(diagram),
    ...(claimsOutcome.error === undefined ? {} : { claimError: claimsOutcome.error }),
    supportedClaims: supportedClaimsOf(claims),
    knowledgePerSec: density === null ? null : density.knowledgePerSec,
    knowledgePerKTok: density === null ? null : density.knowledgePerKTok,
    firstScreenMs: firstScreenMsOf(sample.firstByteMs, rendered.renderMs),
    expectsHitRate,
    keyPoints: recall.keyPoints,
    immediateRecall: recall.immediateRecall,
    ...(recall.error === undefined ? {} : { recallError: recall.error }),
    promptTokens: sample.promptTokens,
    completionTokens: sample.completionTokens,
    reasoningTokens: sample.reasoningTokens,
    totalMs: sample.totalMs,
    firstByteMs: sample.firstByteMs,
    renderMs: rendered.renderMs,
    ...(sample.error === undefined ? {} : { error: sample.error }),
  };
  runs.push(turn);

  return {
    side: {
      visibleText: rendered.visibleText,
      structure: rendered.structure,
      citations,
      ...(rendered.screenshotPngBase64 === null
        ? {}
        : { screenshotPngBase64: rendered.screenshotPngBase64 }),
    },
    turn,
  };
}

/** 把 `runs` 拆成两份文件并挂上机器可读结论。 */
function packFormats(
  deps: Pick<FormatCollectDeps, "createdAt" | "seed" | "repeats" | "blindInput">,
  runs: readonly FormatTurn[],
  pairs: readonly FormatPair[],
): FormatRuns {
  const draftOf = (arm: EvalFormat): FormatRunsFile => ({
    createdAt: deps.createdAt,
    seed: deps.seed,
    repeats: deps.repeats,
    plan: FORMAT_PLAN,
    format: arm,
    ...(deps.blindInput === undefined ? {} : { blindInput: deps.blindInput }),
    runs: runs.filter((run) => run.arm === arm),
    pairs,
  });
  const draft = { current: draftOf("current"), html: draftOf("html") };
  const conclusions = conclusionsOf(draft);

  return {
    current: { ...draft.current, conclusions },
    html: { ...draft.html, conclusions },
  };
}

/**
 * 逐题逐轮跑两臂：甲侧跑完立刻跑乙侧，然后马上盲评并写材料。
 * 评判与声明核验失败都不中断，记 `judgeFailed` / `claimError` 留给汇总。
 */
export async function collectFormatsOf(deps: FormatCollectDeps): Promise<FormatRuns> {
  // Stryker disable next-line ArrayDeclaration: 非 turn 元素只按 arm 过滤后交出去，多塞的非对象元素一律被 filter 掉，等价
  const runs: FormatTurn[] = [];
  const pairs: FormatPair[] = [];
  for (const question of deps.questions) {
    for (let round = 1; round <= deps.repeats; round += 1) {
      const order = formatOrderOf(deps.seed, question.id, round, deps.arms);
      const jia = await recordFormatTurn(deps, runs, question, order.jia, round);
      const yi = await recordFormatTurn(deps, runs, question, order.yi, round);
      const prefix = `bundle-${question.id}-${String(round)}`;
      const materialSideOf = async (
        side: RenderedBlindSide,
        label: "jia" | "yi",
      ): Promise<RenderedBlindSide> => {
        const screenshotFile = `${prefix}-${label}.png`;
        const hasScreenshot = side.screenshotPngBase64 !== undefined;
        await deps.writeRender(`${prefix}-${label}.txt`, side.visibleText);
        if (hasScreenshot) {
          await deps.writeRender(
            screenshotFile,
            Buffer.from(side.screenshotPngBase64 as string, "base64"),
          );
        }

        return { ...side, ...(hasScreenshot ? { screenshotFile } : {}) };
      };

      const bundle: FormatBlindBundle = {
        questionId: question.id,
        round,
        question: question.text,
        jia: await materialSideOf(jia.side, "jia"),
        yi: await materialSideOf(yi.side, "yi"),
      };
      await deps.writeBundle(
        `${prefix}.json`,
        `${JSON.stringify(compactBundleOf(bundle), null, 2)}\n`,
      );
      const judged = await deps.judge(bundle);
      pairs.push({
        questionId: question.id,
        round,
        jiaArm: order.jia,
        yiArm: order.yi,
        judgeFailed: judged.verdict === null,
        verdict: judged.verdict,
        ...(judged.error === undefined ? {} : { judgeError: judged.error }),
        promptTokens: judged.promptTokens,
        completionTokens: judged.completionTokens,
      });
    }
  }

  return packFormats(deps, runs, pairs);
}

/** 一臂的汇总：盲评五轴、胜负平、硬闸、客观代理、声明核验、耗时与 token。 */
export interface FormatStats {
  readonly format: EvalFormat;
  readonly turns: number;
  readonly judged: number;
  readonly judgeFailures: number;
  readonly errors: number;
  /** 非模型错误轮数（turns − errors）：硬闸失败率与格式合法率的分母。 */
  readonly nonErrorTurns: number;
  readonly factual: number;
  readonly coverage: number;
  readonly supported: number;
  readonly readability: number;
  readonly richness: number;
  readonly win: number;
  readonly tie: number;
  readonly loss: number;
  readonly hardCheckFailures: number;
  readonly hardGateFailures: number;
  readonly hallucinationRate: number;
  readonly formatValidRate: number | null;
  readonly citedSentences: number;
  readonly uncitedSentences: number;
  readonly citationCoverage: number | null;
  readonly visualBlocks: number;
  readonly conclusionFirstRate: number;
  readonly avgParagraphChars: number;
  readonly totalChars: number;
  readonly interactiveCount: number;
  readonly animationCount: number;
  readonly textShare: number;
  /** textShare ≤ 50% 的轮数（图文交互口径达标）。 */
  readonly textShareOkTurns: number;
  readonly claimTotal: number;
  readonly claimSupported: number;
  readonly claimAccuracy: number | null;
  readonly diagramTotal: number;
  readonly diagramSupported: number;
  readonly diagramAccuracy: number | null;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
  readonly totalTokens: number;
  readonly duration: Summary;
  readonly firstByte: Summary;
  readonly render: Summary;
  readonly supportedClaims: number;
  readonly knowledgePerSec: Summary;
  readonly knowledgePerKTok: Summary;
  readonly firstScreen: Summary;
  readonly expectsHitRate: Summary;
  readonly immediateRecall: Summary;
}

function judgedPairsOf(file: FormatRunsFile): { pair: FormatPair; verdict: FormatJudgeVerdict }[] {
  return file.pairs.flatMap((pair) =>
    pair.judgeFailed || pair.verdict === null ? [] : [{ pair, verdict: pair.verdict }],
  );
}

function sideOfArm(pair: FormatPair, arm: EvalFormat): FormatSide {
  return pair.jiaArm === arm ? "jia" : "yi";
}

function sideScoresOf(verdict: FormatJudgeVerdict, side: FormatSide): FormatVerdictSide {
  return side === "jia" ? verdict.jia : verdict.yi;
}

/** 一臂汇总：五轴与胜负只算有评委结论的轮次；硬闸 / 格式合法率按非错误轮（turns − errors）；成本与代理算全部轮次。 */
export function formatStatsOf(file: FormatRunsFile): FormatStats {
  const judged = judgedPairsOf(file);
  const sides = judged.map(({ pair, verdict }) =>
    sideScoresOf(verdict, sideOfArm(pair, file.format)),
  );
  const axis = (name: keyof FormatVerdictSide): number =>
    name === "note" ? 0 : meanOf(sides.map((side) => side[name] as number));
  const wins = judged.filter(
    ({ pair, verdict }) =>
      verdict.winner !== "tie" && verdict.winner === sideOfArm(pair, file.format),
  ).length;
  const ties = judged.filter(({ verdict }) => verdict.winner === "tie").length;
  const turns = file.runs.length;
  const sentences = file.runs.reduce((sum, run) => sum + run.sentences, 0);
  const uncited = file.runs.reduce((sum, run) => sum + run.uncitedSentences, 0);
  const claims = file.runs.flatMap((run) => run.claims);
  const claimSupported = claims.filter((claim) => claim.verdict === "supported").length;
  const diagrams = file.runs.flatMap((run) => run.diagram ?? []);
  const diagramSupported = diagrams.filter((claim) => claim.verdict === "supported").length;
  const nonErrorRuns = file.runs.filter((run) => run.error === undefined);
  const hardGateFailures = nonErrorRuns.filter(
    (run) => run.hardCheckFailed || !run.formatValid,
  ).length;
  const hallucinations = file.runs.filter((run) => run.hallucinated.length > 0).length;
  const promptTokens = meanOf(file.runs.map((run) => run.promptTokens));
  const completionTokens = meanOf(file.runs.map((run) => run.completionTokens));

  return {
    format: file.format,
    turns,
    judged: judged.length,
    judgeFailures: file.pairs.filter((pair) => pair.judgeFailed).length,
    errors: file.runs.filter((run) => run.error !== undefined).length,
    nonErrorTurns: nonErrorRuns.length,
    factual: axis("factual"),
    coverage: axis("coverage"),
    supported: axis("supported"),
    readability: axis("readability"),
    richness: axis("richness"),
    win: wins,
    tie: ties,
    loss: judged.length - wins - ties,
    hardCheckFailures: file.runs.filter((run) => run.hardCheckFailed).length,
    hardGateFailures,
    hallucinationRate: turns === 0 ? 0 : hallucinations / turns,
    // 错误 / 超时轮不计入格式合法率分母（与 hardGateFailures 同一口径）；无数据打 n/a
    formatValidRate:
      nonErrorRuns.length === 0
        ? null
        : 1 - nonErrorRuns.filter((run) => !run.formatValid).length / nonErrorRuns.length,
    citedSentences: sentences - uncited,
    uncitedSentences: uncited,
    citationCoverage: sentences === 0 ? null : (sentences - uncited) / sentences,
    visualBlocks: meanOf(file.runs.map((run) => run.visualBlocks)),
    conclusionFirstRate:
      turns === 0 ? 0 : file.runs.filter((run) => run.conclusionFirst).length / turns,
    avgParagraphChars: meanOf(file.runs.map((run) => run.avgParagraphChars)),
    totalChars: meanOf(file.runs.map((run) => run.totalChars)),
    interactiveCount: meanOf(nonErrorRuns.map((run) => run.interactiveCount)),
    animationCount: meanOf(nonErrorRuns.map((run) => run.animationCount)),
    // 图文交互统计与 formatValidRate 同口径：只算非错误轮（错误轮空答案 textShare=0 不算达标）
    textShare: meanOf(nonErrorRuns.map((run) => run.textShare)),
    textShareOkTurns: nonErrorRuns.filter((run) => run.textShare <= TEXT_SHARE_GOAL).length,
    claimTotal: claims.length,
    claimSupported,
    claimAccuracy: claims.length === 0 ? null : claimSupported / claims.length,
    diagramTotal: diagrams.length,
    diagramSupported,
    diagramAccuracy: diagrams.length === 0 ? null : diagramSupported / diagrams.length,
    promptTokens,
    completionTokens,
    reasoningTokens: meanOf(file.runs.map((run) => run.reasoningTokens)),
    totalTokens: promptTokens + completionTokens,
    duration: summaryOf(file.runs.map((run) => run.totalMs)),
    firstByte: summaryOf(file.runs.map((run) => run.firstByteMs)),
    render: summaryOf(file.runs.map((run) => run.renderMs)),
    supportedClaims: meanOf(file.runs.map((run) => run.supportedClaims)),
    knowledgePerSec: summaryOf(file.runs.map((run) => run.knowledgePerSec)),
    knowledgePerKTok: summaryOf(file.runs.map((run) => run.knowledgePerKTok)),
    firstScreen: summaryOf(file.runs.map((run) => run.firstScreenMs)),
    expectsHitRate: summaryOf(file.runs.map((run) => run.expectsHitRate)),
    immediateRecall: summaryOf(file.runs.map((run) => run.immediateRecall)),
  };
}

/** 两臂同一题同一轮的配对行（先按左臂 runs 的顺序，右臂缺这一轮就跳过）。 */
function pairedTurnsOf(runs: FormatRuns): { left: FormatTurn; right: FormatTurn }[] {
  const rightIndex = new Map<string, FormatTurn>();
  for (const turn of runs.html.runs) {
    rightIndex.set(`${turn.questionId}:${String(turn.round)}`, turn);
  }

  return runs.current.runs.flatMap((left) => {
    const right = rightIndex.get(`${left.questionId}:${String(left.round)}`);

    return right === undefined ? [] : [{ left, right }];
  });
}

function axisDiffCiOf(
  pairs: readonly FormatPair[],
  axis: keyof FormatVerdictSide,
  seed: number,
): { diff: number; ci: Interval | null } {
  const diffs: number[] = [];
  for (const pair of pairs) {
    if (pair.verdict === null) {
      continue;
    }

    const html = sideScoresOf(pair.verdict, sideOfArm(pair, "html"));
    const current = sideScoresOf(pair.verdict, sideOfArm(pair, "current"));
    if (axis !== "note") {
      diffs.push((html[axis] as number) - (current[axis] as number));
    }
  }

  return { diff: meanOf(diffs), ci: bootstrapCiOf(diffs, meanOf, seed) };
}

/** 配对胜负差：每对 html 胜 +1、current 胜 −1、平 0；均值就是胜率差。 */
function winDiffOf(file: FormatRunsFile): { wins: number; diff: number; ci: Interval | null } {
  const diffs: number[] = [];
  let htmlWins = 0;
  for (const { pair, verdict } of judgedPairsOf(file)) {
    if (verdict.winner === "tie") {
      diffs.push(0);
      continue;
    }

    const winner = verdict.winner === "jia" ? pair.jiaArm : pair.yiArm;
    if (winner === "html") {
      htmlWins += 1;
      diffs.push(1);
    } else {
      diffs.push(-1);
    }
  }

  return { wins: htmlWins, diff: meanOf(diffs), ci: bootstrapCiOf(diffs, meanOf, file.seed) };
}

function timingSummaryOf(
  runs: FormatRuns,
  field: "totalMs" | "firstByteMs" | "renderMs",
): PairedSummary {
  const pairs = pairedTurnsOf(runs);

  return pairedSummaryOf(
    pairs.map(({ left }) => left[field]),
    pairs.map(({ right }) => right[field]),
    runs.current.seed,
  );
}

/** 逐轮配对摘要：同一题同一轮两侧都非空才成对，配对差 = html − current。 */
function metricSummaryOf(
  runs: FormatRuns,
  selector: (turn: FormatTurn) => number | null,
): PairedSummary {
  const pairs = pairedTurnsOf(runs);

  return pairedSummaryOf(
    pairs.map(({ left }) => selector(left)),
    pairs.map(({ right }) => selector(right)),
    runs.current.seed,
  );
}

function claimDiffsOf(runs: FormatRuns): number[] {
  const pairs = pairedTurnsOf(runs);
  return pairedDiffsOf(
    pairs.map(({ left }) => left.claimAccuracy),
    pairs.map(({ right }) => right.claimAccuracy),
  );
}

interface ClaimDiffSummary {
  readonly n: number;
  readonly diff: number | null;
  readonly ci: Interval | null;
}

/** R3 与报告共用同一份配对差口径：点估计与 bootstrap CI 同源于双侧都非空的轮次。 */
function claimDiffSummaryOf(runs: FormatRuns): ClaimDiffSummary {
  const diffs = claimDiffsOf(runs);

  return {
    n: diffs.length,
    diff: diffs.length === 0 ? null : meanOf(diffs),
    ci: bootstrapCiOf(diffs, meanOf, runs.current.seed),
  };
}

function rounded(value: number, digits = 3): number {
  const factor = 10 ** digits;

  return Math.round(value * factor) / factor;
}

function ciOf(ci: Interval | null): Interval | null {
  return ci === null ? null : { low: rounded(ci.low), high: rounded(ci.high) };
}

/** R1 判定：胜率差 CI 不跨 0 且 readability/richness 至少一轴均值差 ≥ 0.5。 */
function r1VerdictOf(runs: FormatRuns, current: FormatStats, html: FormatStats): RubricVerdict {
  const win = winDiffOf(runs.current);
  const winRateHtml = html.judged === 0 ? 0 : win.wins / html.judged;
  const winRateCurrent = current.judged === 0 ? 0 : current.win / current.judged;
  const readability = axisDiffCiOf(runs.current.pairs, "readability", runs.current.seed);
  const richness = axisDiffCiOf(runs.current.pairs, "richness", runs.current.seed);
  const winCiExcludesZero = win.ci !== null && win.diff > 0 && (win.ci.low > 0 || win.ci.high < 0);
  const engagementGap = Math.max(readability.diff, richness.diff);
  const ok = winCiExcludesZero && engagementGap >= ENGAGEMENT_AXIS_THRESHOLD;

  return {
    rubric: "R1",
    verdict: ok ? "html_more_engaging" : "inconclusive",
    ok,
    reason: ok
      ? `胜率差 ${rounded(win.diff, 4)} 的 95% CI 不跨 0，且 readability/richness 最大均值差 ${rounded(
          engagementGap,
        )} ≥ ${String(ENGAGEMENT_AXIS_THRESHOLD)}。`
      : `未满足判定条件：胜率差 CI ${win.ci === null ? "n/a" : `[${rounded(win.ci.low, 4)}, ${rounded(win.ci.high, 4)}]`}，readability/richness 最大均值差 ${rounded(
          engagementGap,
        )}。`,
    metrics: {
      winRateHtml: rounded(winRateHtml, 4),
      winRateCurrent: rounded(winRateCurrent, 4),
      winRateDiff: rounded(win.diff, 4),
      readabilityDiff: rounded(readability.diff),
      richnessDiff: rounded(richness.diff),
    },
    ci: {
      winRateHtml: ciOf(wilsonCi(win.wins, html.judged)),
      winRateCurrent: ciOf(wilsonCi(current.win, current.judged)),
      winRateDiff: ciOf(win.ci),
      readabilityDiff: ciOf(readability.ci),
      richnessDiff: ciOf(richness.ci),
    },
  };
}

/** R2 判定：totalMs p50 差 + CI，报快了 / 慢了 X ms。 */
function r2VerdictOf(runs: FormatRuns): RubricVerdict {
  const total = timingSummaryOf(runs, "totalMs");
  const diffP50 = total.diffP50 ?? 0;
  const verdict = diffP50 < 0 ? "html_faster" : diffP50 > 0 ? "html_slower" : "same";

  return {
    rubric: "R2",
    verdict,
    ok: true,
    reason: `totalMs p50 差（html − current）= ${rounded(diffP50)} ms，95% CI ${
      total.diffP50Ci === null
        ? "n/a"
        : `[${rounded(total.diffP50Ci.low)}, ${rounded(total.diffP50Ci.high)}]`
    }。`,
    metrics: {
      p50Current: total.left.p50,
      p50Html: total.right.p50,
      p50Diff: total.diffP50,
      meanDiff: total.diffMean,
    },
    ci: { p50Diff: ciOf(total.diffP50Ci), meanDiff: ciOf(total.diffMeanCi) },
  };
}

/** R3 判定：硬闸失败率不高于 A 且 claimAccuracy 差的 CI 下界 ≥ −2 个百分点。 */
function r3VerdictOf(runs: FormatRuns, current: FormatStats, html: FormatStats): RubricVerdict {
  const claim = claimDiffSummaryOf(runs);
  const ciText =
    claim.ci === null ? "n/a" : `[${rounded(claim.ci.low, 4)}, ${rounded(claim.ci.high, 4)}]`;
  const diffText = claim.diff === null ? "n/a" : String(rounded(claim.diff, 4));
  const currentEligible = current.nonErrorTurns;
  const htmlEligible = html.nonErrorTurns;
  // 分母只用非错误轮（turns − errors）；两臂都没数据时按 0 / 无差异处理
  const currentRate = currentEligible === 0 ? 0 : current.hardGateFailures / currentEligible;
  const htmlRate = htmlEligible === 0 ? 0 : html.hardGateFailures / htmlEligible;
  const hardGateOk = htmlRate <= currentRate;
  const claimOk = claim.ci !== null && claim.ci.low >= -CLAIM_NONINFERIORITY_MARGIN;
  const ok = hardGateOk && claimOk;

  return {
    rubric: "R3",
    verdict: ok ? "adopt_html" : "reject_html",
    ok,
    reason: ok
      ? `硬闸失败率不高于 current（${rounded(htmlRate, 4)} ≤ ${rounded(currentRate, 4)}），且 claimAccuracy 配对差 ${diffText}（bootstrap 95% CI ${ciText}）下界 ≥ −${String(CLAIM_NONINFERIORITY_MARGIN * 100)} 个百分点。`
      : `不满足采纳前提：硬闸失败率 html ${rounded(htmlRate, 4)} vs current ${rounded(currentRate, 4)}；claimAccuracy 配对差 ${diffText}，bootstrap 95% CI ${ciText}。`,
    metrics: {
      hardGateFailureRateCurrent: rounded(currentRate, 4),
      hardGateFailureRateHtml: rounded(htmlRate, 4),
      hardGateFailureRateDiff: rounded(htmlRate - currentRate, 4),
      hardGateEligibleCurrent: currentEligible,
      hardGateEligibleHtml: htmlEligible,
      claimAccuracyCurrent: current.claimAccuracy,
      claimAccuracyHtml: html.claimAccuracy,
      claimAccuracyDiff: claim.diff === null ? null : rounded(claim.diff, 4),
      claimAccuracyPairs: claim.n,
    },
    ci: { claimAccuracyDiff: ciOf(claim.ci) },
  };
}

/** R4 主判定：knowledgePerSec 配对差 CI 全正 = 密度更高，全负 = 更低，跨 0 = 无差。 */
function r4VerdictOf(runs: FormatRuns): RubricVerdict {
  const density = metricSummaryOf(runs, (turn) => turn.knowledgePerSec);
  const ci = density.diffMeanCi;
  const verdict =
    ci === null
      ? "inconclusive"
      : ci.low > 0
        ? "html_denser"
        : ci.high < 0
          ? "html_lower_density"
          : "no_difference";
  const ciText = ci === null ? "n/a" : `[${rounded(ci.low, 4)}, ${rounded(ci.high, 4)}]`;
  const diffText = density.diffMean === null ? "n/a" : String(rounded(density.diffMean, 4));

  return {
    rubric: "R4",
    verdict,
    ok: ci !== null,
    reason:
      ci === null
        ? "knowledgePerSec 无配对样本，无法判定。"
        : `knowledgePerSec 配对差（html − current）= ${diffText}，bootstrap 95% CI ${ciText}：${
            ci.low > 0 ? "密度更高" : ci.high < 0 ? "密度更低" : "无差"
          }。`,
    metrics: {
      knowledgePerSecCurrent: density.left.mean,
      knowledgePerSecHtml: density.right.mean,
      knowledgePerSecDiff: density.diffMean,
      knowledgePerSecPairs: density.count,
    },
    ci: { knowledgePerSecDiff: ciOf(ci) },
  };
}

/** R5 记忆代理：immediateRecall 与 expectsHitRate 配对差 CI 同向才判更高 / 更低，否则无差。 */
function r5VerdictOf(runs: FormatRuns): RubricVerdict {
  const recall = metricSummaryOf(runs, (turn) => turn.immediateRecall);
  const expects = metricSummaryOf(runs, (turn) => turn.expectsHitRate);
  const recallCi = recall.diffMeanCi;
  const expectsCi = expects.diffMeanCi;
  const verdict =
    recallCi === null || expectsCi === null
      ? "inconclusive"
      : recallCi.low > 0 && expectsCi.low > 0
        ? "html_better_recall"
        : recallCi.high < 0 && expectsCi.high < 0
          ? "html_worse_recall"
          : "no_difference";
  const ciText = (ci: Interval | null): string =>
    ci === null ? "n/a" : `[${rounded(ci.low, 4)}, ${rounded(ci.high, 4)}]`;

  return {
    rubric: "R5",
    verdict,
    ok: recallCi !== null && expectsCi !== null,
    reason: `记忆代理配对差（html − current）：immediateRecall ${recall.diffMean === null ? "n/a" : String(rounded(recall.diffMean, 4))}（95% CI ${ciText(recallCi)}），expectsHitRate ${expects.diffMean === null ? "n/a" : String(rounded(expects.diffMean, 4))}（95% CI ${ciText(expectsCi)}）。`,
    metrics: {
      immediateRecallCurrent: recall.left.mean,
      immediateRecallHtml: recall.right.mean,
      immediateRecallDiff: recall.diffMean,
      expectsHitRateCurrent: expects.left.mean,
      expectsHitRateHtml: expects.right.mean,
      expectsHitRateDiff: expects.diffMean,
    },
    ci: {
      immediateRecallDiff: ciOf(recallCi),
      expectsHitRateDiff: ciOf(expectsCi),
    },
  };
}

/** 五条 rubric 的机器可读判定：采集后写进两份 `runs-*.json`。 */
export function conclusionsOf(runs: FormatRuns): readonly RubricVerdict[] {
  const current = formatStatsOf(runs.current);
  const html = formatStatsOf(runs.html);

  return [
    r1VerdictOf(runs, current, html),
    r2VerdictOf(runs),
    r3VerdictOf(runs, current, html),
    r4VerdictOf(runs),
    r5VerdictOf(runs),
  ];
}

/** 两位小数：表格展示口径。 */
function num(value: number | null): string {
  return value === null ? "n/a" : value.toFixed(2);
}

function rate(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

function ciCell(ci: Interval | null): string {
  return ci === null ? "n/a" : `[${ci.low.toFixed(2)}, ${ci.high.toFixed(2)}]`;
}

function statsTableOf(current: FormatStats, html: FormatStats): string {
  const header =
    "| 臂 | 轮数 | 盲评 | judgeFailed | factual | coverage | supported | readability | richness | 胜 | 平 | 负 | 硬闸失败 | 格式合法率 | 幻觉率 | 引用覆盖率 | claimAccuracy | diagramAccuracy |";
  const divider =
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";
  const rows = [current, html].map((stats) =>
    [
      stats.format,
      String(stats.turns),
      String(stats.judged),
      String(stats.judgeFailures),
      num(stats.factual),
      num(stats.coverage),
      num(stats.supported),
      num(stats.readability),
      num(stats.richness),
      String(stats.win),
      String(stats.tie),
      String(stats.loss),
      String(stats.hardGateFailures),
      rate(stats.formatValidRate),
      rate(stats.hallucinationRate),
      rate(stats.citationCoverage),
      stats.claimAccuracy === null
        ? "n/a"
        : `${rate(stats.claimAccuracy)}（${stats.claimSupported}/${stats.claimTotal}）`,
      stats.diagramAccuracy === null
        ? "n/a"
        : `${rate(stats.diagramAccuracy)}（${stats.diagramSupported}/${stats.diagramTotal}）`,
    ].join(" | "),
  );

  return [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n");
}

function proxyTableOf(current: FormatStats, html: FormatStats): string {
  const header = "| 臂 | visualBlocks/轮 | 首句结论率 | 平均段落字数 | 总字数 |";
  const divider = "| --- | --- | --- | --- | --- |";
  const rows = [current, html].map((stats) =>
    [
      stats.format,
      num(stats.visualBlocks),
      rate(stats.conclusionFirstRate),
      num(stats.avgParagraphChars),
      num(stats.totalChars),
    ].join(" | "),
  );

  return [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n");
}

function interactionTableOf(current: FormatStats, html: FormatStats): string {
  const header =
    "| 臂 | interactiveCount/轮 | animationCount/轮 | textShare 均值 | 文字占比达标轮数 |";
  const divider = "| --- | --- | --- | --- | --- |";
  const rows = [current, html].map((stats) =>
    [
      stats.format,
      num(stats.interactiveCount),
      num(stats.animationCount),
      rate(stats.textShare),
      `${String(stats.textShareOkTurns)}/${String(stats.turns)}`,
    ].join(" | "),
  );

  return [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n");
}

function timingTableOf(runs: FormatRuns, current: FormatStats, html: FormatStats): string {
  const total = timingSummaryOf(runs, "totalMs");
  const firstByte = timingSummaryOf(runs, "firstByteMs");
  const render = timingSummaryOf(runs, "renderMs");
  const header =
    "| 臂 | totalMs p50 | totalMs p90 | totalMs 均值 | 首包 p50 | 首包 p90 | 首包均值 | renderMs p50 | renderMs p90 | renderMs 均值 | promptTokens/轮 | completionTokens/轮 | reasoningTokens/轮 | 计费 token/回答（prompt+completion） |";
  const divider =
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";
  const rows = [current, html].map((stats) =>
    [
      stats.format,
      num(stats.duration.p50),
      num(stats.duration.p90),
      num(stats.duration.mean),
      num(stats.firstByte.p50),
      num(stats.firstByte.p90),
      num(stats.firstByte.mean),
      num(stats.render.p50),
      num(stats.render.p90),
      num(stats.render.mean),
      num(stats.promptTokens),
      num(stats.completionTokens),
      num(stats.reasoningTokens),
      num(stats.totalTokens),
    ].join(" | "),
  );
  const diffLine = (name: string, summary: PairedSummary): string =>
    `- ${name} 配对差（html − current）：均值 ${num(summary.diffMean)}（95% CI ${ciCell(summary.diffMeanCi)}），p50 ${num(summary.diffP50)}（95% CI ${ciCell(summary.diffP50Ci)}），n=${String(summary.count)}`;

  return [
    [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n"),
    "",
    diffLine("totalMs", total),
    diffLine("首包", firstByte),
    diffLine("renderMs", render),
  ].join("\n");
}

function densitySectionOf(runs: FormatRuns, current: FormatStats, html: FormatStats): string {
  const perSec = metricSummaryOf(runs, (turn) => turn.knowledgePerSec);
  const perKTok = metricSummaryOf(runs, (turn) => turn.knowledgePerKTok);
  const firstScreen = metricSummaryOf(runs, (turn) => turn.firstScreenMs);
  const header =
    "| 臂 | supportedClaims/轮 | totalMs p50 | knowledgePerSec 均值 | knowledgePerSec p50 | knowledgePerKTok 均值 | knowledgePerKTok p50 | 首屏（首包+renderMs）p50 | 首屏均值 |";
  const divider = "| --- | --- | --- | --- | --- | --- | --- | --- | --- |";
  const rows = [current, html].map((stats) =>
    [
      stats.format,
      num(stats.supportedClaims),
      num(stats.duration.p50),
      num(stats.knowledgePerSec.mean),
      num(stats.knowledgePerSec.p50),
      num(stats.knowledgePerKTok.mean),
      num(stats.knowledgePerKTok.p50),
      num(stats.firstScreen.p50),
      num(stats.firstScreen.mean),
    ].join(" | "),
  );
  const diffLine = (name: string, summary: PairedSummary): string =>
    `- ${name} 配对差（html − current）：均值 ${num(summary.diffMean)}（95% CI ${ciCell(summary.diffMeanCi)}），p50 ${num(summary.diffP50)}（95% CI ${ciCell(summary.diffP50Ci)}），n=${String(summary.count)}`;

  return [
    "## 单位时间有效知识密度",
    "",
    [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n"),
    "",
    diffLine("knowledgePerSec", perSec),
    diffLine("knowledgePerKTok", perKTok),
    diffLine("首屏", firstScreen),
    "",
    "口径：supportedClaims = 该轮声明核验判 supported 的条数；knowledgePerSec = supportedClaims / (totalMs / 1000)；knowledgePerKTok = supportedClaims / ((promptTokens + completionTokens) / 1000)。",
    "只报原始 supportedClaims、totalMs 与比值，不加未经验证的交互权重。",
    "renderMs 用真实 headless Chrome 渲染测得：从发起渲染（含导航、CDP 往返与 html 臂 iframe target attach）到首屏可绘制（两帧 rAF）；首屏时刻 = 首包 + renderMs（任一项缺失记 n/a）。",
  ].join("\n");
}

function memorySectionOf(runs: FormatRuns, current: FormatStats, html: FormatStats): string {
  const expects = metricSummaryOf(runs, (turn) => turn.expectsHitRate);
  const recall = metricSummaryOf(runs, (turn) => turn.immediateRecall);
  const header =
    "| 臂 | expectsHitRate 均值 | expectsHitRate p50 | immediateRecall 均值 | immediateRecall p50 |";
  const divider = "| --- | --- | --- | --- | --- |";
  const rows = [current, html].map((stats) =>
    [
      stats.format,
      num(stats.expectsHitRate.mean),
      num(stats.expectsHitRate.p50),
      num(stats.immediateRecall.mean),
      num(stats.immediateRecall.p50),
    ].join(" | "),
  );
  const diffLine = (name: string, summary: PairedSummary): string =>
    `- ${name} 配对差（html − current）：均值 ${num(summary.diffMean)}（95% CI ${ciCell(summary.diffMeanCi)}），p50 ${num(summary.diffP50)}（95% CI ${ciCell(summary.diffP50Ci)}），n=${String(summary.count)}`;

  return [
    "## 记忆代理（代理，不是长期记忆）",
    "",
    [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n"),
    "",
    diffLine("expectsHitRate", expects),
    diffLine("immediateRecall", recall),
    "",
    "ExpectsHitRate = 归一化子串命中题单 expects 的比例（对渲染后可见文本机械匹配，不经 LLM）。",
    "immediateRecall 两段调用：① 只读渲染后可见文本 + 结构摘要整理 ≤6 条关键点；② 只看原问题与关键点对照 expects 判命中数 / 期望数。",
    "这只是代理指标，不是人类长期记忆实验；真实记忆需要用户实验（本单不做）。",
  ].join("\n");
}

function kappaLineOf(runs: FormatRuns): string {
  const pairs = [runs.current, runs.html].flatMap((file) =>
    file.runs.flatMap((turn) =>
      turn.claims.flatMap((claim) =>
        claim.humanVerdict === undefined
          ? []
          : [{ human: claim.humanVerdict, judge: claim.verdict }],
      ),
    ),
  );
  const kappa = cohenKappaOf(pairs);

  return kappa === null
    ? "人工复核 κ：n/a（未做 20% 抽样人工标注；落盘字段 `claim.humanVerdict` 补上后重算）"
    : `人工复核 κ：${kappa.toFixed(3)}（n=${String(pairs.length)}，抽 20% 声明对照）`;
}

function verdictLinesOf(conclusions: readonly RubricVerdict[]): string[] {
  return conclusions.map((verdict) => `- ${verdict.rubric} ${verdict.verdict}：${verdict.reason}`);
}

/** 报告全文：表 + 客观代理 + 耗时成本 + 三条判定 + 口径（spec 验收 2 要求的所有数）。 */
export function reportOfFormatAb(runs: FormatRuns): string {
  const current = formatStatsOf(runs.current);
  const html = formatStatsOf(runs.html);
  const conclusions = runs.current.conclusions ?? conclusionsOf(runs);
  const win = winDiffOf(runs.current);
  const winHtml = wilsonCi(win.wins, html.judged);
  const winCurrent = wilsonCi(current.win, current.judged);
  const tieRate = html.judged === 0 ? null : html.tie / html.judged;
  const readability = axisDiffCiOf(runs.current.pairs, "readability", runs.current.seed);
  const richness = axisDiffCiOf(runs.current.pairs, "richness", runs.current.seed);
  const factual = axisDiffCiOf(runs.current.pairs, "factual", runs.current.seed);
  const claim = claimDiffSummaryOf(runs);
  const blindInput = runs.current.blindInput;
  const blindLine =
    blindInput === "vision"
      ? "盲评输入：浏览器渲染后的可见文本 + 结构摘要 + 截图 PNG（端点视觉实测可用，走 vision）。"
      : blindInput === "visible-text"
        ? "盲评输入：浏览器渲染后的可见文本 + 结构摘要（端点视觉实测不可用，不传截图，走 visible-text）。"
        : "盲评输入：浏览器渲染后的可见文本 + 结构摘要（数据未记录视觉探测结果，按可见文本口径呈现）。";

  return [
    `# 排版约定对照（current vs html，计划 ${FORMAT_PLAN}）`,
    "",
    `随机种子 ${String(runs.current.seed)}，每臂 ${String(runs.current.repeats)} 轮/题，创建于 ${runs.current.createdAt}。`,
    blindLine,
    "",
    "## 渲染后盲评（五轴与硬闸）",
    "",
    statsTableOf(current, html),
    "",
    "## 客观代理（不经评委）",
    "",
    proxyTableOf(current, html),
    "",
    "代理口径：visualBlocks A = `tiers` / `steps` / `diagram` / `table` 块数，B = `section` / `table` / `figure` / `ul` / `ol` 元素数；",
    "conclusionFirst = 第一块是普通段落且 ≤200 字；段落字数与总字数把空白压成一个空格后按码点计。",
    "",
    "## 图文与交互",
    "",
    interactionTableOf(current, html),
    "",
    "口径：interactiveCount B = `<button>` / `<input>` / `<select>` 元素数 + 内联事件属性（`on…=`，如 `onclick`）数 + `.addEventListener(` 调用数，A 无脚本能力记 0；",
    "animationCount B = `@keyframes` + CSS `animation*:` / `transition*:` 声明出现次数，A 记 0；",
    "textShare = 可见文字字数 / (可见文字字数 + 100 × (visualBlocks + interactiveCount))，视觉块 / 交互控件各按 100 字正文等量估重，≤ 50% 记达标轮。",
    "",
    "## 耗时与成本",
    "",
    timingTableOf(runs, current, html),
    "",
    "成本按 token 数折算：每回答成本 = promptTokens + completionTokens（实际金额再乘各家单价）；",
    "`reasoningTokens` 已包含在 completionTokens 里（pi 用量契约），单独列出但不重复计入计费 token / 成本。",
    `current 每回答 ${num(current.totalTokens)} token，html ${num(html.totalTokens)} token，差 ${num(html.totalTokens - current.totalTokens)} token。`,
    "注：renderMs 用真实 headless Chrome 浏览器测得：从发起渲染（含导航、CDP 往返与 html 臂 iframe target attach）到首屏可绘制（两帧 rAF），已替掉旧的 SSR 近似。",
    "",
    densitySectionOf(runs, current, html),
    "",
    memorySectionOf(runs, current, html),
    "",
    "## R1 愿意阅读（渲染后盲评 engagement / richness）",
    "",
    `二选一胜率（含平局分母，n=${String(html.judged)}）：current ${current.win} 胜 / html ${html.win} 胜 / 平 ${String(html.tie)}（平局率 ${rate(tieRate)}）。`,
    `- current 胜率 ${rate(html.judged === 0 ? null : current.win / html.judged)}，Wilson 95% CI ${ciCell(winCurrent)}`,
    `- html 胜率 ${rate(html.judged === 0 ? null : html.win / html.judged)}，Wilson 95% CI ${ciCell(winHtml)}`,
    `- 胜率差（html − current）${win.diff.toFixed(3)}，bootstrap 95% CI ${ciCell(win.ci)}`,
    `- readability 均值差（html − current）${readability.diff.toFixed(2)}，95% CI ${ciCell(readability.ci)}`,
    `- richness 均值差（html − current）${richness.diff.toFixed(2)}，95% CI ${ciCell(richness.ci)}`,
    "",
    "## R3 知识表达准确性",
    "",
    `- 编造率（引用了不在本轮证据里的 id）：current ${rate(current.hallucinationRate)}，html ${rate(html.hallucinationRate)}（要求 0）`,
    `- 引用覆盖率（含引用句 / 全部句子）：current ${rate(current.citationCoverage)}，html ${rate(html.citationCoverage)}`,
    `- 格式合法率（不含模型错误轮）：current ${rate(current.formatValidRate)}，html ${rate(html.formatValidRate)}`,
    `- 硬闸失败轮数（幻觉或格式非法，不含模型错误轮）：current ${String(current.hardGateFailures)}/${String(current.nonErrorTurns)}（非错误轮；总 ${String(current.turns)}，错误 ${String(current.errors)}），html ${String(html.hardGateFailures)}/${String(html.nonErrorTurns)}（非错误轮；总 ${String(html.turns)}，错误 ${String(html.errors)}）`,
    `- factual 均值差（html − current）${factual.diff.toFixed(2)}，95% CI ${ciCell(factual.ci)}`,
    `- claimAccuracy：current ${rate(current.claimAccuracy)}（${String(current.claimSupported)}/${String(current.claimTotal)}），html ${rate(html.claimAccuracy)}（${String(html.claimSupported)}/${String(html.claimTotal)}）`,
    `- claimAccuracy 配对差（html − current）：${claim.diff === null ? "n/a" : claim.diff.toFixed(3)}，bootstrap 95% CI ${ciCell(claim.ci)}（n=${String(claim.n)}）`,
    `- diagramAccuracy（无图记 n/a，不混入均值）：current ${rate(current.diagramAccuracy)}（${String(current.diagramSupported)}/${String(current.diagramTotal)}），html ${rate(html.diagramAccuracy)}（${String(html.diagramSupported)}/${String(html.diagramTotal)}）`,
    `- ${kappaLineOf(runs)}`,
    "",
    "## 预注册判定",
    "",
    ...verdictLinesOf(conclusions),
    "",
    "## 口径",
    "",
    "- 盲评甲 / 乙随机（同一种子复现同一套顺序），材料不含臂名；五轴 1–5 分。",
    "- 盲评材料是浏览器渲染后的可见文本 + 结构摘要（+ 可行时截图），不喂 HTML 源码；截图与可见文本落同目录。",
    "- R1 判定需胜率差 CI 不跨 0 且 readability / richness 至少一轴均值差 ≥ 0.5。",
    "- R2 用 totalMs p50 差与 bootstrap 95% CI 报快了 / 慢了 X ms。",
    "- R3 需硬闸失败率不高于 current 且 claimAccuracy 差的 CI 下界 ≥ −2 个百分点。",
    "- R4 主判定看 knowledgePerSec 配对差（html − current）bootstrap 95% CI：全正 = 密度更高，全负 = 更低，跨 0 = 无差。",
    "- R5 记忆代理看 immediateRecall 与 expectsHitRate 配对差 CI；仅代理，不是人类长期记忆实验。",
    "- claimAccuracy 表内两臂准确率按「supported / 全部声明」汇总；配对差按每题每轮两臂都非空（非 n/a）的",
    "  逐轮 claimAccuracy 配对均值 + bootstrap 95% CI，两者分母不同。",
    "- 行为代理（首屏停留 / 滚动深度 / 复制率 / 继续追问率）未做：不接入真实聊天流，报告里明确记未做。",
  ].join("\n");
}
