import { describe, expect, test } from "bun:test";

import {
  baseDegradeReason,
  type FailureTicketInput,
  passedWithoutRun,
  scopeDegradeReason,
  ticketAfterFailure,
  verdictCodeOf,
} from "../src/mutation-kick.js";
import type { TicketFacts } from "../src/mutation-ticket.js";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

describe("baseDegradeReason", () => {
  test("带上 KV 给的失败原因，逐字钉住同一说法", () => {
    expect(baseDegradeReason("foreman KV 回 HTTP 503")).toBe(
      "读不到 base（foreman KV 回 HTTP 503），本轮退化全量",
    );
  });

  test("没有原因也不留空：写「没有值」", () => {
    expect(baseDegradeReason(null)).toBe("读不到 base（没有值），本轮退化全量");
  });
});

describe("scopeDegradeReason", () => {
  test("base / head 各截前 12 位，原因接在括号里", () => {
    expect(scopeDegradeReason(BASE, HEAD, "git diff 退 128")).toBe(
      `列不出 ${"a".repeat(12)}..${"b".repeat(12)} 的改动（git diff 退 128），本轮退化全量`,
    );
  });

  test("短 sha 长度不足 12 位时原样保留", () => {
    expect(scopeDegradeReason("abc", "def", "列不出")).toBe(
      "列不出 abc..def 的改动（列不出），本轮退化全量",
    );
  });
});

describe("passedWithoutRun", () => {
  test("退化全量 + 空候选：不算通过，必须真跑全量", () => {
    expect(passedWithoutRun({ fullLane: true, candidates: [] })).toBe(false);
  });

  test("退化全量有候选也照样跑全量", () => {
    expect(passedWithoutRun({ fullLane: true, candidates: ["core/a.ts"] })).toBe(false);
  });

  test("收窄车道 + 空候选：不跑变异直接通过", () => {
    expect(passedWithoutRun({ fullLane: false, candidates: [] })).toBe(true);
  });

  test("收窄车道有候选：跑", () => {
    expect(passedWithoutRun({ fullLane: false, candidates: ["core/a.ts"] })).toBe(false);
  });
});

describe("verdictCodeOf", () => {
  test("通过 → 0", () => {
    expect(verdictCodeOf("passed")).toBe(0);
  });

  test("未过 → 1", () => {
    expect(verdictCodeOf("failed")).toBe(1);
  });

  test("没跑成 → 1", () => {
    expect(verdictCodeOf("error")).toBe(1);
  });
});

describe("ticketAfterFailure", () => {
  function input(overrides: Partial<FailureTicketInput> = {}) {
    const notes: string[] = [];
    const opened: TicketFacts[] = [];
    const value: FailureTicketInput = {
      stage: "装配（KV / worktree / 开单口）",
      reason: "坏 JSON",
      head: () => HEAD,
      openTicket: (facts) => {
        opened.push(facts);
      },
      note: (line) => {
        notes.push(line);
      },
      ...overrides,
    };

    return { value, notes, opened };
  }

  test("读不到 HEAD：只留一行痕，不建单，退出码 1", () => {
    const { value, notes, opened } = input({ head: () => "" });

    expect(ticketAfterFailure(value)).toBe(1);
    expect(notes).toStrictEqual(["读不到 HEAD：这一轮不建单（base..head 写不出来）"]);
    expect(opened).toStrictEqual([]);
  });

  test("有 HEAD：按「没跑成」开单，事实里带阶段与原因", () => {
    const { value, notes, opened } = input();

    expect(ticketAfterFailure(value)).toBe(1);
    expect(notes).toStrictEqual([]);
    expect(opened).toHaveLength(1);
    expect(opened[0]?.verdict).toBe("error");
    expect(opened[0]?.head).toBe(HEAD);
    expect(opened[0]?.base).toBeNull();
    expect(opened[0]?.error).toBe("装配（KV / worktree / 开单口）：坏 JSON");
    expect(opened[0]?.reportPath).toBe("（未产生）");
  });

  test("开单自己抛：只留一行，不让异常漏出去，退出码仍是 1", () => {
    const { value, notes } = input({
      openTicket: () => {
        throw new Error("端口装配失败");
      },
    });

    expect(ticketAfterFailure(value)).toBe(1);
    expect(notes).toStrictEqual(["开单也没成：端口装配失败（异常只留在这一行）"]);
  });

  test("抛的不是 Error：用 String 压成一行", () => {
    const { value, notes } = input({
      openTicket: () => {
        throw "台账不可达";
      },
    });

    expect(ticketAfterFailure(value)).toBe(1);
    expect(notes).toStrictEqual(["开单也没成：台账不可达（异常只留在这一行）"]);
  });

  test("读 HEAD 自己抛：也归到「开单也没成」", () => {
    const { value, notes } = input({
      head: () => {
        throw new Error("git rev-parse 炸了");
      },
    });

    expect(ticketAfterFailure(value)).toBe(1);
    expect(notes).toStrictEqual(["开单也没成：git rev-parse 炸了（异常只留在这一行）"]);
  });
});
