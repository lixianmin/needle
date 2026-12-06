/**
 * 从 stryker 的原始日志里抽两件事：「变异没跑成」的真因，与「dry run 自相矛盾」的幽灵失败条数。
 *
 * 只在人看的地方写「没有产出报告」，真因就留在 `reports/<时刻>/stryker.log` 里，每次都要人工翻；
 * 这条纯函数把真因提上来，摘要与台账条目直接念。
 *
 * 第二件事（`unattributedFailures`）：bun 退出码 0，runner 的控制台解析却数出 N 个失败测试。
 * 分数本身不受它影响，但同一批幽灵行能把「没有证据」的突变体记成 Killed（见该函数的注释）。
 *
 * 解析口径（spec `11-25T08-12-mutation-dryrun-digest-b`）：
 * 1. `stryker-bun-runner` 的干跑完整性检查失败先认：这种失败没有用例名，另两档都抽不到真因。
 *    里面再分两支：有「reported N failing test(s)」就念「归不到用例 / 多半是 import 解析不到」，
 *    没有就照实转述 `failed — ` 之后的第一段原因（runner 的其它判据与 import 无关）。
 * 2. 其次认 `DryRunExecutor` 的干跑失败段：`<file> > <test name>` 后跟代码框与 `error: …`
 *    （或每测超时的 `^ this test timed out …` / `ConfigError: …`），再收 Expected / Received 那几行。
 * 3. 格式变了就退回「最后一段以 `ERROR` 开头的行 + 其后 5 行」。
 * 4. 任何解析失败都不抛：返回 `undefined`，由调用方退回旧文案。
 */

import { readFileSync } from "node:fs";

/** 摘要里的硬上限：超过 10 行就不是摘要了。 */
export const DIGEST_MAX_LINES = 10;

/** 退路只收 `ERROR` 那一行加其后 5 行（spec 定的口径）。 */
const FALLBACK_TAIL = 5;

/** ANSI 颜色转义：日志是终端输出，不去掉的话 digest 会带乱码。 */
// 转义符 0x1b 用 `fromCharCode` 拼出来：字面量控制字符过不了 `no-control-regex`。
const ANSI = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[A-Za-z]`, "g");

/** 干跑失败段的开头：stryker 每一条失败测试都从这一行开始。 */
const DRY_RUN_HEADER = "ERROR DryRunExecutor";

/** `error:` / 每测超时 / stryker 自己的 ConfigError 都是「首行错误」的起点。 */
const ERROR_LINE = /^(error:|\^ this test timed out|ConfigError:)/i;

/** 栈帧行：错误正文到此为止。 */
const STACK_LINE = /^\s*at /;

/**
 * `stryker-bun-runner` 的干跑完整性检查失败（固定开头）。
 *
 * 这一档后面跟的**不一定**是「归不到用例」：runner 的 `findDryRunDataLoss` 还有别的判据
 * （bun 没打测试总结、status 计数不符、coverage 键与执行序不符、未知覆盖率 id……），
 * 它们与 import 无关。所以这段只负责把开头切下来，具体念哪一句看首段原因（见
 * {@link completenessDigest}）。这条路上 bun 只给出原因句、没有用例名，所以
 * {@link dryRunDigest} 与 {@link fallbackDigest} 都抽不到真因，后者只会念
 * `ERROR Stryker … Something went wrong in the initial test run` 这段没用的收尾。
 */
const COMPLETENESS_FAILURE = /dry run data-completeness check failed/u;

/**
 * 开头与原因之间的分隔符：`failed — `。
 *
 * 用字符串而不用正则：原因句里含 `(no ' N pass' or ' N fail' lines)` 这类括号与引号，
 * 把分隔符当一个普通子串更不容易写错。
 */
const COMPLETENESS_SEPARATOR = "failed — ";

/**
 * 第一段原因的终点。三处来源：
 *
 * - `; `：runner 用 `; ` 拼多条原因（后续几条是连带说明）；
 * - `. Completing this dry run`：runner 的固定套话（一条原因之后直接接这个尾巴）；
 * - `. Last 500 chars`：“归不到用例”那一句自己带的 stderr 尾巴的开头（换行后是 500 字的 stderr）。
 *
 * 只取第一段：把连带说明拼进来会让「不同根因」共用同一行、因而共用同一个开单去重键
 * （`dedupeKeyOf` 的 `dryrun:<首行>`）。
 */
const COMPLETENESS_REASON_END = /; |\. Completing this dry run|\. Last 500 chars/u;

/** 同一句里的条数：`reported 1 failing test(s)`。 */
const COMPLETENESS_COUNT = /reported (\d+) failing test\(s\)/u;

/**
 * 照实转述时一段原因的长度上限（含省略号）。
 *
 * 定成 120 的理由：这段首行会进 tasks 首条、台账正文与去重键，也会进标题（标题硬上限 200，
 * 「变异没跑成：」与后缀已占几十字）；runner 的原因句多在 200–400 字，截到 120 仍能分辨根因
 * （每类原因的数字/关键词都在前 60 字），又不把台账撑爆。
 */
const COMPLETENESS_REASON_MAX = 120;

/** 照实转述的固定前缀：与「bun 数出 N 个失败测试」那一句共用「dry run 失败：」。 */
const COMPLETENESS_PREFIX = "dry run 失败：";

/** 条数抽到时的那一句：把「归不到用例」与最常见的真因一起说出来。 */
const COMPLETENESS_TEXT =
  "dry run 失败：bun 数出 %s 个失败测试，但归不到任何用例（多半是某个测试文件加载失败，例如 import 解析不到）";

/** 退路认的 `ERROR` 行（stryker 的日志行带 `HH:MM:SS (pid) ` 前缀，`cleanLines` 已经剥掉）。 */
const FALLBACK_START = /^\s*ERROR\b/;

/** stryker 日志行的时间戳前缀：`07:59:01 (39437) `。 */
const LOG_PREFIX = /^\d{2}:\d{2}:\d{2} \(\d+\) /;

/** 去掉 ANSI、时间戳与行尾空白；`\r\n` 也按行处理。 */
function cleanLines(log: string): string[] {
  const lines = log.replace(ANSI, "").split(/\r?\n/);

  // Stryker disable next-line MethodExpression: 消费点都自 trim 或容忍行首空白，trimEnd 换 trimStart 不改输出
  return lines.map((line) => line.replace(LOG_PREFIX, "").trimEnd());
}

/**
 * 失败测试段的首行（`<file> > <test name>`），代码框与箭头行不算。
 *
 * `^` 锚点不能删：`text` 只保证没有首尾空白，块内续行（如 `Expected: "a > b"`）里也有 ` > `，
 * 去掉锚点会把这类续行当成新用例首行、把前一个块截断。去掉锚点的突变体由用例
 * 「块内续行含 ` > ` 不当用例首行」杀掉。
 */
function isTestHeader(line: string): boolean {
  const text = line.trim();

  return !text.startsWith("at ") && !text.includes("|") && /^\S+ > \S/.test(text);
}

/** 一段失败用例：首行用例名 + `error:` 起的目标行；`next` 是段尾（下一个用例或栈帧）。 */
interface DigestBlock {
  readonly lines: readonly string[];
  readonly next: number;
}

/** 从用例名那一行往后收：用例名、`error: …`、Expected / Received（代码框跳过）。 */
function blockAt(lines: readonly string[], header: number): DigestBlock | undefined {
  const out: string[] = [lines[header]!.trim()];
  let index = header + 1;

  while (
    index < lines.length &&
    !isTestHeader(lines[index]!) &&
    !ERROR_LINE.test(lines[index]!.trim())
  ) {
    index += 1;
  }

  if (index >= lines.length || !ERROR_LINE.test(lines[index]!.trim())) {
    return undefined;
  }

  out.push(lines[index]!.trim());
  index += 1;

  while (index < lines.length && !isTestHeader(lines[index]!) && !STACK_LINE.test(lines[index]!)) {
    const text = lines[index]!.trim();
    if (text !== "") {
      out.push(text);
    }

    index += 1;
  }

  return { lines: out, next: index };
}

/** 照实转述时的截断：一段原因不把台账标题与去重键撑爆。 */
function truncateReason(text: string): string {
  return text.length <= COMPLETENESS_REASON_MAX
    ? text
    : `${text.slice(0, COMPLETENESS_REASON_MAX - 1)}…`;
}

/** 开头之后、第一段原因终点之间的那一句（切不出就返回空串）。 */
function firstReasonOf(line: string): string {
  const at = line.indexOf(COMPLETENESS_SEPARATOR);
  if (at < 0) {
    return "";
  }

  const rest = line.slice(at + COMPLETENESS_SEPARATOR.length);
  const cut = rest.search(COMPLETENESS_REASON_END);

  return (cut < 0 ? rest : rest.slice(0, cut)).trim();
}

/** 优先口径：`stryker-bun-runner` 的完整性检查失败（一行原因，日志里没有用例名）。 */
function completenessDigest(lines: readonly string[]): string | undefined {
  const line = lines.find((each) => COMPLETENESS_FAILURE.test(each));
  if (line === undefined) {
    return undefined;
  }

  const reason = firstReasonOf(line);
  if (reason === "") {
    // 切不出原因就不猜：交给 `fallbackDigest` 念 ERROR 原文（宁可长，不可假）。
    return undefined;
  }

  // 只有「bun 数出 N 个失败测试、却归不到用例」那一条才指向 import；其余判据（没有测试总结、
  // 计数不符、coverage 键对不上……）各有各的真因，照实转述——念成 import 问题会把读者带向假根因，
  // 并让不同根因共用同一个开单去重键。
  const count = COMPLETENESS_COUNT.exec(reason)?.[1];

  return count === undefined
    ? `${COMPLETENESS_PREFIX}${truncateReason(reason)}`
    : COMPLETENESS_TEXT.replace("%s", count);
}

/** 优先口径：`DryRunExecutor` 的干跑失败段。 */
function dryRunDigest(lines: readonly string[]): string | undefined {
  const start = lines.findIndex(
    (line) => line.includes(DRY_RUN_HEADER) && line.toLowerCase().includes("failed"),
  );
  if (start < 0) {
    return undefined;
  }

  const out: string[] = [];
  let index = start + 1;
  while (
    index < lines.length &&
    // Stryker disable next-line ConditionalExpression,EqualityOperator: 循环上限只是省解析，末尾 slice(0, 10) 才决定输出
    out.length < DIGEST_MAX_LINES
  ) {
    if (!isTestHeader(lines[index]!)) {
      index += 1;
      continue;
    }

    const block = blockAt(lines, index);
    if (block === undefined) {
      index += 1;
      continue;
    }

    out.push(...block.lines);
    index = block.next;
  }

  return out.length === 0 ? undefined : out.slice(0, DIGEST_MAX_LINES).join("\n");
}

/** 退路：最后一段以 `ERROR` 开头的行 + 其后 5 行；只有一行 `ERROR` 不算（没信息）。 */
function fallbackDigest(lines: readonly string[]): string | undefined {
  // Stryker disable next-line ArithmeticOperator: 起点多越界两行只是多两次 test(undefined)（不命中），不改结果
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (!FALLBACK_START.test(lines[index]!)) {
      continue;
    }

    const block = lines
      .slice(index, index + FALLBACK_TAIL + 1)
      .map((line) => line.trim())
      .filter((line) => line !== "");

    if (block.length >= 2) {
      // Stryker disable next-line MethodExpression: block 最多 FALLBACK_TAIL + 1 = 6 行，slice(0, DIGEST_MAX_LINES) 恒为整段
      return block.slice(0, DIGEST_MAX_LINES).join("\n");
    }
  }

  return undefined;
}

/**
 * 日志原文 → digest（≤{@link DIGEST_MAX_LINES} 行）；解析不出来返回 `undefined`。
 *
 * 纯函数：不读磁盘、不抛。空日志不早退：`cleanLines` 给出一串空行，三档解析都不命中，同样 `undefined`。
 */
export function digestOf(log: string): string | undefined {
  const lines = cleanLines(log);

  return completenessDigest(lines) ?? dryRunDigest(lines) ?? fallbackDigest(lines);
}

/** 从 `stryker.log` 读 digest：日志不存在 / 读不动同样返回 `undefined`，不抛。 */
export function readDigest(logPath: string): string | undefined {
  try {
    return digestOf(readFileSync(logPath, "utf8"));
  } catch /* Stryker disable next-line BlockStatement: catch 体清空后函数落到末尾隐式返回 undefined，不可区分 */ {
    return undefined;
  }
}

/**
 * 「dry run 自相矛盾」的原文（stryker-bun-runner 的 WARN）：bun 退出码 0，控制台却数出 N 个失败测试。
 *
 * 只认这一条。runner 的 `checkCompletenessGate` 还有一句 `failing test(s)` 的 ERROR，但那条路让干跑直接
 * 报错、不产出报告，于是走 `runMutationOutcome` 的早退分支，本函数（只在成功分支调用）根本碰不到它；
 * 而共用文案念的是「bun 退出码 0」，与那条 ERROR 的真实形状不符。
 */
const UNATTRIBUTED_FAILURE_LINE =
  /Bun exited with code 0 and its console output reported (\d+) failed test\(s\)/;

/**
 * 日志里的幽灵失败条数；日志里没有这条矛盾就是 `undefined`。
 *
 * 为什么会自相矛盾：runner 的 console 解析把行首 `✗ <名字>` 当成一条失败用例（bun 在 TTY 下就这么印
 * 失败测试），而本仓自己的 CLI 错误也用 `✗ ` 开头。用例跑到那些错误分支时会往真实 stderr 打一行，
 * 于是「0 fail」的干跑被数出 N 个失败。分数本身不受这条 WARN 影响，但同一批幽灵行在突变体轮里能把
 * 「没有任何失败证据」判成 Killed（runner 的 `classifyRunWithoutFailedTest`），所以必须念出来。
 */
export function unattributedFailures(log: string): number | undefined {
  for (const line of cleanLines(log)) {
    // Stryker disable next-line StringLiteral: parseInt(非数字) 与 parseInt("") 都得 NaN，count > 0 判定不变
    const count = Number.parseInt(UNATTRIBUTED_FAILURE_LINE.exec(line)?.[1] ?? "", 10);
    if (count > 0) {
      return count;
    }
  }

  return undefined;
}

/** 幽灵失败的一句话判据：摘要、看护者流水、命令行警告共用这一份文案。 */
export function unattributedFailureText(count: number): string {
  return (
    `dry run 自相矛盾：bun 退出码 0，但控制台解析出 ${String(count)} 个失败测试` +
    "（归不到任何用例，多半是某个用例往 stderr 打了以 ✗ 开头的行）——" +
    "这类行会把「没有证据」的突变体记成 Killed，分数可能偏高：先核对 killedBy 为空的 Killed"
  );
}
