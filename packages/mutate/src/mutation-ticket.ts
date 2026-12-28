/**
 * 变异未过时「要写什么」的**纯渲染**（spec `11-24T11-04-mutation-auto-ticket`）：spec / tasks 的正文、
 * 台账的标题与正文、发给编排者的那一行、去重键。
 *
 * 这里一行副作用都没有：不读时钟、不碰磁盘、不发请求，所以每一处格式都能被用例逐字钉住。
 * 铸目录 / 写文件 / 建台账 / 通知在 `mutation-ticket-ports.ts`，装配见 `mutate-kick.ts`。
 */

import { createHash } from "node:crypto";

import { markerOf } from "./change-id.js";
import { DRYRUN_DISCIPLINE } from "./mutation-discipline.js";
import { type RoundFacts, scopeScoreText } from "./mutation-summary.js";
import type { SurvivedCounts, SurvivedLocations } from "./mutation-tally.js";
import type { ScopeScore } from "./run.js";
import { isoIn8Timezone } from "./time.js";

/** sha 只显示前 12 位：与摘要同一口径，够定位。 */
const SHA_HEAD = 12;

const VERDICT_TEXT = { passed: "通过", failed: "未过", error: "没跑成" } as const;

/** 新铸 tasks.md 只有一个任务组；通知里的 `taskRef` 用组号，`worker_start` 只收数字与点。 */
export const TICKET_TASK_REF = "1";

/** 落后交人的事实：连续几轮仍落后 main（`mainHead` 是 main 已经到的 sha）。 */
export interface TicketLag {
  readonly rounds: number;
  readonly mainHead: string;
}

/** 报告没给行号时的写法：不编位置。 */
const NO_POSITION = "报告未给位置";

/** digest 抽不出来时 tasks 首条要写的那一句（spec 需求 4：不许留空、不许抛）。 */
const DIGEST_UNAVAILABLE = "digest 不可用";

/**
 * 台账标签（spec 需求 1）：两类都挂在 `mutation` 下，再按类别分 `dryrun` / `survivors`。
 * 两个词都取自既有条目标题里的说法（「没跑成」= dry run，「存活」= survivors），不造新词。
 */
const TICKET_TAG = "mutation";

/**
 * 存活文件到这个数就把覆盖债升到 P1：
 * 1–2 个文件是一片断言漏了，跟下一轮顺手补；3 个起说明一整块区域没测到，拖下去只会继续烂。
 */
const SURVIVORS_P1_MIN = 3;

/** slug 里带多少位指纹（spec 需求 1 定 6 位）：足够把不同键分开，目录名也不会太长。 */
const SLUG_FINGERPRINT_HEAD = 6;

/**
 * 标题里嵌入的「没跑成」原因上限。
 *
 * 台账标题硬上限 200 字符（`core/ledger.ts` 的 `MAX_TITLE_CHARS`）：标题形状是「前缀 + 原因」，
 * 前缀「变异没跑成：」占 6 字，140 字还能装下一条绝对路径加原因。
 * 超出就截断并缀省略号；完整原因在 spec 正文（`scoreLine` 那一行）里，不丢。
 */
const ERROR_REASON_HEAD = 140;

/** 截断标记：一眼看出这句话没写完。 */
const ELLIPSIS = "…";

/** 渲染需要的全部事实：来自一轮摘要（`RoundFacts`），只取开单用到的那些。 */
export interface TicketFacts {
  readonly base: string | null;
  readonly head: string;
  readonly score: number | null;
  readonly breaking: number | null;
  /**
   * 每份配置自己的分数 / 门槛 / 退出码（单配置就一条）。
   *
   * 多配置时 `score` 是分桶相加的合并分、`breaking` 是 `null`：正文逐份印，不拿合并分对单份门槛。
   */
  readonly scopes?: readonly ScopeScore[];
  readonly survivedFiles: readonly string[];
  /** 存活文件的第一处行号；缺键 = 报告没给位置（渲染成「报告未给位置」）。 */
  readonly survivedLocations: SurvivedLocations;
  /** 每个文件的存活突变体条数：没它就写不出「该文件内 N 个突变体存活」。 */
  readonly survivedCounts: SurvivedCounts;
  /**
   * 只有 `NoCoverage` 突变体的文件集：零存活轮的去重种子（见 `fingerprintOf` 与 `dedupeKeyOf`）。
   * 活着的存活单不看它（存活单的键仍然是「文件 + 变体」）。
   */
  readonly noCoverageFiles: readonly string[];
  /**
   * 这一轮的**真实**结论（`RoundVerdict`）：不造假 verdict。
   *
   * `passed` 只会出现在落后单里（通过轮本身不开单）；需要「未过」口径的渲染都在 `lag` 分支之外。
   */
  readonly verdict: "passed" | "failed" | "error";
  /**
   * 落后交人：连续 {@link TicketLag.rounds} 轮仍落后 main。
   *
   * 有它时开的不是「未过」单，而是「续跑没收敛」单：去重键走独立前缀 `lag:`，
   * 结论行与任务行也换成「让看护者跟上 main」，不冒充成覆盖债。
   */
  readonly lag?: TicketLag;
  /** 没跑成的原因；跑了就是 `null`。 */
  readonly error: string | null;
  /** 没跑成的真因（`stryker.log` 抽出的 digest）；台账正文整段念，解析不出来就没有这个字段。 */
  readonly failureDigest?: string;
  readonly reportPath: string;
}

/**
 * 这一轮要不要开单、开单写什么。
 *
 * 不开单的两支都在这里判：**通过**（静默）与 **head 为空**（连 HEAD 都读不到，`base..head` 与目录名
 * 都没法挂靠——`mutation-survivors-` 这种半截 slug 与「（无） → 」这种半截 base..head 只会误导人）。
 * 装配段抛异常时也走同一个判据（{@link abnormalTicketFacts}），两处不会再说反话。
 */
export function ticketFactsOf(facts: RoundFacts): TicketFacts | null {
  if (facts.verdict === "passed" || facts.head === "") {
    return null;
  }

  return pickedFactsOf(facts);
}

/**
 * 落后交人的开单事实：**通过轮也要**（`main` 在跑完之后又前进了，结论仍然要落单），
 * 只多带一个 {@link TicketFacts.lag}。读不到 HEAD 那一支与 {@link ticketFactsOf} 同口径：返回 `null`。
 */
export function lagTicketFactsOf(input: {
  readonly facts: RoundFacts;
  readonly rounds: number;
  readonly mainHead: string;
}): TicketFacts | null {
  if (input.facts.head === "") {
    return null;
  }

  return {
    ...pickedFactsOf(input.facts),
    lag: { rounds: input.rounds, mainHead: input.mainHead },
  };
}

/** `RoundFacts` → `TicketFacts`（不过滤通过轮：要不要开单由调用方按 verdict 判）。 */
function pickedFactsOf(facts: RoundFacts): TicketFacts {
  return {
    base: facts.base,
    head: facts.head,
    score: facts.score,
    breaking: facts.breaking,
    ...(facts.scopes === undefined ? {} : { scopes: facts.scopes }),
    survivedFiles: facts.survivedFiles,
    survivedLocations: facts.survivedLocations,
    survivedCounts: facts.survivedCounts,
    noCoverageFiles: facts.noCoverageFiles,
    verdict: facts.verdict,
    error: facts.error,
    ...(facts.failureDigest === undefined ? {} : { failureDigest: facts.failureDigest }),
    reportPath: facts.reportPath,
  };
}

/**
 * 装配 / 跑轮抛了异常时按「没跑成」开单要写的事实（不新增第三态）。
 *
 * 读不到 HEAD 与 {@link ticketFactsOf} 同一口径：返回 `null`，由调用方只留一行痕。
 */
export function abnormalTicketFacts(input: {
  readonly head: string;
  readonly stage: string;
  readonly reason: string;
}): TicketFacts | null {
  if (input.head === "") {
    return null;
  }

  return {
    base: null,
    head: input.head,
    score: null,
    breaking: null,
    survivedFiles: [],
    survivedLocations: {},
    survivedCounts: {},
    noCoverageFiles: [],
    verdict: "error",
    error: `${input.stage}：${input.reason}`,
    reportPath: "（未产生）",
  };
}

function shortSha(sha: string): string {
  return sha.slice(0, SHA_HEAD);
}

/**
 * 落后交人的根因行：连续几轮、main 已经到哪个 sha、最后跑的是哪个 sha。
 *
 * 三个事实都要写：只写「落后」看不出是看护者没跟上还是 main 推得太快，人接手时就得多查一遍。
 */
function lagLineOf(facts: TicketFacts, lag: TicketLag): string {
  return `连续 ${String(lag.rounds)} 轮仍落后（main 已到 ${shortSha(lag.mainHead)}，最后跑的是 ${shortSha(facts.head)}）`;
}

function sha256Of(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** 截到 `head` 个字符（含省略号）：超长的一句话不把标题顶过台账上限。 */
function truncate(text: string, head: number): string {
  return text.length <= head ? text : `${text.slice(0, head - 1)}${ELLIPSIS}`;
}

/** 标签按类分开：没跑成 = `dryrun`，未过 = `survivors`，落后交人 = `lag`（顺序固定，用例逐字钉住）。 */
export function ticketTagsOf(facts: TicketFacts): string[] {
  if (facts.lag !== undefined) {
    return [TICKET_TAG, "lag"];
  }

  return [TICKET_TAG, facts.verdict === "error" ? "dryrun" : "survivors"];
}

/**
 * 级别（spec 需求 1）：没跑成 = 工程阻塞，P1（不修就永远没有分数）；
 * 未过 = 覆盖债，按存活文件数定 P1/P2。
 */
export function ticketPriorityOf(facts: TicketFacts): "P1" | "P2" {
  if (facts.verdict === "error") {
    return "P1";
  }

  return facts.survivedFiles.length >= SURVIVORS_P1_MIN ? "P1" : "P2";
}

function reachedText(facts: TicketFacts): string {
  return facts.base === null ? "（无）" : shortSha(facts.base);
}

/** 多配置的逐份结论；单配置（或没有）就是空数组，渲染走原来的单行。 */
function multiScopesOf(facts: TicketFacts): readonly ScopeScore[] {
  const scopes = facts.scopes ?? [];

  return scopes.length > 1 ? scopes : [];
}

/** 逐份结论的行（spec / 台账正文共用）：`  - <配置名> 分数 X / 门槛 break Y / 结论`。 */
function scopeLinesOf(scopes: readonly ScopeScore[]): string[] {
  return scopes.map((scope) => `  - ${scopeScoreText(scope)}`);
}

/** 分数与门槛；没跑成那一支只说原因，不印一个假分数。 */
function scoreLine(facts: TicketFacts): string {
  if (facts.verdict === "error") {
    return `没跑成（${facts.error ?? "原因未知"}）`;
  }

  const scopes = multiScopesOf(facts);
  if (scopes.length > 0) {
    return `逐配置：${scopes.map((scope) => scopeScoreText(scope)).join("；")}`;
  }

  const score =
    facts.score === null || Number.isNaN(facts.score) ? "n/a" : `${facts.score.toFixed(2)}%`;
  const breaking = facts.breaking === null ? "未设" : String(facts.breaking);

  return `${score}（门槛 break ${breaking}）`;
}

/**
 * 标题里点名的未过配置上限：标题是一行摘要，全量清单在 spec / 台账正文里。
 *
 * 多配置的合并分不能对单份门槛（honox 93.7 / logo 85.5 就是一份过一份不过），
 * 所以标题只说「几份未过」与它们的名字，不给一个会被误读成工具故障的合并分。
 */
const FAILED_SCOPE_HEAD = 3;

function failedScopesOf(scopes: readonly ScopeScore[]): string {
  const failed = scopes.filter((scope) => scope.code !== 0).map((scope) => scope.file);
  const named = failed.slice(0, FAILED_SCOPE_HEAD).join("、");
  const more = failed.length > FAILED_SCOPE_HEAD ? ` 等 ${String(failed.length)} 份` : "";

  return `${String(failed.length)} 份未过（${named}${more}）`;
}

/** 一句话结论：标题、spec 一级标题、通知的首句都用它，三处不会漂。 */
export function conclusionOf(facts: TicketFacts): string {
  if (facts.lag !== undefined) {
    return lagLineOf(facts, facts.lag);
  }

  if (facts.verdict === "error") {
    // 没跑成时没有任何存活数据：缀上「存活 0 个文件」会被读成「这一轮没存活突变体」，
    // 于是干跑失败被当作覆盖债处置（台账 `t-p4gpswbx` 就是这么被开出来又取消的）。
    return truncate(facts.error ?? "原因未知", ERROR_REASON_HEAD);
  }

  const scopes = multiScopesOf(facts);
  if (scopes.length > 0) {
    return `分数逐配置：${failedScopesOf(scopes)}，${survivalOf(facts)}`;
  }

  return `分数 ${scoreLine(facts)}，${survivalOf(facts)}`;
}

/**
 * 存活规模：只写「存活文件 N 个」会被读成「N 个突变体」（台账 `t-96czss2a`：133 个被当成 1 个）。
 *
 * 单文件写「该文件内 N 个突变体存活」（台账原文的说法）；多文件写「合计 N 个突变体存活」，
 * 读者一眼知道总量。
 *
 * 任一存活文件没有条数就**不写条数**（与 `survivorLabelOf` 同口径）：把缺键当 0 求和会印出一个假总数，
 * 而假总数一旦写进台账正文就会被当成真的。
 */
function survivalOf(facts: TicketFacts): string {
  const files = facts.survivedFiles.length;
  if (files === 0) {
    return `存活 ${String(files)} 个文件`;
  }

  const counts = facts.survivedFiles.map((path) => facts.survivedCounts[path] ?? null);
  if (counts.some((count) => count === null)) {
    return `存活文件 ${String(files)} 个`;
  }

  const mutants = counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  const shape = files === 1 ? "该文件内" : "合计";

  return `存活文件 ${String(files)} 个（${shape} ${String(mutants)} 个突变体存活）`;
}

/** 台账正文的分数行：多配置逐份印（合并分与单份门槛不可比）。没跑成且有 digest 时把真因接在后面。 */
function bodyScoreLine(facts: TicketFacts): string {
  if (facts.verdict === "error" && facts.failureDigest !== undefined) {
    return `没跑成（${facts.error ?? "原因未知"}\n${facts.failureDigest}）`;
  }

  const scopes = multiScopesOf(facts);
  if (scopes.length > 0) {
    return `逐配置\n${scopeLinesOf(scopes).join("\n")}`;
  }

  return scoreLine(facts);
}

export function ticketTitleOf(facts: TicketFacts): string {
  if (facts.lag !== undefined) {
    return `变异续跑落后：${conclusionOf(facts)}`;
  }

  return `变异${VERDICT_TEXT[facts.verdict]}：${conclusionOf(facts)}`;
}

/** 报告没给行号 / 条数时指纹里的占位：与「行号 0」区分得开，也不把缺键当 0。 */
const NO_VARIANT_FIELD = "-";

/**
 * 存活集的指纹输入：每个文件一行 `路径:首行号:条数`（排序后 join）。
 *
 * 带变体标识而不只带文件名：同一批文件里换了一批存活突变体是另一个存活集（spec 范围 1 与
 * `t-6vgr2x39` 的人类口径都是「文件 + 变体」）。行号或条数变了就换键，派出去的 worker 不会
 * 按上一轮的旧行号改。
 */
function survivedSetTextOf(facts: TicketFacts): string {
  return [...facts.survivedFiles]
    .sort()
    .map(
      (path) =>
        `${path}:${String(facts.survivedLocations[path] ?? NO_VARIANT_FIELD)}:${String(facts.survivedCounts[path] ?? NO_VARIANT_FIELD)}`,
    )
    .join("\n");
}

/**
 * noCoverage 集指纹的种子前缀：与存活集（直接是 `路径:行号:条数`）分开写，
 * 两类种子的形状一眼能分辨。
 */
const NO_COVERAGE_SEED = "no-coverage:";

/**
 * noCoverage 文件集文本：排序后每行一个路径（顺序无关，正是「同一批没被测到的文件」）。
 */
function noCoverageSetTextOf(facts: TicketFacts): string {
  return [...facts.noCoverageFiles].sort().join("\n");
}

/**
 * 存活集指纹：同一组「文件 + 变体」（顺序无关）同一个键，正是「同一存活集不重复建单」需要的。
 *
 * 存活集为空（未过但零存活，noCoverage）时文本恒为空串：不补种子的话全仓所有这类轮共用一个
 * `sha256("")`，首单关闭后它们永远不再开单，覆盖债信号静默消失。
 * 种子用本轮的 **noCoverage 文件集**（spec `11-27T17-55`）：同一批没被测到的文件换一个 head、
 * 分数再变（仍在 break 下面）仍是同一张单；文件集变了才换键。
 */
export function fingerprintOf(facts: TicketFacts): string {
  const text = survivedSetTextOf(facts);
  const seed = text === "" ? `${NO_COVERAGE_SEED}${noCoverageSetTextOf(facts)}` : text;

  return sha256Of(seed).slice(0, SHA_HEAD);
}

/**
 * 没跑成的根因名：digest 首行就是失败用例（`<file> > <test name>`），没有 digest 就退回错误首行。
 *
 * 去重靠它而不是靠 `base..head`：同一个根因会在不同提交上重犯（`11-25T12-42` 实测：同一批干跑失败
 * 连开两张单），按提交去重就会反复开新单。
 */
function failureCaseOf(facts: TicketFacts): string {
  // Stryker disable next-line OptionalChaining: `"".split("\n")` 恒有第一个元素，`[0]` 永不为 undefined，`?.` 与 `.` 等价。
  const first = (facts.failureDigest ?? "").split("\n")[0]?.trim() ?? "";

  return first === "" ? `没跑成（${facts.error ?? "原因未知"}）` : first;
}

/**
 * digest 首行：tasks 首条照抄的那一句失败用例名。取不到写「digest 不可用」，**不留空、不抛**。
 *
 * 与 {@link failureCaseOf} 分开：那个还兼作去重键，改它的兜底文案会让同一根因在改版前后
 * 变成两个键、生成两条条目。
 */
function digestHeadOf(facts: TicketFacts): string {
  // Stryker disable next-line OptionalChaining: 同上，`[0]` 来自 `split` 结果，`?.` 与 `.` 等价。
  const first = (facts.failureDigest ?? "").split("\n")[0]?.trim() ?? "";

  return first === "" ? DIGEST_UNAVAILABLE : first;
}

/**
 * 去重键按**一类事实**定一类键（spec `11-26T19-22-mutation-ticket-dedupe` 选了按存活集去重）：
 *
 * - 未过（有存活）：`survivors:<存活集指纹>`——指纹 = 「存活文件 + 变体（首行号 / 条数）」，**不含 base/head**。
 *   同一批存活换一个提交、换一个基准点重跑，仍是同一个键：不再出现「同一批文件一天开四张单」。
 * - 未过但零存活（全是 noCoverage）：`nocov:<noCoverage 文件集指纹>`——种子是本轮没被测到的文件集，
 *   同样**不含 base/head**（spec `11-27T17-55`：跨 head 同文件集只开一张单）。前缀与存活单分开写，
 *   两类键的种子形状不同，共用一个前缀会让人读不出是哪一类。
 * - 没跑成：`dryrun:<失败用例名>`——同一个干跑失败换个提交也是同一个根因，不重开新单。
 * - 落后交人：`lag:<最后跑的 head>`——与上面三类的种子完全不同，另起前缀。
 *
 * 四类分开写：没跑成的存活集通常是空的，只看存活集会跟「未过但零存活」撞成一个键。
 * 命中同一键时**不新建**，在既有未关闭条目正文里追加一轮（`roundLineOf`）。
 */
export function dedupeKeyOf(facts: TicketFacts): string {
  if (facts.lag !== undefined) {
    return `lag:${facts.head}`;
  }

  if (facts.verdict === "error") {
    return `dryrun:${failureCaseOf(facts)}`;
  }

  return facts.survivedFiles.length === 0
    ? `nocov:${fingerprintOf(facts)}`
    : `survivors:${fingerprintOf(facts)}`;
}

/**
 * 追加进既有条目正文的一轮记录：时间 + 分数（未过）或 digest 首行（没跑成）。
 *
 * 时间用东八区 ISO（`AGENTS.md` §11）：同一偏移下字典序 = 时间序，正文里几轮记录按追加顺序就能读。
 */
export function roundLineOf(facts: TicketFacts, now: number): string {
  const when = isoIn8Timezone(now);
  // 落后单追加的是根因，不是分数：这张单不处置覆盖债（评审第 1 轮 blocking）。
  if (facts.lag !== undefined) {
    return `- ${when} 落后：${lagLineOf(facts, facts.lag)}`;
  }

  if (facts.verdict === "error") {
    return `- ${when} 没跑成：${failureCaseOf(facts)}`;
  }

  return `- ${when} 分数 ${scoreLine(facts)}，${survivalOf(facts)}`;
}

/**
 * `change:new` 的 slug：目录名一眼看出是哪个 head 的存活突变体。
 *
 * 末尾**6 位由去重键的 sha256 派生**，于是「目录名 ↔ 去重键」一一对应：同一个键永远同一个尾巴，
 * 不同键（同一 head 上的两个干跑根因、两组不同存活集）各占一个目录，第二张单不会被
 * 「目录已存在」拒掉。
 *
 * 后缀分两类（`survivors` / `lag`）：落后单不是覆盖债，目录名跟着换口径（评审第 1 轮 blocking）。
 */
export function ticketSlugOf(facts: TicketFacts): string {
  const fingerprint = sha256Of(dedupeKeyOf(facts)).slice(0, SLUG_FINGERPRINT_HEAD);
  const kind = facts.lag === undefined ? "survivors" : "lag";

  return `mutation-${kind}-${shortSha(facts.head)}-${fingerprint}`;
}

/**
 * 复现这一行由谁执行：`mutate` / `mutate:diff` 在 worker 面被门禁直接拒
 * （`orch/core/resource-guard.ts` 的 `MUTATE_SCRIPTS`，台账 `t-96czss2a` 第 3 条）。
 */
const REPRODUCTION_WHO_RUNS =
  "这条命令由编排者 / 人类执行：worker 面会被门禁拒（变异由 `merge` 的 kick 轮验证）。";

/** 复现命令：有 base 走 diff 车道，没有就退化成全量（与看护者自己的降级口径一致）。 */
function reproductionOf(facts: TicketFacts): string {
  return facts.base === null
    ? "bun run mutate"
    : `bun run mutate:diff ${shortSha(facts.base)} --wait`;
}

/**
 * 存活文件的行内写法（带反引号）：报告给了行号就写 `` `path:行号` ``，
 * 没给就写 `` `path`（报告未给位置） ``——**不编位置**。
 *
 * 后面再缀上该文件自己的存活条数：「存活文件 1 个」不告诉你到底有几个突变体待处置。
 */
export function survivorLabelOf(facts: TicketFacts, path: string): string {
  const line = facts.survivedLocations[path];
  const count = facts.survivedCounts[path];
  const notes = [
    ...(line === undefined ? [NO_POSITION] : []),
    ...(count === undefined ? [] : [`该文件内 ${String(count)} 个突变体存活`]),
  ];
  const site = line === undefined ? `\`${path}\`` : `\`${path}:${String(line)}\``;

  return notes.length === 0 ? site : `${site}（${notes.join("；")}）`;
}

function survivedLines(facts: TicketFacts): string[] {
  if (facts.survivedFiles.length === 0) {
    return ["- （无存活突变体）"];
  }

  return facts.survivedFiles.map((path) => `- ${survivorLabelOf(facts, path)}`);
}

/** 任务条目必须带数字编号（`1.1`）：`worker_start` 只收 `^\d+(?:\.\d+)*$` 的 taskRef。 */
function taskLines(facts: TicketFacts): string[] {
  if (facts.survivedFiles.length > 0) {
    return facts.survivedFiles.map(
      (path, index) =>
        `- [ ] ${TICKET_TASK_REF}.${String(index + 1)} ${survivorLabelOf(facts, path)}：补断言杀掉存活突变体，或写 \`// Stryker disable next-line <Mutator>: <理由>\` 豁免`,
    );
  }

  return [
    facts.verdict === "error"
      ? `- [ ] ${TICKET_TASK_REF}.1 先让这一轮跑成：${digestHeadOf(facts)}`
      : `- [ ] ${TICKET_TASK_REF}.1 补覆盖：本轮没有存活突变体，分数低于门槛来自 noCoverage`,
  ];
}

/** spec 的分数行：多配置逐份印，单配置仍是原来的一行。 */
function specScoreLines(facts: TicketFacts): string[] {
  const scopes = multiScopesOf(facts);
  if (scopes.length === 0) {
    return [`- 分数：${scoreLine(facts)}`];
  }

  return ["- 分数：逐配置", ...scopeLinesOf(scopes)];
}

/**
 * 判定口径：多配置按每份自己的门槛判（合并分与任何单份门槛都不可比）。
 *
 * 单配置那句写死「分数 ≥ 门槛即通过」是对的；多配置沿用会与「合并分 + 未过」自相矛盾。
 */
function verdictRuleLines(facts: TicketFacts): string[] {
  return multiScopesOf(facts).length === 0
    ? ["- 分数 ≥ 门槛 break 即通过；低于门槛或没跑成才开这张单。"]
    : ["- 每份配置按自己的门槛 break 判定：任一份低于门槛、或没跑成就开这张单。"];
}

interface SpecInput {
  readonly facts: TicketFacts;
  readonly id: string;
  readonly now: number;
}

/** spec.md：本轮事实 + 存活清单 + 复现命令 + 判定口径。落后另走一份（{@link lagSpecTextOf}）。 */
export function specTextOf(input: SpecInput): string {
  const lag = input.facts.lag;

  return lag === undefined ? failureSpecTextOf(input) : lagSpecTextOf(input, lag);
}

/** 「未过 / 没跑成」那份 spec：本轮事实 + 存活清单 + 复现命令 + 判定口径。 */
function failureSpecTextOf(input: SpecInput): string {
  const { facts, id, now } = input;

  return [
    markerOf(id, now),
    "",
    `# ${ticketTitleOf(facts)}`,
    "",
    "## 本轮",
    "",
    `- base → head：${reachedText(facts)} → ${shortSha(facts.head)}`,
    ...specScoreLines(facts),
    `- 结论：${VERDICT_TEXT[facts.verdict]}`,
    `- 报告：${facts.reportPath}（机器产物，不要整份读）`,
    "",
    `## 存活文件（${String(facts.survivedFiles.length)} 个）`,
    "",
    ...survivedLines(facts),
    "",
    "## 复现",
    "",
    "```sh",
    reproductionOf(facts),
    "```",
    "",
    REPRODUCTION_WHO_RUNS,
    "",
    "## 判定口径",
    "",
    ...verdictRuleLines(facts),
    "- 存活突变体逐条处置：补断言杀掉，或在原地写 `// Stryker disable next-line <Mutator>: <理由>` 豁免（禁止 `disable all`）。",
    "- 这张单只补测试与豁免，不自动修、不自动关单。",
    "",
  ].join("\n");
}

/**
 * 「续跑落后」那份 spec：只有根因与处置，**不给覆盖债段落**。
 *
 * 为什么单独一份：通过轮触发的落后单分数在门槛之上，照「未过」那份渲染会让 worker 去处置
 * 存活突变体，而这张单要办的事只有一件——让看护者跟上 main（评审第 1 轮 blocking）。
 */
function lagSpecTextOf(input: SpecInput, lag: TicketLag): string {
  const { facts, id, now } = input;

  return [
    markerOf(id, now),
    "",
    `# ${ticketTitleOf(facts)}`,
    "",
    "## 本轮",
    "",
    `- base → head：${reachedText(facts)} → ${shortSha(facts.head)}`,
    `- 最后跑的那轮：${scoreLine(facts)}`,
    `- 落后：${lagLineOf(facts, lag)}`,
    "- 结论：交人（落后 main）",
    `- 报告：${facts.reportPath}（机器产物，不要整份读）`,
    "",
    "## 处置",
    "",
    "- 这张单不是覆盖债：`main` 在本轮跑动期间一直在前进，看护者几轮都没跟上最后的 HEAD。",
    "- 让看护者跟上 `main` 后再跑一轮 kick（由编排者 / 人类执行）：分数与存活以跟上之后的那一轮为准。",
    "- 本条不处置存活突变体，也不改代码。",
    "",
  ].join("\n");
}

/** tasks.md：一个任务组，每个存活文件一条 `- [ ]`，再加 `## 交付前`。落后另走一份。 */
export function tasksTextOf(input: { facts: TicketFacts; id: string }): string {
  const lag = input.facts.lag;

  return lag === undefined ? failureTasksTextOf(input) : lagTasksTextOf(input, lag);
}

/** 「未过 / 没跑成」那份 tasks：逐文件处置 + `## 交付前`。 */
function failureTasksTextOf(input: { facts: TicketFacts; id: string }): string {
  const { facts, id } = input;

  return [
    `# 变异存活处置：${shortSha(facts.head)}`,
    "",
    `- 关联 spec：docs/specs/${id}/spec.md`,
    "",
    `## 任务组 ${TICKET_TASK_REF}：逐个存活文件补断言或豁免`,
    "",
    ...taskLines(facts),
    "",
    "## 交付前",
    "",
    "- [ ] `bun run gates` 全绿",
    "",
  ].join("\n");
}

/** 「续跑落后」那份 tasks：一个任务组，只写「让看护者跟上 main」。 */
function lagTasksTextOf(input: { facts: TicketFacts; id: string }, lag: TicketLag): string {
  const { facts, id } = input;

  return [
    `# 变异续跑落后：${shortSha(facts.head)}`,
    "",
    `- 关联 spec：docs/specs/${id}/spec.md`,
    "",
    `## 任务组 ${TICKET_TASK_REF}：让看护者跟上 main`,
    "",
    `- [ ] ${TICKET_TASK_REF}.1 让看护者跟上 main：${lagLineOf(facts, lag)}`,
    "",
    "## 交付前",
    "",
    "- [ ] `bun run gates` 全绿",
    "",
  ].join("\n");
}

/** 落后交人时正文的首行：根因写在最前面，人不用读完整页才知道为什么开单。 */
function lagBodyText(input: { facts: TicketFacts; specPath: string }, lag: TicketLag): string {
  const { facts, specPath } = input;

  return [
    `落后：${lagLineOf(facts, lag)}`,
    `spec：${specPath}`,
    `base → head：${reachedText(facts)} → ${shortSha(facts.head)}`,
    `最后跑的那轮：${scoreLine(facts)}`,
    "处置：让看护者跟上 main 后再踢一轮（由编排者 / 人类执行）；本条不涉及存活突变体。",
  ].join("\n");
}

/** 台账正文：spec 路径、base..head、存活文件名（人不用点进 spec 也知道是哪一轮）。落后另走一份。 */
export function ticketBodyOf(input: { facts: TicketFacts; specPath: string }): string {
  const lag = input.facts.lag;

  return lag === undefined ? failureBodyText(input) : lagBodyText(input, lag);
}

/** 「未过 / 没跑成」那份正文：分数、存活文件名、复现（人不用点进 spec 也知道是哪一轮）。 */
function failureBodyText(input: { facts: TicketFacts; specPath: string }): string {
  const { facts, specPath } = input;
  const survivors = facts.survivedFiles.length === 0 ? "（无）" : facts.survivedFiles.join("、");

  return [
    `spec：${specPath}`,
    `base → head：${reachedText(facts)} → ${shortSha(facts.head)}`,
    `分数：${bodyScoreLine(facts)}`,
    `存活文件：${survivors}`,
    `复现：${reproductionOf(facts)}（由编排者 / 人类执行，worker 面门禁会拒）`,
    ...(facts.verdict === "error" ? ["", "## 处置纪律", "", `- ${DRYRUN_DISCIPLINE}`] : []),
  ].join("\n");
}

interface NotifyInput {
  readonly facts: TicketFacts;
  readonly specPath: string;
  readonly changeId: string;
  readonly ledgerId: string;
}

/** 落后单的通知：只说让人再踢一轮，**不给派单建议**。 */
function lagNotifyPromptOf(input: NotifyInput): string {
  const { facts, specPath, ledgerId } = input;

  return (
    `${ticketTitleOf(facts)}。spec：${specPath}。` +
    `建议动作：让看护者跟上 main 后再踢一轮（由编排者 / 人类执行），本条不派 worker（台账 ${ledgerId}）`
  );
}

/**
 * 发给编排者的那一行：结论 + spec 路径 + 建议动作（changeId / taskRef / ledgerId 都在正文里）。
 *
 * `taskRef` 用**纯数字组号** {@link TICKET_TASK_REF}：`worker_start` 开头就拿它过
 * `describeInvalid`（`^\d+(?:\.\d+)*$`），写 `任务组 1` 会在派单时当场抛。
 *
 * 落后单另走一支：它的处置只能由人踢下一轮，带 `worker_start` 会让 worker 跑一遍 gates 就关单，
 * 落后没处置、台账却显示已解决（评审第 3 轮 blocking）。
 */
export function notifyPromptOf(input: NotifyInput): string {
  const { facts, specPath, changeId, ledgerId } = input;
  const lag = facts.lag;
  if (lag !== undefined) {
    return lagNotifyPromptOf(input);
  }

  return (
    `${ticketTitleOf(facts)}。spec：${specPath}。` +
    `建议动作：worker_start（changeId ${changeId}，taskRef ${TICKET_TASK_REF}，ledgerId ${ledgerId}）`
  );
}
