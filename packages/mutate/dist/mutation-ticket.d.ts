/**
 * 变异未过时「要写什么」的**纯渲染**（spec `11-24T11-04-mutation-auto-ticket`）：spec / tasks 的正文、
 * 台账的标题与正文、发给编排者的那一行、去重键。
 *
 * 这里一行副作用都没有：不读时钟、不碰磁盘、不发请求，所以每一处格式都能被用例逐字钉住。
 * 铸目录 / 写文件 / 建台账 / 通知在 `mutation-ticket-ports.ts`，装配见 `mutate-kick.ts`。
 */
import { type RoundFacts } from "./mutation-summary.js";
import type { SurvivedCounts, SurvivedLocations } from "./mutation-tally.js";
import type { ScopeScore } from "./run.js";
/** 新铸 tasks.md 只有一个任务组；通知里的 `taskRef` 用组号，`worker_start` 只收数字与点。 */
export declare const TICKET_TASK_REF = "1";
/** 落后交人的事实：连续几轮仍落后 main（`mainHead` 是 main 已经到的 sha）。 */
export interface TicketLag {
    readonly rounds: number;
    readonly mainHead: string;
}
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
export declare function ticketFactsOf(facts: RoundFacts): TicketFacts | null;
/**
 * 落后交人的开单事实：**通过轮也要**（`main` 在跑完之后又前进了，结论仍然要落单），
 * 只多带一个 {@link TicketFacts.lag}。读不到 HEAD 那一支与 {@link ticketFactsOf} 同口径：返回 `null`。
 */
export declare function lagTicketFactsOf(input: {
    readonly facts: RoundFacts;
    readonly rounds: number;
    readonly mainHead: string;
}): TicketFacts | null;
/**
 * 装配 / 跑轮抛了异常时按「没跑成」开单要写的事实（不新增第三态）。
 *
 * 读不到 HEAD 与 {@link ticketFactsOf} 同一口径：返回 `null`，由调用方只留一行痕。
 */
export declare function abnormalTicketFacts(input: {
    readonly head: string;
    readonly stage: string;
    readonly reason: string;
}): TicketFacts | null;
/** 标签按类分开：没跑成 = `dryrun`，未过 = `survivors`，落后交人 = `lag`（顺序固定，用例逐字钉住）。 */
export declare function ticketTagsOf(facts: TicketFacts): string[];
/**
 * 级别（spec 需求 1）：没跑成 = 工程阻塞，P1（不修就永远没有分数）；
 * 未过 = 覆盖债，按存活文件数定 P1/P2。
 */
export declare function ticketPriorityOf(facts: TicketFacts): "P1" | "P2";
/** 一句话结论：标题、spec 一级标题、通知的首句都用它，三处不会漂。 */
export declare function conclusionOf(facts: TicketFacts): string;
export declare function ticketTitleOf(facts: TicketFacts): string;
/**
 * 存活集指纹：同一组「文件 + 变体」（顺序无关）同一个键，正是「同一存活集不重复建单」需要的。
 *
 * 存活集为空（未过但零存活，noCoverage）时文本恒为空串：不补种子的话全仓所有这类轮共用一个
 * `sha256("")`，首单关闭后它们永远不再开单，覆盖债信号静默消失。
 * 种子用本轮的 **noCoverage 文件集**（spec `11-27T17-55`）：同一批没被测到的文件换一个 head、
 * 分数再变（仍在 break 下面）仍是同一张单；文件集变了才换键。
 */
export declare function fingerprintOf(facts: TicketFacts): string;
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
export declare function dedupeKeyOf(facts: TicketFacts): string;
/**
 * 追加进既有条目正文的一轮记录：时间 + 分数（未过）或 digest 首行（没跑成）。
 *
 * 时间用东八区 ISO（`AGENTS.md` §11）：同一偏移下字典序 = 时间序，正文里几轮记录按追加顺序就能读。
 */
export declare function roundLineOf(facts: TicketFacts, now: number): string;
/**
 * `change:new` 的 slug：目录名一眼看出是哪个 head 的存活突变体。
 *
 * 末尾**6 位由去重键的 sha256 派生**，于是「目录名 ↔ 去重键」一一对应：同一个键永远同一个尾巴，
 * 不同键（同一 head 上的两个干跑根因、两组不同存活集）各占一个目录，第二张单不会被
 * 「目录已存在」拒掉。
 *
 * 后缀分两类（`survivors` / `lag`）：落后单不是覆盖债，目录名跟着换口径（评审第 1 轮 blocking）。
 */
export declare function ticketSlugOf(facts: TicketFacts): string;
/**
 * 存活文件的行内写法（带反引号）：报告给了行号就写 `` `path:行号` ``，
 * 没给就写 `` `path`（报告未给位置） ``——**不编位置**。
 *
 * 后面再缀上该文件自己的存活条数：「存活文件 1 个」不告诉你到底有几个突变体待处置。
 */
export declare function survivorLabelOf(facts: TicketFacts, path: string): string;
interface SpecInput {
    readonly facts: TicketFacts;
    readonly id: string;
    readonly now: number;
}
/** spec.md：本轮事实 + 存活清单 + 复现命令 + 判定口径。落后另走一份（{@link lagSpecTextOf}）。 */
export declare function specTextOf(input: SpecInput): string;
/** tasks.md：一个任务组，每个存活文件一条 `- [ ]`，再加 `## 交付前`。落后另走一份。 */
export declare function tasksTextOf(input: {
    facts: TicketFacts;
    id: string;
}): string;
/** 台账正文：spec 路径、base..head、存活文件名（人不用点进 spec 也知道是哪一轮）。落后另走一份。 */
export declare function ticketBodyOf(input: {
    facts: TicketFacts;
    specPath: string;
}): string;
interface NotifyInput {
    readonly facts: TicketFacts;
    readonly specPath: string;
    readonly changeId: string;
    readonly ledgerId: string;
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
export declare function notifyPromptOf(input: NotifyInput): string;
export {};
