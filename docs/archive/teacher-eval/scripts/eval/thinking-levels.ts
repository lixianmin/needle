/**
 * 思考档位对照（spec 12-13T18-18）：同一批题、同一计划（`SAG-1`）各跑一套问答，两臂只差
 * `thinkingLevel`；跨臂盲评（甲/乙随机，材料不含档位名）后出三轴均值、硬闸、成本与首包延迟。
 *
 * 采集在 `quality-ab.ts`（`--thinking`）：真 pi 会话、检索、盲评都在那边装配；本文件只要数据形状、
 * 盲评顺序、参数解析与汇总，单测直接喂合成数据。
 *
 * 「质量差是否过 0.5」沿用 `quality-blind.ts` 的口径：三轴均值最大差 ≥ `AXIS_GAP_THRESHOLD` 即显著。
 * 只在质量没有显著差异时才比成本（tokens）与延迟（`durationMs` / 首包）。
 */
import { meanOf } from "./ab-report.ts";
import { percentDeltaOf } from "./codemode-mode.ts";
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
 * 评测要跑的思考档位。pi 自己的档位表更宽（off/minimal/low/medium/high/xhigh/max），
 * 产品只有两档（`ChatThinking` = off/high）；`low` 只在这一轴的评测里用。
 */
export type EvalThinking = "off" | "low" | "high";

/** 认得的档位，顺序即报错文案里的列举顺序。 */
export const THINKING_VALUES: readonly EvalThinking[] = ["off", "low", "high"];

/**
 * 两臂共用的检索计划：与 codemode 对照同一口径（`SAG-1`），两边跑法一致。
 */
export const THINKING_PLAN: EvalPlan = "SAG-1";

/** 跨臂盲评只有甲/乙两格，所以一次只能比两档。 */
export const THINKING_ARMS = 2;

/** `--thinking` 的取值收集：重复写与逗号分隔都认，去重保序。 */
function rawThinkingArgsOf(argv: readonly string[]): string[] {
  const raws: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--thinking") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`--thinking 要给档位：${THINKING_VALUES.join(" / ")}`);
      }

      raws.push(...value.split(","));
      index += 1;
      continue;
    }

    if (arg.startsWith("--thinking=")) {
      raws.push(...arg.slice("--thinking=".length).split(","));
    }
  }

  return raws;
}

/**
 * `--thinking off,low` / `--thinking=off --thinking=low` → 两个档位；不写就是不换这条轴（返回空）。
 *
 * 只收两档：盲评材料只有甲/乙两格，三臂没法一次判。写坏不静默退回缺省——静默退回等于
 * 两边跑成同一档，白花一轮问答的钱。
 */
export function parseThinkingLevels(argv: readonly string[]): readonly EvalThinking[] {
  const levels: EvalThinking[] = [];
  for (const raw of rawThinkingArgsOf(argv)) {
    const value = raw.trim();
    if (value === "") {
      throw new Error(`--thinking 有空的档位，只认 ${THINKING_VALUES.join(" / ")}`);
    }

    if (!THINKING_VALUES.includes(value as EvalThinking)) {
      throw new Error(
        `--thinking 只认 ${THINKING_VALUES.join(" / ")}，收到 ${JSON.stringify(value)}`,
      );
    }

    const level = value as EvalThinking;
    if (!levels.includes(level)) {
      levels.push(level);
    }
  }

  if (levels.length === 0) {
    return levels;
  }

  if (levels.length !== THINKING_ARMS) {
    throw new Error(
      `--thinking 要给 ${String(THINKING_ARMS)} 个档位（跨臂盲评只有甲/乙），收到 ${levels.join(" + ")}`,
    );
  }

  return levels;
}

/** 盲代号：与盲评材料一致，只写「甲」「乙」。 */
export type ThinkingSide = "jia" | "yi";

/** 甲乙各是哪个档位。 */
export interface ThinkingOrder {
  readonly jia: EvalThinking;
  readonly yi: EvalThinking;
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
 * 甲乙顺序：同一 `(seed, 题号, 轮次, 两臂)` 永远给同一个顺序，种子落盘后可复现。
 * 顺序只决定先跑谁：不然后跑的那一侧恒吃热缓存，`totalMs` 不可横向比。
 */
export function thinkingOrderOf(
  seed: number,
  questionId: string,
  round: number,
  levels: readonly EvalThinking[],
): ThinkingOrder {
  // Stryker disable next-line StringLiteral: 两臂由 parseThinkingLevels 保证长度为 2，缺位不可能出现
  const [first, second] = [levels[0] ?? "off", levels[1] ?? "low"];
  const mixed = hashOf(`${String(seed)}:${questionId}:${String(round)}:${first}:${second}`);

  return mixed % 2 === 0 ? { jia: first, yi: second } : { jia: second, yi: first };
}

/** 一轮问答的原始产出：答案、证据、用量、耗时与首包延迟。 */
export interface ThinkingTurnSample {
  readonly answer: string;
  readonly evidenceUnitIds: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
  readonly totalMs: number;
  /**
   * 首包延迟：本轮开始（含会话建立）到首个助手 `message_start` 的毫秒数。
   *
   * pi 在响应流的 `start` 事件（HTTP 响应头到达、首个增量之前）发出它；真正的首个正文 token
   * 还要再晚一个增量，`LoopSession` 只映射 `message_start` / `message_end`，拿不到更细的。
   * 整轮没起来（会话建不起来 / 模型报错）就是 null：拿不到，不拿 0 冒充。
   */
  readonly firstByteMs: number | null;
  readonly error?: string;
}

/** 一次（题 × 档位 × 轮）的落盘记录。 */
export interface ThinkingTurn {
  readonly questionId: string;
  readonly thinking: EvalThinking;
  readonly round: number;
  readonly answer: string;
  readonly citedUnitIds: readonly string[];
  readonly evidenceUnitIds: readonly string[];
  readonly hardCheckFailed: boolean;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
  readonly totalMs: number;
  readonly firstByteMs: number | null;
  readonly error?: string;
}

/** 一次跨档位盲评的落盘记录。 */
export interface ThinkingPair {
  readonly questionId: string;
  readonly round: number;
  readonly jiaThinking: EvalThinking;
  readonly yiThinking: EvalThinking;
  readonly judgeFailed: boolean;
  readonly verdict: JudgeVerdict | null;
  readonly judgeError?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** 一份 `runs-<档位>.json`：该档位的逐轮记录 + 跨档位盲评结论（两份文件各存一份，便于单独读）。 */
export interface ThinkingRunsFile {
  readonly createdAt: string;
  readonly seed: number;
  readonly repeats: number;
  readonly plan: EvalPlan;
  readonly thinking: EvalThinking;
  readonly runs: readonly ThinkingTurn[];
  readonly pairs: readonly ThinkingPair[];
}

/** 一次对照的两份 runs：`left` 是 `--thinking` 的第一个档位，`right` 是第二个。 */
export interface ThinkingRuns {
  readonly left: ThinkingRunsFile;
  readonly right: ThinkingRunsFile;
}

/** 一次采集的全部注入点：测试整盒替掉，不碰库、不联网。 */
export interface ThinkingCollectDeps {
  readonly questions: readonly EvalQuestion[];
  readonly levels: readonly EvalThinking[];
  readonly repeats: number;
  readonly seed: number;
  readonly createdAt: string;
  readonly runTurn: (input: {
    readonly question: EvalQuestion;
    readonly thinking: EvalThinking;
    readonly round: number;
  }) => Promise<ThinkingTurnSample>;
  readonly judge: (bundle: BlindBundle) => Promise<PairJudgement>;
  readonly excerptsOf: (citedIds: readonly string[]) => readonly CitationExcerpt[];
  readonly writeBundle: (name: string, text: string) => Promise<void>;
}

/** 一轮问答 → `runs` 里的一条 + 盲评材料的一侧。 */
async function recordThinkingTurn(
  deps: ThinkingCollectDeps,
  runs: ThinkingTurn[],
  question: EvalQuestion,
  thinking: EvalThinking,
  round: number,
): Promise<BundleSide> {
  const sample = await deps.runTurn({ question, thinking, round });
  const check = hardCheckOf(sample.answer, sample.evidenceUnitIds);
  runs.push({
    questionId: question.id,
    thinking,
    round,
    answer: sample.answer,
    citedUnitIds: check.citedUnitIds,
    evidenceUnitIds: sample.evidenceUnitIds,
    hardCheckFailed: !check.ok,
    promptTokens: sample.promptTokens,
    completionTokens: sample.completionTokens,
    reasoningTokens: sample.reasoningTokens,
    totalMs: sample.totalMs,
    firstByteMs: sample.firstByteMs,
    ...(sample.error === undefined ? {} : { error: sample.error }),
  });

  return { answer: sample.answer, citations: deps.excerptsOf(check.citedUnitIds) };
}

/**
 * 逐题逐轮跑两档：甲侧跑完立刻跑乙侧（同一题相邻，机器负载差异小一些），然后立刻盲评并写材料。
 * 评判失败不中断，记 `judgeFailed` 留给汇总。
 */
export async function collectThinkingsOf(deps: ThinkingCollectDeps): Promise<ThinkingRuns> {
  // Stryker disable next-line ArrayDeclaration: 这个数组只按 `thinking` 过滤后交出去，多塞的非对象元素一律被 filter 掉，等价
  const runs: ThinkingTurn[] = [];
  const pairs: ThinkingPair[] = [];
  for (const question of deps.questions) {
    for (let round = 1; round <= deps.repeats; round += 1) {
      const order = thinkingOrderOf(deps.seed, question.id, round, deps.levels);
      const jia = await recordThinkingTurn(deps, runs, question, order.jia, round);
      const yi = await recordThinkingTurn(deps, runs, question, order.yi, round);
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
        jiaThinking: order.jia,
        yiThinking: order.yi,
        judgeFailed: judged.verdict === null,
        verdict: judged.verdict,
        ...(judged.error === undefined ? {} : { judgeError: judged.error }),
        promptTokens: judged.promptTokens,
        completionTokens: judged.completionTokens,
      });
    }
  }

  const fileOf = (thinking: EvalThinking): ThinkingRunsFile => ({
    createdAt: deps.createdAt,
    seed: deps.seed,
    repeats: deps.repeats,
    plan: THINKING_PLAN,
    thinking,
    runs: runs.filter((run) => run.thinking === thinking),
    pairs,
  });

  // Stryker disable next-line StringLiteral: 两臂由 parseThinkingLevels 保证长度为 2，缺位不可能出现
  const [first, second] = [deps.levels[0] ?? "off", deps.levels[1] ?? "low"];

  return { left: fileOf(first), right: fileOf(second) };
}

/** 一个档位的汇总：三轴均值、胜负平、硬闸失败、成本与首包延迟。 */
export interface ThinkingStats {
  readonly thinking: EvalThinking;
  readonly turns: number;
  readonly judged: number;
  readonly judgeFailures: number;
  readonly factual: number;
  readonly coverage: number;
  readonly supported: number;
  readonly win: number;
  readonly tie: number;
  readonly loss: number;
  readonly hardCheckFailures: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
  readonly durationMs: number;
  /** 首包延迟均值：只算拿得到的轮次。 */
  readonly firstByteMs: number;
  /** 拿不到首包的轮数（会话没起来 / 报错）：`firstByteMs` 不含它们。 */
  readonly firstByteMissing: number;
  readonly errors: number;
}

/** 对照结论：三轴差是否过阈值、成本与延迟差、推荐哪个做缺省。 */
export interface ThinkingComparison {
  readonly left: ThinkingStats;
  readonly right: ThinkingStats;
  readonly axisGap: number;
  readonly significant: boolean;
  readonly conclusion: string;
  readonly recommendation: string;
  readonly table: string;
}

/** 一侧的三轴分数：按解盲映射取档位对应的那一侧。 */
function scoresOf(verdict: JudgeVerdict, side: ThinkingSide): readonly number[] {
  const scores = side === "jia" ? verdict.jia : verdict.yi;

  return JUDGE_AXES.map((axis: JudgeAxis) => scores[axis]);
}

/** 一个档位的汇总：三轴与胜负只算有评委结论的轮次，成本与延迟算全部轮次。 */
export function thinkingStatsOf(file: ThinkingRunsFile): ThinkingStats {
  const judged = file.pairs.flatMap((pair) =>
    pair.judgeFailed || pair.verdict === null ? [] : [{ pair, verdict: pair.verdict }],
  );
  const mine = judged.flatMap(({ pair, verdict }) => {
    // Stryker disable next-line StringLiteral: `ThinkingSide` 只有「甲」「乙」两值，非 jia 一律取乙侧，"" 与 "yi" 等价
    const side: ThinkingSide = pair.jiaThinking === file.thinking ? "jia" : "yi";

    return [{ side, verdict }];
  });
  const sides = mine.map(({ side, verdict }) => scoresOf(verdict, side));
  const axis = (index: number): number => meanOf(sides.map((side) => side[index] as number));
  const firstBytes = file.runs.flatMap((run) =>
    run.firstByteMs === null ? [] : [run.firstByteMs],
  );

  return {
    thinking: file.thinking,
    turns: file.runs.length,
    judged: mine.length,
    judgeFailures: file.pairs.filter((pair) => pair.judgeFailed).length,
    factual: axis(0),
    coverage: axis(1),
    supported: axis(2),
    win: mine.filter(({ side, verdict }) => verdict.winner === side).length,
    tie: mine.filter(({ verdict }) => verdict.winner === "tie").length,
    loss: mine.filter(({ side, verdict }) => verdict.winner !== "tie" && verdict.winner !== side)
      .length,
    hardCheckFailures: file.runs.filter((run) => run.hardCheckFailed).length,
    promptTokens: meanOf(file.runs.map((run) => run.promptTokens)),
    completionTokens: meanOf(file.runs.map((run) => run.completionTokens)),
    reasoningTokens: meanOf(file.runs.map((run) => run.reasoningTokens)),
    durationMs: meanOf(file.runs.map((run) => run.totalMs)),
    firstByteMs: meanOf(firstBytes),
    firstByteMissing: file.runs.length - firstBytes.length,
    errors: file.runs.filter((run) => run.error !== undefined).length,
  };
}

/** 两位小数：均值与差值的展示口径。 */
function num(value: number): string {
  return value.toFixed(2);
}

/** 首包那一格：拿不到就明说拿不到（`-`），并给出缺了几轮。 */
function firstByteCell(stats: ThinkingStats): string {
  if (stats.firstByteMissing === stats.turns) {
    return "-（拿不到）";
  }

  return `${num(stats.firstByteMs)}（缺 ${String(stats.firstByteMissing)} 轮）`;
}

/** markdown 表：两个档位各一行。 */
function tableOfThinkings(left: ThinkingStats, right: ThinkingStats): string {
  const header =
    "| 档位 | 轮数 | 盲评 | factual | coverage | supported | 胜 | 平 | 负 | 硬闸失败 | promptTokens | completionTokens | reasoningTokens | durationMs | 首包 ms |";
  const divider =
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";

  const rows = [left, right].map((stats) =>
    [
      stats.thinking,
      String(stats.turns),
      String(stats.judged),
      num(stats.factual),
      num(stats.coverage),
      num(stats.supported),
      String(stats.win),
      String(stats.tie),
      String(stats.loss),
      String(stats.hardCheckFailures),
      num(stats.promptTokens),
      num(stats.completionTokens),
      num(stats.reasoningTokens),
      num(stats.durationMs),
      firstByteCell(stats),
    ].join(" | "),
  );

  return [header, divider, ...rows.map((row) => `| ${row} |`)].join("\n");
}

/** 三轴上 right 相对 left 的差：正数偏向 right。 */
interface AxisGap {
  readonly axis: JudgeAxis;
  readonly diff: number;
  readonly left: number;
  readonly right: number;
}

/** 三轴的差值，顺序与 `JUDGE_AXES` 一致。 */
function axisGapsOf(left: ThinkingStats, right: ThinkingStats): readonly AxisGap[] {
  return JUDGE_AXES.map((axis) => ({
    axis,
    diff: right[axis] - left[axis],
    left: left[axis],
    right: right[axis],
  }));
}

/**
 * 质量显著时选哪边：按差距最大的轴定向。最大差距出现在方向相反的多个轴上
 * （如 left (5,5,0) / right (0,5,5)）就算平手，保留第一臂。
 */
function decisiveOf(
  left: ThinkingStats,
  right: ThinkingStats,
): { readonly thinking: EvalThinking; readonly reason: string } {
  const gaps = axisGapsOf(left, right);
  const maxGap = Math.max(...gaps.map((gap) => Math.abs(gap.diff)));
  const top = gaps.filter((gap) => Math.abs(gap.diff) === maxGap);
  const axes = top.map((gap) => gap.axis).join("/");
  const scores = top.map((gap) => `${gap.axis} ${num(gap.left)} vs ${num(gap.right)}`).join("、");
  const signs = new Set(top.map((gap) => Math.sign(gap.diff)));
  if (signs.size !== 1) {
    return {
      thinking: left.thinking,
      reason: `质量差过 ${String(AXIS_GAP_THRESHOLD)} 阈值，但差距最大的 ${axes} 轴方向相反（${scores}），保留 ${left.thinking}`,
    };
  }

  // Stryker disable next-line EqualityOperator, OptionalChaining: 能走到这里说明 top 非空且 |diff| ≥ 0.5，"≥ 0" 与 "> 0" 等价，top[0] 必存在
  const thinking: EvalThinking = (top[0]?.diff ?? 0) > 0 ? right.thinking : left.thinking;

  return {
    thinking,
    reason: `质量差过 ${String(AXIS_GAP_THRESHOLD)} 阈值，选差距最大的 ${axes} 轴更高的 ${thinking}（${scores}）`,
  };
}

/**
 * 成本口径：`prompt_tokens + completion_tokens`，**不另加 `reasoning_tokens`**。
 *
 * pi 的用量契约：`reasoning` 已经包含在 `output` 里（`docs/message-types.md`：“When present,
 * `reasoning` is already included in `output`; do not add it again”），而 `agent-loop` 的
 * `usageOf` 把 `output` 映射成 `completion_tokens`、`reasoning` 映射成 `reasoning_tokens`。
 * 再加一次就把思考臂算了两遍，成本判据系统性偏向不思考的一侧。
 */
function tokensOf(stats: ThinkingStats): number {
  return stats.promptTokens + stats.completionTokens;
}

/**
 * 推荐做缺省的档位：质量差 ≥ 0.5 就按差距最大的轴定向；否则先看硬闸失败（它相当于这一轮
 * 不算分），再选更省 token 的，token 打平再选更快的。`reason` 写清依据，供报告与结论段引用。
 */
function recommendationOf(
  left: ThinkingStats,
  right: ThinkingStats,
  significant: boolean,
): { readonly thinking: EvalThinking; readonly reason: string } {
  if (significant) {
    return decisiveOf(left, right);
  }

  if (left.hardCheckFailures !== right.hardCheckFailures) {
    const thinking: EvalThinking =
      // Stryker disable next-line EqualityOperator: 两侧相等已被上游 !== 排除，"<=" 与 "<" 等价（同行 ">=" 一并豁免）
      left.hardCheckFailures < right.hardCheckFailures ? left.thinking : right.thinking;

    return {
      thinking,
      reason: `质量无显著差异，选硬闸失败更少的 ${thinking}（${String(left.hardCheckFailures)} vs ${String(right.hardCheckFailures)}）`,
    };
  }

  if (tokensOf(left) !== tokensOf(right)) {
    // Stryker disable next-line EqualityOperator: 两侧相等已被上游 !== 排除，"<=" 与 "<" 等价（同行 ">=" 一并豁免）
    const thinking: EvalThinking =
      tokensOf(left) < tokensOf(right) ? left.thinking : right.thinking;

    return {
      thinking,
      reason: `质量无显著差异，选成本更低的 ${thinking}（prompt+completion tokens；reasoning 已含在 completion 里，不另计）`,
    };
  }

  const thinking: EvalThinking =
    left.durationMs <= right.durationMs ? left.thinking : right.thinking;

  return { thinking, reason: `质量与成本都接近，选延迟更低的 ${thinking}` };
}

/** 解盲与汇总：三轴均值、胜负平、硬闸失败、成本、首包延迟、结论与推荐。 */
export function summarizeThinkings(runs: ThinkingRuns): ThinkingComparison {
  const left = thinkingStatsOf(runs.left);
  const right = thinkingStatsOf(runs.right);
  const axisGap = Math.max(
    Math.abs(right.factual - left.factual),
    Math.abs(right.coverage - left.coverage),
    Math.abs(right.supported - left.supported),
  );
  const significant = axisGap >= AXIS_GAP_THRESHOLD;
  const relative = `${right.thinking} 相对 ${left.thinking}`;
  // reasoning 常常一侧为 0（`off` 就是不思考）：百分比要么无定义要么爆表，所以这一项给绝对值
  const costGap =
    `promptTokens ${percentDeltaOf(left.promptTokens, right.promptTokens)}、` +
    `completionTokens ${percentDeltaOf(left.completionTokens, right.completionTokens)}、` +
    `durationMs ${percentDeltaOf(left.durationMs, right.durationMs)}、` +
    `首包 ${percentDeltaOf(left.firstByteMs, right.firstByteMs)}（${relative}）；` +
    `reasoningTokens ${num(left.reasoningTokens)} → ${num(right.reasoningTokens)}`;
  const conclusion = significant
    ? `两档质量差异显著：三轴均值最大差 ${num(axisGap)} ≥ ${String(AXIS_GAP_THRESHOLD)}。${costGap}。`
    : `两档质量无显著差异：三轴均值最大差 ${num(axisGap)} < ${String(AXIS_GAP_THRESHOLD)}。${costGap}。`;
  const chosen = recommendationOf(left, right, significant);
  // 显著分支只看三轴，成本不进判据：报告里必须明说，否则「建议缺省用 X」会被读成算过账的结论
  const costNote = significant ? "（只按三轴阈值定向，未计代价；成本与延迟见上表）" : "";

  return {
    left,
    right,
    axisGap,
    significant,
    conclusion,
    recommendation: `建议缺省用 ${chosen.thinking}：${chosen.reason}。${costNote}`,
    table: tableOfThinkings(left, right),
  };
}

/** 报告全文：表 + 结论 + 推荐 + 口径。 */
export function reportOfThinkings(runs: ThinkingRuns): string {
  const report = summarizeThinkings(runs);

  return [
    `# 思考档位对照（${runs.left.thinking} vs ${runs.right.thinking}，计划 ${THINKING_PLAN}）`,
    "",
    `随机种子 ${String(runs.left.seed)}，每档 ${String(runs.left.repeats)} 轮/题，创建于 ${runs.left.createdAt}。`,
    "",
    report.table,
    "",
    `结论：${report.conclusion}`,
    report.recommendation,
    "",
    "口径：三轴由盲评给出（甲/乙 随机分配，材料不含档位名）；「无显著差异」= 三轴均值最大差 < 0.5；",
    "成本与延迟是每轮均值（含会话建立）；首包 = 本轮开始到首个助手 message_start（响应头到达、首个增量之前）。",
    "真正的首个正文 token 延迟拿不到：LoopSession 只映射 message_start / message_end，没有增量事件。",
    "`reasoning_tokens` 是会话各次模型调用 `usage.reasoning` 的和（已包含在 completion 里，只作观察字段，不进成本）；缺 usage 的轮次按 0 计。",
  ].join("\n");
}
