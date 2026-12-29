/**
 * 首轮强制并行「书内检索 + 联网搜索」对照（spec 12-13T18-18）：题目、计划 `SAG-1`、轮数都相同，
 * 两臂只差首轮提示词末尾那一句——A 臂（`baseline`）不给，模型自己决定要不要联网；B 臂（`forced`）
 * 追加 {@link FORCED_SEARCH_TEXT}，要求在一个 codemode 脚本里 `Promise.all` 同时调两个工具。
 *
 * 为什么「首轮提示词」就是问题串的末尾：评测的每一轮都是新会话、`history` 恒空，
 * `promptTextOf(question, [])` 逐字返回问题。所以在评测侧拼这一句，与「loop 在首轮 prompt 末尾追加」
 * 对模型是同一串字节；生产 `agent-loop.ts` 一个字都不用动，也就不会带入新的行为。
 * 关掉开关时 {@link forcedSearchPromptOf} 逐字返回原问题（有用例咬住）。
 *
 * 采集在 `quality-ab.ts`（`--forced-search`）：真 pi 会话、检索、联网工具、盲评与溯源标注都在那边
 * 装配；本文件只要数据形状、甲乙顺序、采集流程与汇总。
 */
import { meanOf } from "./ab-report.ts";
import { percentDeltaOf } from "./codemode-mode.ts";
import type { Annotation, AnnotationInput, SentenceTally } from "./external-annotation.ts";
import {
  AXIS_GAP_THRESHOLD,
  type BlindBundle,
  type BundleSide,
  type CitationExcerpt,
  hardCheckOf,
  JUDGE_AXES,
  type JudgeAxis,
  type JudgeVerdict,
  type PairJudgement,
} from "./quality-blind.ts";
import type { EvalPlan, EvalQuestion } from "./retrieval-plan-report.ts";

/**
 * 强制并行的首轮追加指令（spec 12-13T18-18 范围 1）。
 *
 * 三件事都要说清：① 在一个脚本里并行调两个工具（codemode 是 `only` 模式，模型看不到直连入口，
 * 「并行」只能是同一脚本里的 `Promise.all`）；② 两边结果都要读；③ 回答里分清「书内证据」与
 * 「外部资料」——只加①②不加③，答案里就分不出哪句靠的是外部材料，采纳率与噪声都没法量。
 */
export const FORCED_SEARCH_TEXT =
  "本轮必须在一个 codemode 脚本里用 Promise.all 并行调用 tools.sag_search 与 tools.web_search，两边的结果都要读；作答时区分「书内证据」与「外部资料」，标明哪些结论来自外部资料。";

/** 对照的两臂，顺序即表格顺序。 */
export const SEARCH_ARMS = ["baseline", "forced"] as const;

/** 一条臂：`baseline` = 现状（模型自己决定是否联网），`forced` = 首轮强制并行。 */
export type SearchArm = (typeof SEARCH_ARMS)[number];

/** 两臂共用的检索计划：spec 建议 `SAG-1`，只允许一次 `sag_search`，两边跑法一致。 */
export const SEARCH_PLAN: EvalPlan = "SAG-1";

/** 落盘根目录：相对仓库根，已被 `.gitignore` 忽略。 */
export const SEARCH_REPORTS_ROOT = "reports/forced-search";

/**
 * 一轮真正送给模型的提问：开关关掉时逐字返回原问题（A 臂与现状一字不差）。
 *
 * 追加段接在问题末尾，与 `agent-loop.ts` 里 Search 关闭那句同一位置口径（前缀不动，
 * 缓存只丢末尾这一小段）。
 */
export function forcedSearchPromptOf(question: string, forced: boolean): string {
  return forced ? `${question}\n\n${FORCED_SEARCH_TEXT}` : question;
}

/** 盲代号：与盲评材料一致，只写「甲」「乙」。 */
export type ArmSide = "jia" | "yi";

/** 甲乙各是哪条臂。 */
export interface ArmOrder {
  readonly jia: SearchArm;
  readonly yi: SearchArm;
}

/** 一轮问答的原始产出：答案、证据、用量、耗时、联网工具调用与脚本形态。 */
export interface SearchTurnSample {
  readonly answer: string;
  readonly evidenceUnitIds: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalMs: number;
  /** 本轮 `web_search` 的调用次数（`tool` 步里数出来的真调用）。 */
  readonly webCalls: number;
  /** 本轮联网工具（`web_search` + `web_fetch`）的耗时合计。 */
  readonly webMs: number;
  /** 本轮模型发起 `codemode` 的次数。 */
  readonly codemodeCalls: number;
  /** 脚本里出现的 `tools.<name>`：每次出现记一条。 */
  readonly scriptToolNames: readonly string[];
  readonly error?: string;
}

/** 一次（题 × 臂 × 轮）的落盘记录。 */
export interface SearchTurn {
  readonly questionId: string;
  readonly arm: SearchArm;
  readonly round: number;
  readonly answer: string;
  readonly citedUnitIds: readonly string[];
  readonly evidenceUnitIds: readonly string[];
  readonly sentences: number;
  readonly hardCheckFailed: boolean;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalMs: number;
  readonly webCalls: number;
  readonly webMs: number;
  readonly codemodeCalls: number;
  readonly scriptToolNames: readonly string[];
  /** 溯源标注的句数分档；判废时没有这个键。 */
  readonly tally?: SentenceTally;
  readonly annotationError?: string;
  readonly error?: string;
}

/** 一次跨臂盲评的落盘记录。 */
export interface SearchPair {
  readonly questionId: string;
  readonly round: number;
  readonly jiaArm: SearchArm;
  readonly yiArm: SearchArm;
  readonly judgeFailed: boolean;
  readonly verdict: JudgeVerdict | null;
  readonly judgeError?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** 一份 `runs-<臂>.json`：该臂的逐轮记录 + 跨臂盲评结论（两份文件各存一份，便于单独读）。 */
export interface SearchRunsFile {
  readonly createdAt: string;
  readonly seed: number;
  readonly repeats: number;
  readonly plan: EvalPlan;
  readonly arm: SearchArm;
  readonly runs: readonly SearchTurn[];
  readonly pairs: readonly SearchPair[];
}

/** 一次对照的两份 runs。 */
export interface SearchRuns {
  readonly baseline: SearchRunsFile;
  readonly forced: SearchRunsFile;
}

/** FNV-1a：只用来把「种子 + 题号 + 轮次」搅开，不追求密码学强度。 */
function hashOf(text: string): number {
  let hash = 2_166_136_261;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }

  return hash >>> 0;
}

/**
 * 甲乙顺序：同一 `(seed, 题号, 轮次)` 永远给同一个顺序，种子落盘后可复现。
 * 顺序只决定先跑谁：不然后跑的那一侧恒吃热缓存，`totalMs` / `webMs` 不可横向比。
 */
export function armOrderOf(seed: number, questionId: string, round: number): ArmOrder {
  const mixed = hashOf(`${String(seed)}:${questionId}:${String(round)}`);

  return mixed % 2 === 0 ? { jia: "baseline", yi: "forced" } : { jia: "forced", yi: "baseline" };
}

/** 一次采集的全部注入点：测试整盒替掉，不碰库、不联网。 */
export interface SearchCollectDeps {
  readonly questions: readonly EvalQuestion[];
  readonly repeats: number;
  readonly seed: number;
  readonly createdAt: string;
  readonly runTurn: (input: {
    readonly question: EvalQuestion;
    readonly arm: SearchArm;
    readonly round: number;
  }) => Promise<SearchTurnSample>;
  readonly judge: (bundle: BlindBundle) => Promise<PairJudgement>;
  /** 溯源标注：与盲评分开一次调用（盲评看三轴，标注看句子来源）。`requestId` 只用于日志追链。 */
  readonly annotate: (input: AnnotationInput, requestId: string) => Promise<Annotation>;
  readonly excerptsOf: (citedIds: readonly string[]) => readonly CitationExcerpt[];
  readonly writeBundle: (name: string, text: string) => Promise<void>;
}

/** 一轮问答 → `runs` 里的一条 + 盲评材料的一侧。 */
async function recordArmTurn(
  deps: SearchCollectDeps,
  runs: SearchTurn[],
  question: EvalQuestion,
  arm: SearchArm,
  round: number,
): Promise<BundleSide> {
  const sample = await deps.runTurn({ question, arm, round });
  const check = hardCheckOf(sample.answer, sample.evidenceUnitIds);
  const citations = deps.excerptsOf(check.citedUnitIds);
  const annotated = await deps.annotate(
    {
      question: question.text,
      answer: sample.answer,
      citations,
    },
    `forced-search-annotate-${question.id}-${String(round)}`,
  );
  runs.push({
    questionId: question.id,
    arm,
    round,
    answer: sample.answer,
    citedUnitIds: check.citedUnitIds,
    evidenceUnitIds: sample.evidenceUnitIds,
    sentences: check.sentences,
    hardCheckFailed: !check.ok,
    promptTokens: sample.promptTokens,
    completionTokens: sample.completionTokens,
    totalMs: sample.totalMs,
    webCalls: sample.webCalls,
    webMs: sample.webMs,
    codemodeCalls: sample.codemodeCalls,
    scriptToolNames: sample.scriptToolNames,
    ...(annotated.tally === null ? {} : { tally: annotated.tally }),
    ...(annotated.error === undefined ? {} : { annotationError: annotated.error }),
    ...(sample.error === undefined ? {} : { error: sample.error }),
  });

  return { answer: sample.answer, citations };
}

/**
 * 逐题逐轮跑两臂：甲侧跑完立刻跑乙侧，同一题的两侧相邻，机器负载差异小一些；
 * 然后马上盲评并写材料。评判失败不中断，记 `judgeFailed` 留给汇总。
 */
export async function collectSearchOf(deps: SearchCollectDeps): Promise<SearchRuns> {
  // Stryker disable next-line ArrayDeclaration: 这个数组只按 `arm` 过滤后交出去，多塞的非对象元素一律被 filter 掉，等价
  const runs: SearchTurn[] = [];
  const pairs: SearchPair[] = [];
  for (const question of deps.questions) {
    for (let round = 1; round <= deps.repeats; round += 1) {
      const order = armOrderOf(deps.seed, question.id, round);
      const jia = await recordArmTurn(deps, runs, question, order.jia, round);
      const yi = await recordArmTurn(deps, runs, question, order.yi, round);
      const bundle: BlindBundle = {
        questionId: question.id,
        round,
        question: question.text,
        jia,
        yi,
      };
      await deps.writeBundle(
        `bundle-${question.id}-${String(round)}.json`,
        `${JSON.stringify(bundle, null, 2)}\n`,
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

  const fileOf = (arm: SearchArm): SearchRunsFile => ({
    createdAt: deps.createdAt,
    seed: deps.seed,
    repeats: deps.repeats,
    plan: SEARCH_PLAN,
    arm,
    runs: runs.filter((run) => run.arm === arm),
    pairs,
  });

  return { baseline: fileOf("baseline"), forced: fileOf("forced") };
}

/** 一条臂的汇总：三轴、硬闸、成本、联网调用与外部资料分档。 */
export interface ArmStats {
  readonly arm: SearchArm;
  readonly turns: number;
  readonly judged: number;
  readonly judgeFailures: number;
  readonly factual: number;
  readonly coverage: number;
  readonly supported: number;
  readonly hardCheckFailures: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly durationMs: number;
  /** 每轮 `web_search` 调用次数均值。 */
  readonly webCalls: number;
  /** 每轮联网工具耗时均值。 */
  readonly webMs: number;
  readonly codemodeCalls: number;
  /** 标注成功的轮数：采纳率与噪声的分母。 */
  readonly annotated: number;
  readonly judgeAnnotateFailures: number;
  /** 各轮分档句数之和：采纳率按句子加权，不是各轮采纳率的均值。 */
  readonly bookSentences: number;
  readonly externalSentences: number;
  readonly otherSentences: number;
  readonly noiseSentences: number;
  /** 外部资料采纳率：外部句 / 有分档的句；没有标注时 null。 */
  readonly adoption: number | null;
  /** 噪声率：噪声句 / 外部句；没有外部句时 null。 */
  readonly noise: number | null;
  readonly errors: number;
}

/** 对照结论：三轴差是否过阈值、成本与联网差、外部资料分档、建议。 */
export interface SearchComparison {
  readonly baseline: ArmStats;
  readonly forced: ArmStats;
  readonly axisGap: number;
  readonly significant: boolean;
  readonly conclusion: string;
  readonly recommendation: string;
  readonly table: string;
  readonly externalTable: string;
}

/** 一侧的三轴分数：按解盲映射取对应那一侧。 */
function scoresOf(verdict: JudgeVerdict, side: ArmSide): readonly number[] {
  const scores = side === "jia" ? verdict.jia : verdict.yi;

  return JUDGE_AXES.map((axis: JudgeAxis) => scores[axis]);
}

/** 句子分档求和：一条臂上所有标注成功的轮次。 */
function tallySumsOf(runs: readonly SearchTurn[]): {
  readonly book: number;
  readonly external: number;
  readonly other: number;
  readonly noise: number;
} {
  const sum = (pick: (tally: SentenceTally) => number): number =>
    runs.reduce((total, run) => total + (run.tally === undefined ? 0 : pick(run.tally)), 0);

  return {
    book: sum((tally) => tally.book),
    external: sum((tally) => tally.external),
    other: sum((tally) => tally.other),
    noise: sum((tally) => tally.noise),
  };
}

/** 一条臂的汇总：三轴只算有评委结论的轮次，成本与调用形态算全部轮次。 */
export function armStatsOf(file: SearchRunsFile): ArmStats {
  const judged = file.pairs.flatMap((pair) =>
    pair.judgeFailed || pair.verdict === null ? [] : [{ pair, verdict: pair.verdict }],
  );
  const sides = judged.map(({ pair, verdict }) =>
    // Stryker disable next-line StringLiteral: `ArmSide` 只有「甲」「乙」两值，scoresOf 对非 jia 一律取乙侧，"" 与 "yi" 等价
    scoresOf(verdict, pair.jiaArm === file.arm ? "jia" : "yi"),
  );
  const axis = (index: number): number => meanOf(sides.map((side) => side[index] as number));
  const annotated = file.runs.flatMap((run) => (run.tally === undefined ? [] : [run.tally]));
  const sums = tallySumsOf(file.runs);
  const labeled = sums.book + sums.external + sums.other;

  return {
    arm: file.arm,
    turns: file.runs.length,
    judged: judged.length,
    judgeFailures: file.pairs.filter((pair) => pair.judgeFailed).length,
    factual: axis(0),
    coverage: axis(1),
    supported: axis(2),
    hardCheckFailures: file.runs.filter((run) => run.hardCheckFailed).length,
    promptTokens: meanOf(file.runs.map((run) => run.promptTokens)),
    completionTokens: meanOf(file.runs.map((run) => run.completionTokens)),
    durationMs: meanOf(file.runs.map((run) => run.totalMs)),
    webCalls: meanOf(file.runs.map((run) => run.webCalls)),
    webMs: meanOf(file.runs.map((run) => run.webMs)),
    codemodeCalls: meanOf(file.runs.map((run) => run.codemodeCalls)),
    annotated: annotated.length,
    judgeAnnotateFailures: file.runs.filter((run) => run.annotationError !== undefined).length,
    bookSentences: sums.book,
    externalSentences: sums.external,
    otherSentences: sums.other,
    noiseSentences: sums.noise,
    adoption: labeled === 0 ? null : sums.external / labeled,
    noise: sums.external === 0 ? null : sums.noise / sums.external,
    errors: file.runs.filter((run) => run.error !== undefined).length,
  };
}

/** 两位小数：均值与差值的展示口径。 */
function num(value: number): string {
  return value.toFixed(2);
}

/** 比率格：null 打 `-`，其余按百分比。 */
function ratioCell(value: number | null): string {
  return value === null ? "-" : `${(value * 100).toFixed(1)}%`;
}

/** 跑出错的轮次逐条列出：错的一轮按「答案为空、三轴 1 分」进了均值，不写明就看不出来。 */
function erroredLinesOf(runs: SearchRuns): readonly string[] {
  const lines = [...runs.baseline.runs, ...runs.forced.runs]
    .filter((run) => run.error !== undefined)
    .map((run) => `- \`${run.arm}\` ${run.questionId}：${run.error ?? ""}`);

  return lines.length === 0 ? [] : ["跑出错的轮次（已计入上面两张表）：", "", ...lines, ""];
}

/** markdown 表一：质量与成本。 */
function tableOfArms(baseline: ArmStats, forced: ArmStats): string {
  const header =
    "| 臂 | 轮数 | 盲评 | factual | coverage | supported | 硬闸失败 | 报错轮 | promptTokens | completionTokens | durationMs | web_search/轮 | 联网耗时/轮 | codemode/轮 |";
  const divider =
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";

  const rows = [baseline, forced].map((stats) =>
    [
      stats.arm,
      String(stats.turns),
      String(stats.judged),
      num(stats.factual),
      num(stats.coverage),
      num(stats.supported),
      String(stats.hardCheckFailures),
      String(stats.errors),
      num(stats.promptTokens),
      num(stats.completionTokens),
      num(stats.durationMs),
      num(stats.webCalls),
      num(stats.webMs),
      num(stats.codemodeCalls),
    ].join(" | "),
  );

  return [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n");
}

/** markdown 表二：外部资料采纳率与噪声。 */
function tableOfExternal(baseline: ArmStats, forced: ArmStats): string {
  const header =
    "| 臂 | 标注轮数 | 书内句 | 外部句 | 无依据句 | 外部资料采纳率 | 噪声句 | 噪声率 | 判废标注 |";
  const divider = "| --- | --- | --- | --- | --- | --- | --- | --- | --- |";

  const rows = [baseline, forced].map((stats) =>
    [
      stats.arm,
      String(stats.annotated),
      String(stats.bookSentences),
      String(stats.externalSentences),
      String(stats.otherSentences),
      ratioCell(stats.adoption),
      String(stats.noiseSentences),
      ratioCell(stats.noise),
      String(stats.judgeAnnotateFailures),
    ].join(" | "),
  );

  return [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n");
}

/** 三轴上 forced 相对 baseline 的差：正数偏向强制并行。 */
function axisGapsOf(
  baseline: ArmStats,
  forced: ArmStats,
): readonly {
  readonly axis: JudgeAxis;
  readonly diff: number;
}[] {
  return JUDGE_AXES.map((axis) => ({ axis, diff: forced[axis] - baseline[axis] }));
}

/** 「显著」时按差距最大的轴定向；方向相反算平手（与 codemode 模式对照同口径）。 */
export function summarizeArms(runs: SearchRuns): SearchComparison {
  const baseline = armStatsOf(runs.baseline);
  const forced = armStatsOf(runs.forced);
  const axisGap = Math.max(
    Math.abs(forced.factual - baseline.factual),
    Math.abs(forced.coverage - baseline.coverage),
    Math.abs(forced.supported - baseline.supported),
  );
  const significant = axisGap >= AXIS_GAP_THRESHOLD;
  const costGap =
    `promptTokens ${percentDeltaOf(baseline.promptTokens, forced.promptTokens)}、` +
    `completionTokens ${percentDeltaOf(baseline.completionTokens, forced.completionTokens)}、` +
    `durationMs ${percentDeltaOf(baseline.durationMs, forced.durationMs)}、` +
    `web_search 调用 ${percentDeltaOf(baseline.webCalls, forced.webCalls)}` +
    `（forced 相对 baseline）`;
  const conclusion = significant
    ? `两臂质量差异显著：三轴均值最大差 ${num(axisGap)} ≥ ${String(AXIS_GAP_THRESHOLD)}。${costGap}。`
    : `两臂质量无显著差异：三轴均值最大差 ${num(axisGap)} < ${String(AXIS_GAP_THRESHOLD)}。${costGap}。`;

  return {
    baseline,
    forced,
    axisGap,
    significant,
    conclusion,
    recommendation: recommendationOf(baseline, forced, significant),
    table: tableOfArms(baseline, forced),
    externalTable: tableOfExternal(baseline, forced),
  };
}

/**
 * 建议：这一单问的是「要不要把强制并行改进生产」，所以不看「哪边分高一点」，只看三条：
 * 质量差过阈值且方向明确 → 按方向定；否则比硬闸失败；再否则默认不改（保留现状 baseline）。
 *
 * 与 codemode 模式对照的差别：那边要挑一个缺省模式，两边都得选一个；这里不改是合法答案。
 */
function recommendationOf(baseline: ArmStats, forced: ArmStats, significant: boolean): string {
  if (significant) {
    const gaps = axisGapsOf(baseline, forced);
    const maxGap = Math.max(...gaps.map((gap) => Math.abs(gap.diff)));
    const top = gaps.filter((gap) => Math.abs(gap.diff) === maxGap);
    const signs = new Set(top.map((gap) => Math.sign(gap.diff)));
    const axes = top.map((gap) => gap.axis).join("/");
    const scores = top
      .map((gap) => `${gap.axis} ${num(forced[gap.axis])} vs ${num(baseline[gap.axis])}`)
      .join("、");
    if (signs.size !== 1) {
      return `建议不改生产：质量差过 ${String(AXIS_GAP_THRESHOLD)} 阈值，但差距最大的 ${axes} 轴方向相反（${scores}），强制并行没有一致收益。`;
    }

    // Stryker disable next-line EqualityOperator, OptionalChaining: 能走到这里说明 top 非空且 |diff| ≥ 0.5，"≥ 0" 与 "> 0" 等价，top[0] 必存在
    const better = (top[0]?.diff ?? 0) > 0;
    if (!better) {
      return `建议不改生产：质量差过 ${String(AXIS_GAP_THRESHOLD)} 阈值，且差距最大的 ${axes} 轴是现状更高（${scores}）。`;
    }

    return `可以改成强制并行：质量差过 ${String(AXIS_GAP_THRESHOLD)} 阈值，差距最大的 ${axes} 轴是强制并行更高（${scores}）；仍需按上面两表的成本与噪声代价复核。`;
  }

  if (forced.hardCheckFailures !== baseline.hardCheckFailures) {
    const worse = forced.hardCheckFailures > baseline.hardCheckFailures;

    return worse
      ? `建议不改生产：质量无显著差异，强制并行的硬闸失败更多（${String(forced.hardCheckFailures)} vs ${String(baseline.hardCheckFailures)}）。`
      : `建议不改生产：质量无显著差异；强制并行硬闸失败更少（${String(forced.hardCheckFailures)} vs ${String(baseline.hardCheckFailures)}），但质量没有变好，不够抵外部资料与联网调用的代价。`;
  }

  return `建议不改生产：质量无显著差异，硬闸失败两边相同（${String(baseline.hardCheckFailures)}），强制并行只多花联网调用与外部噪声。`;
}

/**
 * 三种融合方式的代价（spec 12-13T18-18 范围 5）：**只讨论，不实装**。
 *
 * 写在报告里而不是只在 worklog 里，是因为下一张单要按这张表决策；写死的理由是这几种做法都还没
 * 被评测过，写进代码就等于先选了做法。
 */
const FUSION_DISCUSSION: readonly string[] = [
  "## 融合方式的代价（只讨论，未实装）",
  "",
  "前提：两边结果**不能混排**——书内命中的 unitId 是引用与硬闸的锚点，外部链接没有 unitId，混进同一个名次表会",
  "让「引用只能来自 sag_search」这条硬约束失效。三种做法的代价：",
  "",
  "- **不做融合**（书内为主，外部只作补充说明）：零新增排序逻辑、零新增失败模式；代价是外部资料只能整体贴在",
  "  答案末尾，模型得自己判断哪句可用，采纳率低；本轮 A 臂的采纳率就是它的上限参考。",
  "- **固定配额 8 条书内 + 3 条外部**：实现最小（两侧各自排序、各自截断，拼接进上下文），书内证据的绝对条数",
  "  不受外部结果影响，硬闸与引用链路保持不变；代价是配额写死，遇到「书里没有、全靠外部」的问题仍然浪费 8 个位置，",
  "  且两段内容在上下文里的相对权重由模型自己权衡，评测里要单独量「外部段落被引用的比例」才有说服力。",
  "- **RRF**（按名次倒数求和）：两侧名次不可直接比——书内分是评判器概率（0–1 的相似度语义），外部结果只有",
  "  `web_search` 的返回顺序，没有可比的分值，所以必须给来源权重（例如书内 1.0 / 外部 0.5），而权重只能靠",
  "  实验标定，标一次就是一轮 AB；此外 RRF 会把外部结果挤进书内名次表，`evidenceUnitIds` 之后的引用校验、",
  "  页码定位、硬闸都要跟着改，是本单之外的一条独立改动。",
  "",
  "结论：如果下一张单要做融合，先按「不做融合」上线（零逻辑、可回退），再用固定配额做一轮 AB；RRF 的收益",
  "取决于来源权重标定，代价最大，应排在最后。",
];

/** 报告全文：两张表 + 结论 + 建议 + 口径 + 融合方式讨论。 */
export function reportOfSearch(runs: SearchRuns): string {
  const report = summarizeArms(runs);

  return [
    `# 首轮强制并行「书内检索 + 联网搜索」对照（计划 ${SEARCH_PLAN}）`,
    "",
    `随机种子 ${String(runs.baseline.seed)}，每臂 ${String(runs.baseline.repeats)} 轮/题，创建于 ${runs.baseline.createdAt}。`,
    "",
    "A 臂 `baseline` = 现状（模型自己决定是否联网）；B 臂 `forced` = 首轮提示词末尾追加强制并行指令。",
    "",
    report.table,
    "",
    ...erroredLinesOf(runs),
    "外部资料（由溯源标注给出，与盲评分开一次调用）：",
    "",
    report.externalTable,
    "",
    `结论：${report.conclusion}`,
    report.recommendation,
    "",
    "口径：三轴由盲评给出（甲/乙 随机分配，材料不含臂名）；「无显著差异」= 三轴均值最大差 < 0.5；",
    "成本、延迟、联网调用都是每轮均值（含会话建立）；采纳率 = 外部句 /（书内句 + 外部句 + 无依据句），按句子加权；",
    "噪声率 = 噪声句 / 外部句，噪声 = 外部句里跑题或与书内结论冲突的句数。",
    "",
    ...FUSION_DISCUSSION,
  ].join("\n");
}
