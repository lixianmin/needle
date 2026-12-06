/**
 * `mutate:kick` 一轮的三处判定（口径 2，`docs/specs/11-27T08-25-scripts-pure-logic-move/spec.md` 组 3）：
 *
 * 1. 车道：读不到 base / 列不出改动都退化全量；退化全量以外、候选为空即通过（`runRound`）。
 * 2. 结论 → 退出码（`finish`）。
 * 3. 装配抛了异常仍按「没跑成」开单（`ticketAfterFailure`）。
 *
 * 本文件不读时钟、不碰磁盘、不发请求：开单与留痕走注入的函数，于是每一支都能被用例逐字钉住。
 * 装配（git / KV / 锁 / stryker）留在 `scripts/mutate-kick.ts`。
 */

import type { RoundVerdict } from "./mutation-summary.js";
import { abnormalTicketFacts, type TicketFacts } from "./mutation-ticket.js";

/** sha 只显示前 12 位：与摘要 / 开单同一口径。 */
const SHA_HEAD = 12;

function shortSha(sha: string): string {
  return sha.slice(0, SHA_HEAD);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 读不到 base 就退化全量：宁可多跑一轮，不能把「问不到基底」念成「没有改动」。
 *
 * 这一句同时进 `kick.log`（`note`）与摘要的「候选」行，两处必须是同一个说法。
 */
export function baseDegradeReason(failure: string | null): string {
  return `读不到 base（${failure ?? "没有值"}），本轮退化全量`;
}

/** 列不出 `base..head` 的改动同样退化全量：列不出来不等于没有改动。 */
export function scopeDegradeReason(base: string, head: string, reason: string): string {
  return `列不出 ${shortSha(base)}..${shortSha(head)} 的改动（${reason}），本轮退化全量`;
}

/**
 * 这一轮能不能「不跑变异就判通过」：只有**非**退化全量且候选为空才成立。
 *
 * 退化全量时候选恒为空，但它必须真跑一遍全量——把两支混成一个 `candidates.length === 0`
 * 就会把「退化」静默判成「通过」，基底跟着往前推。
 */
export function passedWithoutRun(input: {
  readonly fullLane: boolean;
  readonly candidates: readonly string[];
}): boolean {
  return !input.fullLane && input.candidates.length === 0;
}

/** 结论 → 退出码：只有通过是 0；未过与没跑成都是 1（看护者不区分这两种失败）。 */
export function verdictCodeOf(verdict: RoundVerdict): number {
  return verdict === "passed" ? 0 : 1;
}

/** 「异常之后照样开单」的注入面：开单与留痕都是副作用，由调用方给。 */
export interface FailureTicketInput {
  /** 没完成的阶段名（进台账正文，`abnormalTicketFacts` 拼成 `阶段：原因`）。 */
  readonly stage: string;
  readonly reason: string;
  /** 懒取 HEAD：读不到就不建单，与 `ticketFactsOf` 同一口径；它自己抛也归到「开单也没成」。 */
  readonly head: () => string;
  readonly openTicket: (facts: TicketFacts) => void;
  readonly note: (line: string) => void;
}

/**
 * 装配 / 跑轮抛了异常：留痕之后按「没跑成」开单（不新增第三态），返回码恒为 1。
 *
 * 读不到 HEAD 只留一行痕——`base..head` 与目录名都写不出来，硬建单只会生成半截 slug。
 * 开单自己抛（端口装配失败 / 台账不可达）也只留一行，不让异常从看护者漏出去。
 */
export function ticketAfterFailure(input: FailureTicketInput): number {
  try {
    const facts = abnormalTicketFacts({
      head: input.head(),
      stage: input.stage,
      reason: input.reason,
    });
    if (facts === null) {
      input.note("读不到 HEAD：这一轮不建单（base..head 写不出来）");

      return 1;
    }

    input.openTicket(facts);
  } catch (error) {
    input.note(`开单也没成：${messageOf(error)}（异常只留在这一行）`);
  }

  return 1;
}
