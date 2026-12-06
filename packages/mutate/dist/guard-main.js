/**
 * 看护的**进程编排**：spawn、外置 `timeout`、采样定时器、信号、退出码推导。
 *
 * **非判据**：判据一律在 `orch/core/watchdog.ts`，本文件只 import 后调用——所以 `mutate` 排除了它
 * （`!orch/host/guard-main.ts`，行覆盖统计不到这里）；约束见 spec `11-27T15-05-guard-glue-split`。
 * 入口在 `./guard.ts`：两个日志常量也在那儿（宿主用例从那里 import），故此处反向 import。
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { guardEventLine, guardExit, KILL_ROUND_PAUSE_MS, KILL_ROUNDS, killTargets, parseGuardArgs, parsePsTable, rssKillText, sampleTree, shouldKill, timeoutText, WATCHDOG_SAMPLE_INTERVAL_MS, } from "./watchdog.js";
import { WATCHDOG_LOG_DIR, WATCHDOG_LOG_FILE } from "./guard-const.js";
/** 外部 `timeout` 的 `TERM` → `KILL` 宽限（秒）：**5**——够正常 runner 落完输出，又短到前台不会觉得挂了。 */
const KILL_AFTER_SECONDS = 5;
/** 先礼后兵的宽限（毫秒）：给每层看护收自己那一组的时间；外层 `KILL_GRACE_MS` 是 2 秒。 */
const KILL_TERM_GRACE_MS = 300;
function event(label, text) {
    const line = guardEventLine(Date.now(), label, text);
    process.stderr.write(`${line}\n`);
    try {
        const dir = join(process.cwd(), WATCHDOG_LOG_DIR);
        mkdirSync(dir, { recursive: true });
        appendFileSync(join(dir, WATCHDOG_LOG_FILE), `${line}\n`);
    }
    catch {
        // 落盘失败不改结论：一次盘满不该把绿的测试念成红的（stderr 那一行已经写出去了）。
    }
}
function psRows() {
    const ps = spawnSync("ps", ["-Ao", "pid=,ppid=,pgid=,rss="], { encoding: "utf8" });
    return parsePsTable(ps.stdout ?? "");
}
export async function main(argv) {
    let parsed;
    try {
        parsed = parseGuardArgs(argv);
    }
    catch (error) {
        process.stderr.write(`✗ 看护参数不合规：${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
    }
    const { plan, command } = parsed;
    const [bin = "", ...rest] = command;
    return await new Promise((resolve) => {
        let child = null;
        let sampling = null;
        let ownTimer = null;
        let wrapped = plan.timeoutMs > 0;
        let rssKilled = false;
        let ownTimeout = false;
        /** 截止时刻；`wrapped` 为假时永不判超时。 */
        let deadline = Number.POSITIVE_INFINITY;
        // 整棵树占过的进程组：嵌套看护把真命令放进别的组，父进程一死就只剩 `pgid` 还能找回它们。
        const groups = new Set();
        const stopSampling = () => {
            if (sampling !== null) {
                clearInterval(sampling);
                sampling = null;
            }
        };
        /** 杀整棵树，返回真发过信号的进程数。先礼（`SIGTERM` + 宽限）再后兵（多轮 `SIGKILL`）。 */
        const killTree = () => {
            const signaled = new Set();
            const send = (pid, signal) => {
                try {
                    process.kill(pid, signal);
                    signaled.add(pid);
                }
                catch {
                    // ESRCH：已退出。
                }
            };
            const sendGroup = (pgid, signal) => {
                try {
                    process.kill(-pgid, signal);
                }
                catch {
                    // 组已经空了。
                }
            };
            const scan = (root) => {
                const rows = psRows();
                const targets = new Set(killTargets(rows, root, groups));
                for (const row of rows) {
                    if (targets.has(row.pid)) {
                        groups.add(row.pgid);
                    }
                }
                return [...targets];
            };
            const termRoot = child?.pid;
            let targets = [];
            if (termRoot !== undefined) {
                targets = scan(termRoot);
                for (const pgid of new Set([termRoot, ...groups])) {
                    sendGroup(pgid, "SIGTERM");
                }
                for (const pid of targets) {
                    send(pid, "SIGTERM");
                }
                // 宽限：让内层看护收到 `TERM` 后先收它自己那一组。
                Bun.sleepSync(KILL_TERM_GRACE_MS);
                targets = [...new Set([...targets, ...scan(termRoot)])];
            }
            for (let round = 0; round < KILL_ROUNDS; round += 1) {
                const root = child?.pid;
                if (root !== undefined) {
                    for (const pgid of new Set([root, ...groups])) {
                        sendGroup(pgid, "SIGKILL");
                    }
                    for (const pid of round === 0 ? targets : scan(root)) {
                        send(pid, "SIGKILL");
                    }
                }
                if (round + 1 < KILL_ROUNDS) {
                    Bun.sleepSync(KILL_ROUND_PAUSE_MS);
                }
            }
            return signaled.size;
        };
        const sample = () => {
            const pid = child?.pid;
            if (pid === undefined) {
                return;
            }
            const tree = sampleTree(psRows(), pid);
            for (const group of tree.groups) {
                groups.add(group);
            }
            if (!shouldKill(tree.rssMb, plan.rssMb)) {
                return;
            }
            rssKilled = true;
            stopSampling();
            event(plan.label, rssKillText(tree, plan.rssMb, killTree()));
        };
        // 看护自己被中止（编排进程退出）：把整棵树一起带走，别让 `timeout` 与 `bun test` 变孤儿。
        for (const signal of ["SIGTERM", "SIGINT"]) {
            process.once(signal, () => {
                event(plan.label, `看护被中止（${signal}）：杀掉整棵树后退出`);
                killTree();
                process.exit(128 + (constants.signals[signal] ?? 0));
            });
        }
        const fallbackTimer = () => {
            ownTimer = setTimeout(() => {
                ownTimeout = true;
                event(plan.label, timeoutText(plan.timeoutMs));
                killTree();
            }, plan.timeoutMs);
        };
        const wire = (proc) => {
            proc.once("error", (error) => {
                const code = error.code;
                if (wrapped && code === "ENOENT") {
                    wrapped = false;
                    event(plan.label, `外部 ${plan.timeoutBin} 不可用（ENOENT）：改用看护自带计时器`);
                    start();
                    fallbackTimer();
                    return;
                }
                stopSampling();
                process.stderr.write(`✗ 看护起不来 ${bin}：${error.message}\n`);
                resolve(1);
            });
            proc.once("exit", (code, signal) => {
                stopSampling();
                if (ownTimer !== null) {
                    clearTimeout(ownTimer);
                    ownTimer = null;
                }
                const outcome = guardExit({
                    code,
                    signal,
                    rssKilled,
                    ownTimeout,
                    wrapped,
                    pastDeadline: Date.now() >= deadline,
                });
                if (outcome.timedOut) {
                    event(plan.label, timeoutText(plan.timeoutMs));
                }
                resolve(outcome.code);
            });
        };
        const start = () => {
            child = wrapped
                ? spawn(plan.timeoutBin, [
                    "-s",
                    "TERM",
                    "-k",
                    String(KILL_AFTER_SECONDS),
                    String(Math.ceil(plan.timeoutMs / 1000)),
                    bin,
                    ...rest,
                ], { stdio: "inherit", detached: true })
                : spawn(bin, rest, { stdio: "inherit", detached: true });
            deadline = Date.now() + plan.timeoutMs;
            wire(child);
        };
        start();
        sampling = setInterval(sample, WATCHDOG_SAMPLE_INTERVAL_MS);
    });
}
