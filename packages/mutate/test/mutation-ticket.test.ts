import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import { changeIdOf, markedIdOf } from "../src/change-id.js";
import { MAX_TITLE_CHARS } from "../src/ledger-limits.js";
import type { RoundFacts } from "../src/mutation-summary.js";
import type { TicketFacts } from "../src/mutation-ticket.js";
import {
  abnormalTicketFacts,
  conclusionOf,
  dedupeKeyOf,
  fingerprintOf,
  lagTicketFactsOf,
  notifyPromptOf,
  roundLineOf,
  specTextOf,
  survivorLabelOf,
  tasksTextOf,
  TICKET_TASK_REF,
  ticketBodyOf,
  ticketFactsOf,
  ticketPriorityOf,
  ticketSlugOf,
  ticketTagsOf,
  ticketTitleOf,
} from "../src/mutation-ticket.js";

/** 东八区 2026-11-24 11:30。 */
const NOW = Date.UTC(2026, 10, 24, 3, 30, 0);

const ID = changeIdOf(NOW, "mutation-survivors-bbbbbbbbbbbb");
const SPEC_PATH = join("docs", "specs", ID, "spec.md");

/** 多配置的「一份过一份不过」：合并分 93.7、最小门槛 90，两者不可比。 */
function multiFacts(): TicketFacts {
  return facts({
    score: 93.7,
    breaking: null,
    survivedFiles: ["logo/a.ts"],
    survivedLocations: { "logo/a.ts": 7 },
    survivedCounts: { "logo/a.ts": 2 },
    scopes: [
      { file: "stryker.conf.json", score: 93.7, breaking: 90, code: 0 },
      { file: "stryker.logo.conf.json", score: 85.5, breaking: 95, code: 1 },
    ],
  });
}

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

function facts(overrides: Partial<TicketFacts> = {}): TicketFacts {
  return {
    base: BASE,
    head: HEAD,
    score: 70,
    breaking: 85,
    survivedFiles: ["core/a.ts", "core/b.ts"],
    survivedLocations: { "core/a.ts": 12 },
    survivedCounts: { "core/a.ts": 3, "core/b.ts": 1 },
    noCoverageFiles: [],
    verdict: "failed",
    error: null,
    reportPath: "reports/2026-11-24T11-04-05/mutation.json",
    ...overrides,
  };
}

describe("ticketFactsOf", () => {
  const round: RoundFacts = {
    startAt: NOW,
    endAt: NOW + 60_000,
    base: BASE,
    head: HEAD,
    candidates: ["core/a.ts", "core/b.ts"],
    fullLane: false,
    reason: null,
    error: null,
    score: 70,
    breaking: 85,
    tally: null,
    survivedFiles: ["core/a.ts"],
    survivedLocations: { "core/a.ts": 12 },
    survivedCounts: { "core/a.ts": 3 },
    noCoverageFiles: ["core/b.ts"],
    verdict: "failed",
    pushed: false,
    pushFailure: null,
    reportPath: "reports/x/mutation.json",
  };

  test("通过的一轮返回 null：不建单、不通知的唯一实现", () => {
    expect(ticketFactsOf({ ...round, verdict: "passed" })).toBeNull();
  });

  test("head 为空（HEAD 读不到）也返回 null：与装配段的异常路径同一个判据", () => {
    expect(ticketFactsOf({ ...round, head: "", verdict: "error" })).toBeNull();
  });

  test("未过的一轮只取开单要用的字段", () => {
    expect(ticketFactsOf(round)).toStrictEqual({
      base: BASE,
      head: HEAD,
      score: 70,
      breaking: 85,
      survivedFiles: ["core/a.ts"],
      survivedLocations: { "core/a.ts": 12 },
      survivedCounts: { "core/a.ts": 3 },
      noCoverageFiles: ["core/b.ts"],
      verdict: "failed",
      error: null,
      reportPath: "reports/x/mutation.json",
    });
  });

  test("没跑成带 digest：failureDigest 原样带进开单事实（标题与正文都靠它）", () => {
    const digest = "test/a.test.ts > 算得对\nerror: expected 1 to be 2";

    expect(ticketFactsOf({ ...round, verdict: "error", failureDigest: digest })).toStrictEqual({
      base: BASE,
      head: HEAD,
      score: 70,
      breaking: 85,
      survivedFiles: ["core/a.ts"],
      survivedLocations: { "core/a.ts": 12 },
      survivedCounts: { "core/a.ts": 3 },
      noCoverageFiles: ["core/b.ts"],
      verdict: "error",
      error: null,
      failureDigest: digest,
      reportPath: "reports/x/mutation.json",
    });
  });
});

describe("abnormalTicketFacts", () => {
  test("head 读不到也返回 null（与 ticketFactsOf 同一判据）", () => {
    expect(abnormalTicketFacts({ head: "", stage: "装配", reason: "读不到 HEAD" })).toBeNull();
  });

  test("装配抛异常：按「没跑成」造一条事实，存活集为空、报告标未产生", () => {
    expect(
      abnormalTicketFacts({ head: HEAD, stage: "worktree add", reason: "目录已存在" }),
    ).toStrictEqual({
      base: null,
      head: HEAD,
      score: null,
      breaking: null,
      survivedFiles: [],
      survivedLocations: {},
      survivedCounts: {},
      noCoverageFiles: [],
      verdict: "error",
      error: "worktree add：目录已存在",
      reportPath: "（未产生）",
    });
  });
});

describe("去重键", () => {
  test("同一存活集换个顺序还是同一个指纹", () => {
    expect(fingerprintOf(facts({ survivedFiles: ["core/b.ts", "core/a.ts"] }))).toBe(
      fingerprintOf(facts({ survivedFiles: ["core/a.ts", "core/b.ts"] })),
    );
  });

  test("存活集不同指纹不同", () => {
    const single = facts({
      survivedFiles: ["core/a.ts"],
      survivedLocations: { "core/a.ts": 12 },
      survivedCounts: { "core/a.ts": 3 },
    });

    expect(fingerprintOf(single)).not.toBe(fingerprintOf(facts()));
    // 同一轮重跑：确定性，同一个指纹。
    expect(fingerprintOf(facts())).toBe(fingerprintOf(facts()));
  });

  test("未过：键由「文件 + 变体」存活集派生——换 base / head 还是同一个键", () => {
    const failed = facts();

    // 字面量：`sha256("core/a.ts:12:3\ncore/b.ts:-:1")` 的前 12 位（每文件 `路径:首行号:条数`）。
    // 拿实现自己的 `fingerprintOf` 当期望值，指纹取法被改也抓不住。
    expect(dedupeKeyOf(failed)).toBe("survivors:36140d8e6182");
    // 同一批存活换 base（含无 base）与换 head：仍是同一个键。
    expect(dedupeKeyOf({ ...failed, base: null })).toBe(dedupeKeyOf(failed));
    expect(dedupeKeyOf({ ...failed, head: "c".repeat(40) })).toBe(dedupeKeyOf(failed));
    // 换存活文件：另一个键。
    expect(dedupeKeyOf(facts({ survivedFiles: ["core/a.ts"] }))).not.toBe(dedupeKeyOf(failed));
  });

  test("同文件集换一批变体：行号或条数变了就是另一个键", () => {
    const before = facts();

    // 文件清单不变、存活位置换了一处（报告给了新的首行号）。
    expect(dedupeKeyOf(facts({ survivedLocations: { "core/a.ts": 40 } }))).not.toBe(
      dedupeKeyOf(before),
    );
    // 文件清单不变、存活条数变了（上一轮的断言杀掉了一部分）。
    expect(dedupeKeyOf(facts({ survivedCounts: { "core/a.ts": 5, "core/b.ts": 1 } }))).not.toBe(
      dedupeKeyOf(before),
    );
    // 报告这次没给位置（`core/b.ts` 一样）：与给了位置的那轮也不同键。
    expect(dedupeKeyOf(facts({ survivedLocations: {} }))).not.toBe(dedupeKeyOf(before));
  });

  test("未过但零存活：两个不同 head、同一 noCoverage 文件集只开一张单（nocov: 键不随 head 变）", () => {
    const noCoverage = (head: string, score: number) =>
      facts({
        head,
        score,
        survivedFiles: [],
        survivedLocations: {},
        survivedCounts: {},
        noCoverageFiles: ["core/c.ts", "core/d.ts"],
      });

    // 字面量：`sha256("no-coverage:core/c.ts\ncore/d.ts")` 的前 12 位（文件集排序后每行一个）。
    expect(dedupeKeyOf(noCoverage(HEAD, 70))).toBe("nocov:5abc2c25f2a2");
    // 换 head、换分数（仍在 break 下面）：同一批没被测到的文件，同一张单。
    expect(dedupeKeyOf(noCoverage("c".repeat(40), 61))).toBe(dedupeKeyOf(noCoverage(HEAD, 70)));
    // 前缀与存活单分开：零存活轮的债在 noCoverage 文件集上，不是 `survivors:`。
    expect(dedupeKeyOf(noCoverage(HEAD, 70))).toStartWith("nocov:");
    // 文件顺序无关：报告换个顺序还是同一批文件。
    expect(
      dedupeKeyOf({ ...noCoverage(HEAD, 70), noCoverageFiles: ["core/d.ts", "core/c.ts"] }),
    ).toBe(dedupeKeyOf(noCoverage(HEAD, 70)));
  });

  test("未过但零存活：noCoverage 文件集换了就是另一个键（反证不是常量键）", () => {
    const noCoverage = (files: readonly string[]) =>
      facts({
        survivedFiles: [],
        survivedLocations: {},
        survivedCounts: {},
        noCoverageFiles: files,
      });

    expect(dedupeKeyOf(noCoverage(["core/c.ts"]))).not.toBe(
      dedupeKeyOf(noCoverage(["core/c.ts", "core/d.ts"])),
    );
  });

  test("没跑成：键 = dryrun:<失败用例名>（digest 首行；换提交不换键）", () => {
    const errored = facts({
      verdict: "error",
      score: null,
      survivedFiles: [],
      error: "DryRunExecutor failed",
      failureDigest: "test/a.test.ts > 算得对\nerror: expected 1 to be 2",
    });

    expect(dedupeKeyOf(errored)).toBe("dryrun:test/a.test.ts > 算得对");
    // 同一个用例名、换个 head：同一个键（同一根因不重开单）。
    expect(dedupeKeyOf({ ...errored, head: "c".repeat(40) })).toBe(dedupeKeyOf(errored));
    // 换用例名：另一个键。
    expect(
      dedupeKeyOf({
        ...errored,
        failureDigest: "test/b.test.ts > 另一起\nerror: boom",
      }),
    ).toBe("dryrun:test/b.test.ts > 另一起");
  });

  test("没跑成且没有 digest：退回错误首行（不编用例名）", () => {
    expect(dedupeKeyOf(facts({ verdict: "error", error: "装配失败：读不到 HEAD" }))).toBe(
      "dryrun:没跑成（装配失败：读不到 HEAD）",
    );
  });

  test("未过但零存活：指纹不含 head 与分数（种子只有 noCoverage 文件集）", () => {
    const noCoverage = (overrides: Partial<TicketFacts>) =>
      facts({
        survivedFiles: [],
        survivedLocations: {},
        survivedCounts: {},
        noCoverageFiles: ["core/c.ts"],
        ...overrides,
      });

    // 字面量：`sha256("no-coverage:core/c.ts")` 的前 12 位。
    expect(fingerprintOf(noCoverage({}))).toBe("e3a406173ea3");
    // 换 head 与分数（分数换成 null）：同一批文件，同一个指纹。
    expect(fingerprintOf(noCoverage({ head: "c".repeat(40), score: null }))).toBe(
      fingerprintOf(noCoverage({})),
    );
    // 文件集为空的零存活轮：种子固定为前缀本身，不再掺 head / 分数。
    expect(fingerprintOf(noCoverage({ noCoverageFiles: [] }))).toBe("c1da6616d25d");
  });

  test("digest 首行首尾有空白：先 trim 再当去重键", () => {
    expect(
      dedupeKeyOf(
        facts({
          verdict: "error",
          score: null,
          survivedFiles: [],
          error: "DryRunExecutor failed",
          failureDigest: "  test/a.test.ts > 算得对  \nerror: boom",
        }),
      ),
    ).toBe("dryrun:test/a.test.ts > 算得对");
  });

  test("追加进条目正文的一轮：时间（东八区）+ 分数 / digest 首行", () => {
    expect(roundLineOf(facts(), NOW)).toBe(
      "- 2026-11-24T11:30:00.000+08:00 分数 70.00%（门槛 break 85），存活文件 2 个（合计 4 个突变体存活）",
    );
    expect(
      roundLineOf(
        facts({
          verdict: "error",
          score: null,
          error: "DryRunExecutor failed",
          failureDigest: "test/a.test.ts > 算得对\nerror: boom",
        }),
        NOW,
      ),
    ).toBe("- 2026-11-24T11:30:00.000+08:00 没跑成：test/a.test.ts > 算得对");
  });
});

describe("目录 slug", () => {
  test("同一 head 上两组不同存活集：slug 不同（否则第二张单必被「目录已存在」拒掉）", () => {
    const first = facts({ survivedFiles: ["core/a.ts"] });
    const second = facts({ survivedFiles: ["core/b.ts"] });

    expect(ticketSlugOf(first)).not.toBe(ticketSlugOf(second));
    expect(ticketSlugOf(first)).toStartWith("mutation-survivors-bbbbbbbbbbbb-");
    // 同一组文件（顺序无关）仍是同一个 slug。
    expect(ticketSlugOf(facts({ survivedFiles: ["core/b.ts", "core/a.ts"] }))).toBe(
      ticketSlugOf(facts({ survivedFiles: ["core/a.ts", "core/b.ts"] })),
    );
  });

  test("异常单（存活集为空）与失败单落在同一个 head：slug 也不同", () => {
    const abnormal = facts({ verdict: "error", score: null, survivedFiles: [], error: "坏 JSON" });

    expect(ticketSlugOf(abnormal)).not.toBe(ticketSlugOf(facts()));
    expect(ticketSlugOf(abnormal)).toStartWith("mutation-survivors-bbbbbbbbbbbb-");
  });

  test("指纹位由去重键派生：同一个键同一个 slug", () => {
    // 字面量：`sha256("survivors:36140d8e6182")` 的前 6 位。
    expect(ticketSlugOf(facts())).toBe("mutation-survivors-bbbbbbbbbbbb-6cad55");
    expect(ticketSlugOf(facts({ base: null }))).toBe(ticketSlugOf(facts()));
  });

  test("同一个 head 上两个不同的干跑根因：键不同，slug 也不同（存活集都为空也一样）", () => {
    const dryrun = (caseName: string) =>
      facts({
        verdict: "error",
        score: null,
        survivedFiles: [],
        error: "DryRunExecutor failed",
        failureDigest: `${caseName}\nerror: boom`,
      });

    expect(dedupeKeyOf(dryrun("test/a.test.ts > 算得对"))).not.toBe(
      dedupeKeyOf(dryrun("test/b.test.ts > 另一起")),
    );
    // 存活集空表相同：slug 若只认存活集就会撞成同一个目录，第二张单被「已存在」拒掉。
    expect(ticketSlugOf(dryrun("test/a.test.ts > 算得对"))).not.toBe(
      ticketSlugOf(dryrun("test/b.test.ts > 另一起")),
    );
  });
});

describe("标题与结论", () => {
  test("未过：标题带分数与存活文件数", () => {
    expect(ticketTitleOf(facts())).toBe(
      "变异未过：分数 70.00%（门槛 break 85），存活文件 2 个（合计 4 个突变体存活）",
    );
  });

  test("多配置：标题说几份未过与它们的名字，不给一个会被误读的合并分", () => {
    expect(conclusionOf(multiFacts())).toBe(
      "分数逐配置：1 份未过（stryker.logo.conf.json），存活文件 1 个（该文件内 2 个突变体存活）",
    );
  });

  test("没跑成：标题带「没跑成」与原因", () => {
    expect(
      ticketTitleOf(
        facts({ verdict: "error", score: null, survivedFiles: [], error: "stryker 没有产出报告" }),
      ),
    ).toBe("变异没跑成：stryker 没有产出报告");
  });

  test("没跑成但连原因都没有：写「原因未知」，不留空括号", () => {
    expect(
      ticketTitleOf(facts({ verdict: "error", score: null, survivedFiles: [], error: null })),
    ).toBe("变异没跑成：原因未知");
  });

  test("未过但报告没给分数（null）：写 n/a，不拿 null 去 toFixed", () => {
    expect(ticketTitleOf(facts({ score: null }))).toBe(
      "变异未过：分数 n/a（门槛 break 85），存活文件 2 个（合计 4 个突变体存活）",
    );
  });

  test("没跑成的原因超长：标题截断到上限，完整原因留在 spec 正文", () => {
    const long = `worktree add 失败：${join("/very/long/absolute/path", "x".repeat(300))}`;
    const errorFacts = facts({ verdict: "error", score: null, survivedFiles: [], error: long });
    const title = ticketTitleOf(errorFacts);

    expect(long.length).toBeGreaterThan(300);
    expect(title.length).toBeLessThanOrEqual(MAX_TITLE_CHARS);
    expect(title).toContain("…");
    // 完整原因不丢：spec 正文照旧整段写（标题只是一行摘要）。
    expect(specTextOf({ facts: errorFacts, id: ID, now: NOW })).toContain(long);
  });

  test("原因正好等于截断上限：原样写，不多缀省略号", () => {
    // 与实现的 `ERROR_REASON_HEAD` 同值（140）：契约是标题 ≤ 200，多数一位就该截。
    const exact = "x".repeat(140);
    const at = (error: string) =>
      ticketTitleOf(facts({ verdict: "error", score: null, survivedFiles: [], error }));

    expect(at(exact)).toBe(`变异没跑成：${exact}`);
    expect(at(`${exact}x`)).toBe(`变异没跑成：${"x".repeat(139)}…`);
  });

  test("单个存活文件：标题与轮次行都写「该文件内 N 个突变体存活」（133 当 1 那次误读的口径）", () => {
    const single = facts({
      survivedFiles: ["core/a.ts"],
      survivedCounts: { "core/a.ts": 133 },
      survivedLocations: {},
    });

    expect(ticketTitleOf(single)).toBe(
      "变异未过：分数 70.00%（门槛 break 85），存活文件 1 个（该文件内 133 个突变体存活）",
    );
    expect(roundLineOf(single, NOW)).toBe(
      "- 2026-11-24T11:30:00.000+08:00 分数 70.00%（门槛 break 85），存活文件 1 个（该文件内 133 个突变体存活）",
    );
  });

  test("任一存活文件没有条数：不写条数（不当 0 求和印假总数）", () => {
    // `core/b.ts` 没有条数：写「合计 3 个突变体存活」就是把缺的当 0 算——与 `survivorLabelOf` 口径不一。
    expect(ticketTitleOf(facts({ survivedCounts: { "core/a.ts": 3 } }))).toBe(
      "变异未过：分数 70.00%（门槛 break 85），存活文件 2 个",
    );
    expect(roundLineOf(facts({ survivedCounts: {} }), NOW)).toBe(
      "- 2026-11-24T11:30:00.000+08:00 分数 70.00%（门槛 break 85），存活文件 2 个",
    );
    expect(conclusionOf(facts({ survivedCounts: { "core/a.ts": 3 } }))).toBe(
      "分数 70.00%（门槛 break 85），存活文件 2 个",
    );
    // 零存活文件时写「存活 0 个文件」：这一支只出现在结论句里（标题另有「存活文件 0 个」的写法）。
    expect(conclusionOf(facts({ survivedFiles: [], survivedCounts: {} }))).toBe(
      "分数 70.00%（门槛 break 85），存活 0 个文件",
    );
  });

  test("分数是 NaN / 没设门槛：不印 NaN", () => {
    expect(ticketTitleOf(facts({ score: Number.NaN, breaking: null }))).toBe(
      "变异未过：分数 n/a（门槛 break 未设），存活文件 2 个（合计 4 个突变体存活）",
    );
  });
});

describe("存活文件的行内写法", () => {
  test("有行号但没有条数：只写 `path:行号`，不缀空括号", () => {
    expect(
      survivorLabelOf(
        facts({ survivedLocations: { "core/c.ts": 40 }, survivedCounts: {} }),
        "core/c.ts",
      ),
    ).toBe("`core/c.ts:40`");
  });

  test("既没行号也没条数：只写带反引号的路径 + 「报告未给位置」", () => {
    expect(
      survivorLabelOf(
        facts({ survivedFiles: ["core/c.ts"], survivedLocations: {}, survivedCounts: {} }),
        "core/c.ts",
      ),
    ).toBe("`core/c.ts`（报告未给位置）");
  });
});

describe("两类条目分开：级别与标签", () => {
  test("没跑成 = 工程阻塞：P1 + mutation,dryrun（存活文件数为 0 也不降级）", () => {
    const errored = facts({
      verdict: "error",
      score: null,
      survivedFiles: [],
      error: "stryker 没有产出报告",
    });

    expect(ticketPriorityOf(errored)).toBe("P1");
    expect(ticketTagsOf(errored)).toStrictEqual(["mutation", "dryrun"]);
  });

  test("未过 = 覆盖债：按存活文件数定 P1/P2，标签 mutation,survivors", () => {
    expect(ticketPriorityOf(facts({ survivedFiles: [] }))).toBe("P2");
    expect(ticketPriorityOf(facts({ survivedFiles: ["core/a.ts", "core/b.ts"] }))).toBe("P2");
    expect(
      ticketPriorityOf(facts({ survivedFiles: ["core/a.ts", "core/b.ts", "core/c.ts"] })),
    ).toBe("P1");
    expect(ticketTagsOf(facts())).toStrictEqual(["mutation", "survivors"]);
  });
});

describe("没跑成的处置纪律（不许直接 cancel）", () => {
  test("条目正文里有处置纪律那句；未过的条目没有", () => {
    const errored = facts({
      verdict: "error",
      score: null,
      survivedFiles: [],
      error: "stryker 没有产出报告",
    });

    const body = ticketBodyOf({ facts: errored, specPath: SPEC_PATH });
    // 逐字：纪律段落前后的空行也是内容（`""` 换成任何字符串都是另一份正文）。
    expect(body).toBe(
      [
        `spec：${SPEC_PATH}`,
        "base → head：aaaaaaaaaaaa → bbbbbbbbbbbb",
        "分数：没跑成（stryker 没有产出报告）",
        "存活文件：（无）",
        "复现：bun run mutate:diff aaaaaaaaaaaa --wait（由编排者 / 人类执行，worker 面门禁会拒）",
        "",
        "## 处置纪律",
        "",
        "- 没跑成的条目不许直接 cancel：要么给根因并修，要么并入同根因的既有条目，关闭理由里写清并入哪一条",
      ].join("\n"),
    );
    expect(ticketBodyOf({ facts: facts(), specPath: SPEC_PATH })).not.toContain("cancel");
  });
});

describe("specTextOf", () => {
  test("未过：整份逐字钉住", () => {
    expect(specTextOf({ facts: facts(), id: ID, now: NOW })).toBe(
      [
        `<!-- change-id: ${ID} created: 2026-11-24T11:30:00.000+08:00 -->`,
        "",
        "# 变异未过：分数 70.00%（门槛 break 85），存活文件 2 个（合计 4 个突变体存活）",
        "",
        "## 本轮",
        "",
        "- base → head：aaaaaaaaaaaa → bbbbbbbbbbbb",
        "- 分数：70.00%（门槛 break 85）",
        "- 结论：未过",
        "- 报告：reports/2026-11-24T11-04-05/mutation.json（机器产物，不要整份读）",
        "",
        "## 存活文件（2 个）",
        "",
        "- `core/a.ts:12`（该文件内 3 个突变体存活）",
        "- `core/b.ts`（报告未给位置；该文件内 1 个突变体存活）",
        "",
        "## 复现",
        "",
        "```sh",
        "bun run mutate:diff aaaaaaaaaaaa --wait",
        "```",
        "",
        "这条命令由编排者 / 人类执行：worker 面会被门禁拒（变异由 `merge` 的 kick 轮验证）。",
        "",
        "## 判定口径",
        "",
        "- 分数 ≥ 门槛 break 即通过；低于门槛或没跑成才开这张单。",
        "- 存活突变体逐条处置：补断言杀掉，或在原地写 `// Stryker disable next-line <Mutator>: <理由>` 豁免（禁止 `disable all`）。",
        "- 这张单只补测试与豁免，不自动修、不自动关单。",
        "",
      ].join("\n"),
    );
  });

  test("多配置：逐配置印分数 / 门槛 / 结论，判定口径改成按每份自己的门槛", () => {
    const text = specTextOf({ facts: multiFacts(), id: ID, now: NOW });

    expect(text).toContain(
      "- 分数：逐配置\n  - stryker.conf.json 分数 93.70% / 门槛 break 90 / 通过\n" +
        "  - stryker.logo.conf.json 分数 85.50% / 门槛 break 95 / 未过",
    );
    expect(text).toContain("- 每份配置按自己的门槛 break 判定：任一份低于门槛、或没跑成就开这张单。");
    expect(text).not.toContain("93.70%（门槛 break");
  });

  test("没跑成：分数写原因、报告写未产生、复现退化成全量", () => {
    const text = specTextOf({
      facts: facts({
        verdict: "error",
        base: null,
        score: null,
        survivedFiles: [],
        error: "worktree add 失败",
        reportPath: "（未产生）",
      }),
      id: ID,
      now: NOW,
    });

    expect(text).toContain("- base → head：（无） → bbbbbbbbbbbb");
    expect(text).toContain("- 分数：没跑成（worktree add 失败）");
    expect(text).toContain("- 结论：没跑成");
    expect(text).toContain("- 报告：（未产生）（机器产物，不要整份读）");
    expect(text).toContain("## 存活文件（0 个）\n\n- （无存活突变体）");
    expect(text).toContain("```sh\nbun run mutate\n```");
  });
});

describe("spec.md 的首行标记", () => {
  test("markedIdOf 能从渲染出来的 spec 认回 changeId（派单闸比的就是这个）", () => {
    expect(markedIdOf(specTextOf({ facts: facts(), id: ID, now: NOW }))).toBe(ID);
  });
});

describe("落后交人（lag）", () => {
  /**
   * 通过轮触发的落后单：分数在门槛之上，`verdict` 被 `pickedFactsOf` 转成 failed，
   * 真正的事实是 `lag`（看护者连续几轮没跟上 main）。
   */
  function lagFacts(overrides: Partial<TicketFacts> = {}): TicketFacts {
    return facts({
      score: 92,
      survivedFiles: [],
      survivedLocations: {},
      survivedCounts: {},
      lag: { rounds: 3, mainHead: "c".repeat(40) },
      ...overrides,
    });
  }

  test("去重键前缀独立：lag:<最后跑的 head>", () => {
    expect(dedupeKeyOf(lagFacts())).toBe(`lag:${HEAD}`);
  });

  test("目录名换成 lag 口径：不叫 mutation-survivors", () => {
    expect(ticketSlugOf(lagFacts())).toStartWith("mutation-lag-bbbbbbbbbbbb-");
    expect(ticketSlugOf(lagFacts())).not.toContain("survivors");
  });

  test("追加行写落后根因，不写分数与存活文件", () => {
    const line = roundLineOf(lagFacts(), NOW);

    expect(line).toContain("2026-11-24T11:30:00.000+08:00 落后：连续 3 轮仍落后");
    expect(line).toContain("main 已到 cccccccccccc");
    expect(line).not.toContain("存活文件");
  });

  test("spec：只有落后与处置口径，不给覆盖债段落", () => {
    const text = specTextOf({ facts: lagFacts(), id: ID, now: NOW });

    expect(text).toContain("# 变异续跑落后：连续 3 轮仍落后");
    expect(text).toContain("- 结论：交人（落后 main）");
    expect(text).toContain("让看护者跟上 `main`");
    // 分数在门槛之上，不能再让人去补断言 / 豁免。
    expect(text).not.toContain("补断言");
    expect(text).not.toContain("只补测试与豁免");
    expect(text).not.toContain("Stryker disable");
    expect(text).not.toContain("## 存活文件");
  });

  test("tasks：标题与任务组换口径，不写存活处置", () => {
    const text = tasksTextOf({ facts: lagFacts(), id: ID });

    expect(text).toContain("# 变异续跑落后：bbbbbbbbbbbb");
    expect(text).toContain(`- 关联 spec：docs/specs/${ID}/spec.md`);
    expect(text).toContain("## 任务组 1：让看护者跟上 main");
    expect(text).toContain("- [ ] 1.1 让看护者跟上 main：连续 3 轮仍落后");
    expect(text).toContain("## 交付前");
    expect(text).not.toContain("补断言");
    expect(text).not.toContain("Stryker disable");
    expect(text).not.toContain("存活处置");
  });

  test("台账正文：首行是根因，不印存活文件与复现", () => {
    const body = ticketBodyOf({ facts: lagFacts(), specPath: SPEC_PATH });

    expect(body).toContain(
      "落后：连续 3 轮仍落后（main 已到 cccccccccccc，最后跑的是 bbbbbbbbbbbb）",
    );
    expect(body).toContain(`spec：${SPEC_PATH}`);
    expect(body).not.toContain("存活文件");
    expect(body).not.toContain("复现");
  });

  test("verdict 保真：通过轮触发的落后单不把 passed 改成 failed", () => {
    const round: RoundFacts = {
      startAt: NOW,
      endAt: NOW,
      base: BASE,
      head: HEAD,
      candidates: [],
      fullLane: false,
      reason: null,
      error: null,
      score: 92,
      breaking: 85,
      tally: null,
      survivedFiles: [],
      survivedLocations: {},
      survivedCounts: {},
      noCoverageFiles: [],
      verdict: "passed",
      pushed: true,
      pushFailure: null,
      reportPath: "reports/x/mutation.json",
    };

    const lagged = lagTicketFactsOf({ facts: round, rounds: 3, mainHead: "c".repeat(40) });

    expect(lagged?.verdict).toBe("passed");
    expect(lagged?.lag).toStrictEqual({ rounds: 3, mainHead: "c".repeat(40) });
  });

  test("通知一行：只要人再踢一轮，不派 worker", () => {
    const prompt = notifyPromptOf({
      facts: lagFacts(),
      specPath: SPEC_PATH,
      changeId: ID,
      ledgerId: "t-1234",
    });

    expect(prompt).toContain(`spec：${SPEC_PATH}`);
    expect(prompt).toContain("让看护者跟上 main 后再踢一轮");
    expect(prompt).toContain("t-1234");
    // 派 worker 去跑一遍 gates 就关单，是这条单最坏的结局：通知里不能出现派单建议。
    expect(prompt).not.toContain("worker_start");
    expect(prompt).not.toContain("taskRef");
  });
});

describe("tasksTextOf", () => {
  test("未过：每个存活文件一条 `- [ ]`，末尾有 `## 交付前`", () => {
    expect(tasksTextOf({ facts: facts(), id: ID })).toBe(
      [
        "# 变异存活处置：bbbbbbbbbbbb",
        "",
        `- 关联 spec：docs/specs/${ID}/spec.md`,
        "",
        "## 任务组 1：逐个存活文件补断言或豁免",
        "",
        "- [ ] 1.1 `core/a.ts:12`（该文件内 3 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免",
        "- [ ] 1.2 `core/b.ts`（报告未给位置；该文件内 1 个突变体存活）：补断言杀掉存活突变体，或写 `// Stryker disable next-line <Mutator>: <理由>` 豁免",
        "",
        "## 交付前",
        "",
        "- [ ] `bun run gates` 全绿",
        "",
      ].join("\n"),
    );
  });

  test("没跑成且没有存活文件：任务改成「先让这一轮跑成」，后接 digest 首行", () => {
    expect(
      tasksTextOf({
        facts: facts({
          verdict: "error",
          survivedFiles: [],
          error: "stryker 没有产出报告",
          failureDigest: "test/a.test.ts > 算得对\nerror: expected 1 to be 2",
        }),
        id: ID,
      }),
    ).toContain("- [ ] 1.1 先让这一轮跑成：test/a.test.ts > 算得对");
  });

  test("digest 首行首尾有空白：tasks 首条用 trim 后的用例名", () => {
    expect(
      tasksTextOf({
        facts: facts({
          verdict: "error",
          survivedFiles: [],
          error: "stryker 没有产出报告",
          failureDigest: "  test/a.test.ts > 算得对  \nerror: boom",
        }),
        id: ID,
      }),
    ).toContain("- [ ] 1.1 先让这一轮跑成：test/a.test.ts > 算得对");
  });

  test("没跑成且 digest 取不到：写「digest 不可用」，不留空、不抛", () => {
    expect(
      tasksTextOf({
        facts: facts({ verdict: "error", survivedFiles: [], error: "stryker 没有产出报告" }),
        id: ID,
      }),
    ).toContain("- [ ] 1.1 先让这一轮跑成：digest 不可用");
  });

  test("未过但没有存活突变体（只有 noCoverage）：任务改成补覆盖", () => {
    expect(tasksTextOf({ facts: facts({ survivedFiles: [] }), id: ID })).toContain(
      "- [ ] 1.1 补覆盖：本轮没有存活突变体，分数低于门槛来自 noCoverage",
    );
  });
});

describe("台账正文与通知一行", () => {
  test("正文带 spec 路径 / base..head / 存活文件名 / 复现", () => {
    expect(ticketBodyOf({ facts: facts(), specPath: SPEC_PATH })).toBe(
      [
        `spec：${SPEC_PATH}`,
        "base → head：aaaaaaaaaaaa → bbbbbbbbbbbb",
        "分数：70.00%（门槛 break 85）",
        "存活文件：core/a.ts、core/b.ts",
        "复现：bun run mutate:diff aaaaaaaaaaaa --wait（由编排者 / 人类执行，worker 面门禁会拒）",
      ].join("\n"),
    );
  });

  test("未过但有 digest 残留：正文仍走分数行（digest 只属没跑成那一支）", () => {
    const body = ticketBodyOf({
      facts: facts({ failureDigest: "test/a.test.ts > 算得对\nerror: boom" }),
      specPath: SPEC_PATH,
    });

    expect(body).toContain("分数：70.00%（门槛 break 85）");
    expect(body).not.toContain("没跑成");
  });

  test("没跑成但没有 digest：分数行只写原因，不缀一行 undefined", () => {
    const body = ticketBodyOf({
      facts: facts({
        verdict: "error",
        score: null,
        survivedFiles: [],
        error: "stryker 没有产出报告",
      }),
      specPath: SPEC_PATH,
    });

    expect(body.split("\n")[2]).toBe("分数：没跑成（stryker 没有产出报告）");
  });

  test("多配置：正文逐配置印分数 / 门槛 / 结论", () => {
    const body = ticketBodyOf({ facts: multiFacts(), specPath: SPEC_PATH });

    expect(body).toContain(
      "分数：逐配置\n  - stryker.conf.json 分数 93.70% / 门槛 break 90 / 通过\n" +
        "  - stryker.logo.conf.json 分数 85.50% / 门槛 break 95 / 未过",
    );
  });

  test("没有存活文件时正文写（无）", () => {
    const body = ticketBodyOf({
      facts: facts({ verdict: "error", score: null, survivedFiles: [] }),
      specPath: SPEC_PATH,
    });

    expect(body).toContain("存活文件：（无）");
    // `error` 为 null 时 `scoreLine` 的兜底文案（第 169 行，与 `conclusionOf` 那条不是同一处）。
    expect(body.split("\n")[2]).toBe("分数：没跑成（原因未知）");
  });

  test("没跑成且有 digest：正文整段念真因，标题仍是一句话", () => {
    const digest = [
      "scripts/x.test.ts > kvFor > 名字",
      "error: expect(received).toContain(expected)",
      'Expected to contain: "foreman.url"',
      'Received: "foreman KV 读不到：不该发请求"',
    ].join("\n");
    const errorFacts = facts({
      verdict: "error",
      score: null,
      survivedFiles: [],
      error: "stryker 没有产出报告",
      failureDigest: digest,
    });

    expect(ticketBodyOf({ facts: errorFacts, specPath: SPEC_PATH })).toContain(
      `分数：没跑成（stryker 没有产出报告\n${digest}）`,
    );
    expect(ticketTitleOf(errorFacts)).toBe("变异没跑成：stryker 没有产出报告");
  });

  test("通知一行：结论 + spec 路径 + worker_start 的三个参数", () => {
    expect(
      notifyPromptOf({ facts: facts(), specPath: SPEC_PATH, changeId: ID, ledgerId: "t-1234" }),
    ).toBe(
      `变异未过：分数 70.00%（门槛 break 85），存活文件 2 个（合计 4 个突变体存活）。spec：${SPEC_PATH}。` +
        `建议动作：worker_start（changeId ${ID}，taskRef ${TICKET_TASK_REF}，ledgerId t-1234）`,
    );
  });
});

describe("新铸的 tasks.md 能直接派单（需求 6）", () => {
  test("taskRef 用组号，能过派单的两道校验", () => {
    expect(ID).toMatch(/^\d{2}-\d{2}T\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/u);
    expect(TICKET_TASK_REF).toMatch(/^\d+(?:\.\d+)*$/u);
  });

  test("tasks.md 每条任务都带 `1.n` 编号，组标题带组号", () => {
    const text = tasksTextOf({ facts: facts(), id: ID });
    const refs = [...text.matchAll(/^- \[ \] (\d+(?:\.\d+)*) /gmu)].map((match) => match[1]);
    const boxes = [...text.matchAll(/^- \[ \] /gmu)];

    expect(refs).toStrictEqual(["1.1", "1.2"]);
    // 交付前那一条不是组内任务，所以只有两条带 ref。
    expect(boxes).toHaveLength(3);
    expect(text).toContain("## 任务组 1：逐个存活文件补断言或豁免");
    // 交付前那条没有编号：它不是任务组里的活，派单只认组内 ref。
    expect(text).toContain("- [ ] `bun run gates` 全绿");
  });
});
