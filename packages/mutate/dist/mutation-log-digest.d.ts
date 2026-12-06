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
/** 摘要里的硬上限：超过 10 行就不是摘要了。 */
export declare const DIGEST_MAX_LINES = 10;
/**
 * 日志原文 → digest（≤{@link DIGEST_MAX_LINES} 行）；解析不出来返回 `undefined`。
 *
 * 纯函数：不读磁盘、不抛。空日志不早退：`cleanLines` 给出一串空行，三档解析都不命中，同样 `undefined`。
 */
export declare function digestOf(log: string): string | undefined;
/** 从 `stryker.log` 读 digest：日志不存在 / 读不动同样返回 `undefined`，不抛。 */
export declare function readDigest(logPath: string): string | undefined;
/**
 * 日志里的幽灵失败条数；日志里没有这条矛盾就是 `undefined`。
 *
 * 为什么会自相矛盾：runner 的 console 解析把行首 `✗ <名字>` 当成一条失败用例（bun 在 TTY 下就这么印
 * 失败测试），而本仓自己的 CLI 错误也用 `✗ ` 开头。用例跑到那些错误分支时会往真实 stderr 打一行，
 * 于是「0 fail」的干跑被数出 N 个失败。分数本身不受这条 WARN 影响，但同一批幽灵行在突变体轮里能把
 * 「没有任何失败证据」判成 Killed（runner 的 `classifyRunWithoutFailedTest`），所以必须念出来。
 */
export declare function unattributedFailures(log: string): number | undefined;
/** 幽灵失败的一句话判据：摘要、看护者流水、命令行警告共用这一份文案。 */
export declare function unattributedFailureText(count: number): string;
