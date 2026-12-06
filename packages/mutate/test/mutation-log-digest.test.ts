import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import {
  DIGEST_MAX_LINES,
  digestOf,
  readDigest,
  unattributedFailureText,
  unattributedFailures,
} from "../src/mutation-log-digest.js";

/** 真实现场 `reports/2026-11-25T07-58-32/stryker.log` 的 `kvFor` 段（ANSI 原样保留）。 */
const REAL_LOG = [
  '\x1b[32m07:58:33 (39437) INFO DryRunExecutor\x1b[39m Starting initial test run (bun test runner with "perTest" coverage analysis). This may take a while.',
  "\x1b[91m07:59:01 (39437) ERROR DryRunExecutor\x1b[39m One or more tests failed in the initial test run:",
  "\tscripts/mutate-kick.test.ts > kvFor > 配了 foreman.url：用那个地址；没配：读与写都退化并说明",
  '\t\t734 |       expect(await kv.read()).toStrictEqual({ value: "sha1", failure: null });',
  "735 | ",
  '\t\t736 |       const bare = mkdtempSync(join(tmpdir(), "mutate-kv-bare-"));',
  "\t\t737 |       try {",
  '\t\t738 |         const empty = kvFor(bare, () => Promise.reject(new Error("不该发请求")));',
  '\t\t739 |         expect((await empty.read()).failure).toContain("foreman.url");',
  "                                                   ^",
  "error: expect(received).toContain(expected)",
  "",
  'Expected to contain: "foreman.url"',
  'Received: "foreman KV 读不到：不该发请求"',
  "",
  "      at <anonymous> (/Users/xmli/me/code/foreman/.stryker-tmp/sandbox/scripts/mutate-kick.test.ts:739:46)",
  "\x1b[91m07:59:01 (39437) ERROR Stryker\x1b[39m There were failed tests in the initial test run.",
].join("\n");

describe("digestOf", () => {
  test("真实 dry-run 失败段：抽用例名 + 首行错误 + Expected/Received", () => {
    const digest = digestOf(REAL_LOG);

    expect(digest).toBe(
      [
        "scripts/mutate-kick.test.ts > kvFor > 配了 foreman.url：用那个地址；没配：读与写都退化并说明",
        "error: expect(received).toContain(expected)",
        'Expected to contain: "foreman.url"',
        'Received: "foreman KV 读不到：不该发请求"',
      ].join("\n"),
    );
    expect(digest).not.toContain("\x1b");
    expect(digest?.split("\n").length).toBeLessThanOrEqual(DIGEST_MAX_LINES);
  });

  test("干跑超时（无 error 行）：用例名 + 超时行 + ConfigError 也收进块", () => {
    const log = [
      "\x1b[91m16:31:07 (50123) ERROR DryRunExecutor\x1b[39m One or more tests failed in the initial test run:",
      "  orch/core/ask-bash.test.ts > fast path > 耗时对比：同一批简单命令，开 fast path 明显快于关掉",
      "    ^ this test timed out after 20000ms.",
      "ConfigError: There were failed tests in the initial test run.",
      "    at DryRunExecutor.validateResultCompleted (3-dry-run-executor.js:65:27)",
    ].join("\n");

    expect(digestOf(log)).toBe(
      [
        "orch/core/ask-bash.test.ts > fast path > 耗时对比：同一批简单命令，开 fast path 明显快于关掉",
        "^ this test timed out after 20000ms.",
        "ConfigError: There were failed tests in the initial test run.",
      ].join("\n"),
    );
  });

  test("格式变了退到「最后一段 ERROR + 其后 5 行」（日志行带时间戳）", () => {
    const log = [
      "\x1b[32m07:58:33 (39437) INFO Stryker\x1b[39m 开跑",
      "\x1b[91m07:58:34 (39437) ERROR Stryker\x1b[39m 第一段错误",
      "细节一",
      "",
      "\x1b[91m07:59:01 (39437) ERROR Stryker\x1b[39m There were failed tests in the initial test run.",
      "file:///x/3-dry-run-executor.js:65",
      "    throw new ConfigError('There were failed tests in the initial test run.');",
      "    at DryRunExecutor.validateResultCompleted (x.js:65:27)",
      "    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
      "    at async WorkItem.execute (x.js:34:28)",
      "尾声",
    ].join("\n");

    const digest = digestOf(log);

    expect(digest?.split("\n")[0]).toBe(
      "ERROR Stryker There were failed tests in the initial test run.",
    );
    expect(digest).toContain("file:///x/3-dry-run-executor.js:65");
    expect(digest?.split("\n").length).toBeLessThanOrEqual(6);
    expect(digest).not.toContain("尾声");
    expect(digest).not.toContain("07:59:01");
  });

  test("最后一段 ERROR 只有一行：继续往前找有内容的块", () => {
    const log = [
      "08:00:00 (1) ERROR CompileError 编译失败",
      "08:00:01 (1) INFO Stack 细节一",
      "08:00:02 (1) INFO 填充二",
      "08:00:03 (1) INFO 填充三",
      "08:00:04 (1) INFO 填充四",
      "08:00:05 (1) INFO 填充五",
      "08:00:06 (1) INFO 填充六",
      "08:00:07 (1) INFO 填充七",
      "08:00:08 (1) ERROR Stryker 收尾",
    ].join("\n");

    const digest = digestOf(log);

    expect(digest?.split("\n")[0]).toBe("ERROR CompileError 编译失败");
    expect(digest?.split("\n")).toHaveLength(6);
    expect(digest).not.toContain("ERROR Stryker 收尾");
  });

  test("乱码 / 空 / 只有一行 ERROR：不抛，返回 undefined", () => {
    expect(digestOf("\u0000\u0001 乱码 ??")).toBeUndefined();
    expect(digestOf("")).toBeUndefined();
    expect(digestOf("   \n\n")).toBeUndefined();
    expect(digestOf("ERROR")).toBeUndefined();
  });

  test("取值：空日志 / 空行日志 → undefined，正常日志 → digest（不靠空日志早退）", () => {
    // 删掉早退后这两条走的是真解析：空串 → 一串空行，没有 dry-run 段也没有 `ERROR` 行。
    expect(digestOf("")).toBeUndefined();
    expect(digestOf("\n\n\n")).toBeUndefined();
    expect(digestOf("   \n\t\n ")).toBeUndefined();

    expect(digestOf(REAL_LOG)).toBe(
      [
        "scripts/mutate-kick.test.ts > kvFor > 配了 foreman.url：用那个地址；没配：读与写都退化并说明",
        "error: expect(received).toContain(expected)",
        'Expected to contain: "foreman.url"',
        'Received: "foreman KV 读不到：不该发请求"',
      ].join("\n"),
    );
  });

  test("dry-run 段没有 error 行：退到退路，不抛", () => {
    const noErrorLine = [
      "ERROR DryRunExecutor One or more tests failed in the initial test run:",
      "\tscripts/x.test.ts > case > 名字",
      "\t\t1 | expect(true).toBe(false);",
    ].join("\n");

    const digest = digestOf(noErrorLine);

    expect(digest?.split("\n")[0]).toBe(
      "ERROR DryRunExecutor One or more tests failed in the initial test run:",
    );
    expect(digest).toContain("scripts/x.test.ts > case > 名字");
  });

  test("多条失败用例：按行数上限收住", () => {
    const block = (name: string): string[] => [
      `\tscripts/x.test.ts > ${name}`,
      "error: expect(received).toBe(expected)",
      "Expected: 1",
      "Received: 2",
      "",
    ];
    const log = [
      "ERROR DryRunExecutor One or more tests failed in the initial test run:",
      ...block("a"),
      ...block("b"),
      ...block("c"),
    ].join("\n");

    const digest = digestOf(log);

    expect(digest?.split("\n").length).toBeLessThanOrEqual(DIGEST_MAX_LINES);
    expect(digest).toContain("scripts/x.test.ts > a");
    expect(digest).toContain("scripts/x.test.ts > b");
  });

  test("块内续行带缩进：收进来时去掉行首空白", () => {
    const log = [
      "ERROR DryRunExecutor One or more tests failed in the initial test run:",
      "\tscripts/x.test.ts > case > 名字",
      "error: boom",
      "\tExpected: 1",
      "\tReceived: 2",
    ].join("\n");

    expect(digestOf(log)).toBe(
      ["scripts/x.test.ts > case > 名字", "error: boom", "Expected: 1", "Received: 2"].join("\n"),
    );
  });

  test("块内续行含 ` > ` 不当用例首行：`^` 锚点不能放宽", () => {
    const log = [
      "ERROR DryRunExecutor One or more tests failed in the initial test run:",
      "scripts/x.test.ts > case > 名字",
      "error: boom",
      '  Expected: "a > b"',
      "  Received: 1",
    ].join("\n");

    // 去掉 `^` 的突变体会把 `Expected: "a > b"` 当成新用例首行，块被截到只剩两行。
    expect(digestOf(log)).toBe(
      ["scripts/x.test.ts > case > 名字", "error: boom", 'Expected: "a > b"', "Received: 1"].join(
        "\n",
      ),
    );
  });

  test("用例首行首 token 多字符也算：`\\S+` 的 `+` 不能删", () => {
    const log = [
      "ERROR DryRunExecutor One or more tests failed in the initial test run:",
      "ab > c",
      "error: boom",
    ].join("\n");

    // `^\S > \S` 只认单字符首 token，会把 `ab > c` 漏掉、整段退回退路的 3 行。
    expect(digestOf(log)).toBe(["ab > c", "error: boom"].join("\n"));
  });

  test("栈帧样行 `at > …` 也不算用例首行：`at ` 前缀判据不能放宽", () => {
    const log = [
      "ERROR DryRunExecutor One or more tests failed in the initial test run:",
      "scripts/x.test.ts > case 甲",
      "error: 甲错",
      "at > 帧 (x.ts:1:1)",
      "error: 乙错",
    ].join("\n");

    expect(digestOf(log)).toBe(["scripts/x.test.ts > case 甲", "error: 甲错"].join("\n"));
  });

  test("起点：只有 `failed` 字样、没有 DryRunExecutor 的行不当起点", () => {
    const log = [
      "07:59:01 (1) ERROR Stryker There were failed tests in the initial test run.",
      "scripts/x.test.ts > case > 名字",
      "error: boom",
    ].join("\n");

    expect(digestOf(log)).toBe(
      [
        "ERROR Stryker There were failed tests in the initial test run.",
        "scripts/x.test.ts > case > 名字",
        "error: boom",
      ].join("\n"),
    );
  });

  test("起点：DryRunExecutor 行没写 failed 也不当起点", () => {
    const log = [
      "07:59:01 (1) ERROR DryRunExecutor 干跑开始",
      "scripts/x.test.ts > case > 名字",
      "error: boom",
    ].join("\n");

    expect(digestOf(log)).toBe(
      ["ERROR DryRunExecutor 干跑开始", "scripts/x.test.ts > case > 名字", "error: boom"].join(
        "\n",
      ),
    );
  });

  test("没有 DryRunExecutor 段：像用例的行也不进优先口径", () => {
    const log = [
      "07:59:01 (1) ERROR Stryker 收尾",
      "scripts/x.test.ts > case > 名字",
      "error: boom",
    ].join("\n");

    expect(digestOf(log)).toBe(
      ["ERROR Stryker 收尾", "scripts/x.test.ts > case > 名字", "error: boom"].join("\n"),
    );
  });

  test("干跑段：块尾的栈帧行不会被当成新用例的首行", () => {
    const log = [
      "ERROR DryRunExecutor One or more tests failed in the initial test run:",
      "scripts/x.test.ts > case 甲",
      "error: 甲错",
      "    at <anonymous> (x.ts:1:1)",
      "error: 乙错",
    ].join("\n");

    expect(digestOf(log)).toBe(["scripts/x.test.ts > case 甲", "error: 甲错"].join("\n"));
  });

  test("退路：末尾只剩空行时继续往前找", () => {
    const log =
      [
        "08:00:00 (1) ERROR CompileError 编译失败",
        "08:00:01 (1) INFO Stack 细节一",
        "08:00:02 (1) INFO 填充二",
        "08:00:03 (1) INFO 填充三",
        "08:00:04 (1) INFO 填充四",
        "08:00:05 (1) INFO 填充五",
        "08:00:08 (1) ERROR Stryker 收尾",
      ].join("\n") + "\n";

    const digest = digestOf(log);

    expect(digest?.split("\n")[0]).toBe("ERROR CompileError 编译失败");
    expect(digest?.split("\n")).toHaveLength(6);
  });

  test("退路：块内行去掉行首缩进", () => {
    const log = ["08:00:00 (1) ERROR CompileError 编译失败", "    at x (x.ts:1:1)"].join("\n");

    expect(digestOf(log)).toBe("ERROR CompileError 编译失败\nat x (x.ts:1:1)");
  });

  test("退路：`ERROR` 行加一行细节就算有信息", () => {
    const log = ["08:00:00 (1) ERROR CompileError 编译失败", "细节一"].join("\n");

    expect(digestOf(log)).toBe("ERROR CompileError 编译失败\n细节一");
  });
});

describe("digestOf：runner 的干跑完整性检查失败", () => {
  /**
   * 真实现场 `reports/2026-11-30T23-19-14/stryker.log` 的形状：完整性检查的 ERROR、
   * `DryRunExecutor` 的收尾、`Stryker` 的「Something went wrong」三层都有，没有一条用例名。
   */
  const COMPLETENESS_LOG = [
    '\x1b[32m23:19:16 (5683) INFO DryRunExecutor\x1b[39m Starting initial test run (bun test runner with "perTest" coverage analysis). This may take a while.',
    "\x1b[91m23:21:03 (6217) ERROR BunTestRunner\x1b[39m stryker-bun-runner: dry run data-completeness check failed — bun's console summary reported 1 failing test(s), but none of them could be attributed to an individual test — a whole spec file that fails to load (e.g. an unresolvable import) produces exactly this shape. Last 500 chars of stderr:",
    "(pass) THEMES ↔ styles.css 的选择器组 > 每个主题（默认主题除外）都有同名 [data-theme] 组 [0.05ms]",
    "",
    "1 tests failed:",
    " 4459 pass",
    " 1 fail",
    "Ran 4460 tests across 224 files. [106.35s]",
    "\x1b[91m23:21:03 (5683) ERROR DryRunExecutor\x1b[39m One or more tests resulted in an error:",
    "\tstryker-bun-runner: dry run data-completeness check failed — bun's console summary reported 1 failing test(s)",
    "\x1b[91m23:21:03 (5683) ERROR Stryker\x1b[39m Unexpected error occurred while running Stryker Error: Something went wrong in the initial test run",
    "    at DryRunExecutor.validateResultCompleted (3-dry-run-executor.js:76:15)",
  ].join("\n");

  test("真实现场：念一行真因，不念 `ERROR Stryker … initial test run` 那段收尾", () => {
    const digest = digestOf(COMPLETENESS_LOG);

    expect(digest).toBe(
      "dry run 失败：bun 数出 1 个失败测试，但归不到任何用例（多半是某个测试文件加载失败，例如 import 解析不到）",
    );
    expect(digest).not.toContain("ERROR Stryker");
  });

  test("无条数时：照实转述 runner 的第一段原因，不念成 import 问题", () => {
    // runner 的 `findDryRunDataLoss` 另一条判据：某个测试 `process.exit` 或进程崩了，bun 没打测试总结。
    const noSummary =
      "dry run data-completeness check failed — bun printed no test summary (no ' N pass' or ' N fail' lines): " +
      "the test process most likely exited before it finished, for example because a test or hook called " +
      "process.exit, or because it crashed, so the tests after that point never ran and their results and " +
      "coverage are missing. Completing this dry run would hand Stryker test results or coverage that are " +
      "silently missing or credited to the wrong tests, so it is reported as an error instead";
    const digest = digestOf(`ERROR BunTestRunner stryker-bun-runner: ${noSummary}`);

    expect(digest?.startsWith("dry run 失败：bun printed no test summary")).toBe(true);
    // 不禁猜测：没有「reported N failing test(s)」就不该提 import。
    expect(digest).not.toContain("import 解析不到");
    // 尾巴与固定套话不进 digest。
    expect(digest).not.toContain("Completing this dry run");
  });

  test("不同根因不同首行（开单去重键靠它分开）", () => {
    const head = (reason: string) =>
      digestOf(
        `ERROR BunTestRunner stryker-bun-runner: dry run data-completeness check failed — ${reason}`,
      );

    const earlyExit = head(
      "bun printed no test summary (no ' N pass' or ' N fail' lines): the test process most likely exited before it finished",
    );
    const counts = head(
      "bun's summary counts 12 passing test(s), but the Bun inspector reported 11: test events were lost or merged on the way from bun to the runner",
    );
    const coverage = head(
      "the coverage preload recorded 7 per-test coverage key(s), one per test run (retries included), but the Bun inspector reported 6 test start(s)",
    );

    expect(new Set([earlyExit, counts, coverage]).size).toBe(3);
    expect(counts?.startsWith("dry run 失败：bun's summary counts 12 passing")).toBe(true);
    expect(coverage?.startsWith("dry run 失败：the coverage preload recorded 7")).toBe(true);
  });

  test("多条原因：只取第一段（后续连带说明不进首行）", () => {
    const digest = digestOf(
      "ERROR BunTestRunner stryker-bun-runner: dry run data-completeness check failed — " +
        "1 test(s) started but never reported a result: their TestReporter.end events were lost; " +
        "the inspector WebSocket also closed unexpectedly (close code=1006 reason=…), which is routine on its own",
    );

    expect(digest).toBe(
      "dry run 失败：1 test(s) started but never reported a result: their TestReporter.end events were lost",
    );
  });

  test("切不出原因（只有开头）：不猜，退给下一档念 ERROR 原文", () => {
    const log = [
      "ERROR BunTestRunner stryker-bun-runner: dry run data-completeness check failed",
      "ERROR Stryker Unexpected error occurred while running Stryker",
    ].join("\n");
    const digest = digestOf(log);

    expect(digest).toContain("ERROR Stryker Unexpected error occurred");
    expect(digest).not.toContain("dry run 失败：");
  });

  test("原因超长：截到上限并缀省略号，不把台账撑爆", () => {
    const digest = digestOf(
      `ERROR BunTestRunner stryker-bun-runner: dry run data-completeness check failed — ${"x".repeat(400)}. Completing this dry run would hand Stryker`,
    );

    expect(digest).toBe(`dry run 失败：${"x".repeat(119)}…`);
  });

  test("原因正好等于上限：原样转述，不多缀省略号", () => {
    const exact = "x".repeat(120);
    const digest = digestOf(
      `ERROR BunTestRunner stryker-bun-runner: dry run data-completeness check failed — ${exact}. Completing this dry run would hand Stryker`,
    );

    // `<=` 改成 `<` 的突变体会把这一段截成 119 字 + 省略号。
    expect(digest).toBe(`dry run 失败：${exact}`);
  });

  test("这条不是干跑失败：日志里没有这句时照旧走另两档", () => {
    expect(
      digestOf("INFO DryRunExecutor Initial test run succeeded. Ran 2916 tests."),
    ).toBeUndefined();
  });
});

describe("readDigest", () => {
  test("日志不存在 / 读不动：不抛，返回 undefined", () => {
    const dir = mkdtempSync(join(tmpdir(), "digest-"));
    try {
      expect(readDigest(join(dir, "missing.log"))).toBeUndefined();
      expect(readDigest(dir)).toBeUndefined();

      const logPath = join(dir, "stryker.log");
      writeFileSync(logPath, REAL_LOG);
      expect(readDigest(logPath)).toContain('Expected to contain: "foreman.url"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("unattributedFailures", () => {
  /** 真实现场 `reports/2026-11-25T15-19-40/stryker.log` 的那条 WARN（ANSI 与时间戳都原样）。 */
  const GHOST_LOG = [
    "\x1b[33m15:20:21 (35579) WARN BunTestRunner\x1b[39m Bun exited with code 0 and its console output reported 3 failed test(s), but no failing test could be identified from inspector or console data.",
    "\x1b[32m15:20:21 (35061) INFO DryRunExecutor\x1b[39m Initial test run succeeded. Ran 2916 tests in 39 seconds (net 38609 ms, overhead 969 ms).",
  ].join("\n");

  test("真实现场：念出 N（ANSI 与时间戳前缀不挡路）", () => {
    expect(unattributedFailures(GHOST_LOG)).toBe(3);
  });

  test("干净日志 / `0 fail` / 空日志：没有矛盾就 undefined（不编数字）", () => {
    expect(unattributedFailures("")).toBeUndefined();
    expect(
      unattributedFailures("  2916 pass\n 0 fail\nRan 2916 tests across 153 files."),
    ).toBeUndefined();
    expect(
      unattributedFailures(
        "Bun exited with code 0 and its console output reported 0 failed test(s)",
      ),
    ).toBeUndefined();
    // 干跑真失败（退出码非 0）不是「自相矛盾」：那是另一条路，由 digest 念。
    expect(
      unattributedFailures(
        "ERROR DryRunExecutor One or more tests failed in the initial test run:",
      ),
    ).toBeUndefined();
  });
});

describe("unattributedFailureText", () => {
  test("一句话判据：带上条数、病因与「分数可能偏高」的后果", () => {
    const text = unattributedFailureText(3);

    expect(text).toContain("3 个失败测试");
    expect(text).toContain("bun 退出码 0");
    expect(text).toContain("归不到任何用例");
    expect(text).toContain("killedBy 为空的 Killed");
    expect(text.includes("\n")).toBe(false);
  });
});
