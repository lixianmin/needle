/**
 * 看护的**进程编排**：spawn、外置 `timeout`、RSS 采样、无进展计时器、信号、退出码推导。
 *
 * **非判据**：判据全在 `packages/mutate/src/watchdog.ts`，本文件只 import 后调用。它之所以不在 lcov
 * 里出现，是因为没有进程内的用例 import 它（用例都起子进程跑，覆盖率不跨进程）——不是被排除了：
 * `stryker.mutate.conf.json` 的 mutate glob 覆盖 `packages/mutate/src` 下的全部 `.ts`，含本文件。
 * 入口在 `./guard.ts`：两个日志常量也在那儿（宿主用例从那里 import），故此处反向 import。
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { WATCHDOG_LOG_DIR, WATCHDOG_LOG_FILE } from "./guard-const.js";
import { drainTimeoutText, guardEventLine, guardExit, KILL_ROUND_PAUSE_MS, KILL_ROUNDS, killTargets, parseGuardArgs, parsePsTable, rssKillText, sampleTree, shouldKill, stallExpired, stallMsOf, stallText, timeoutText, WATCHDOG_SAMPLE_INTERVAL_MS, } from "./watchdog.js";
/** 外部 `timeout` 的 `TERM` → `KILL` 宽限（秒）：**5**——够正常 runner 落完输出，又短到前台不会觉得挂了。 */
const KILL_AFTER_SECONDS = 5;
/** 先礼后兵的宽限（毫秒）：给每层看护收自己那一组的时间；外层 `KILL_GRACE_MS` 是 2 秒。 */
const KILL_TERM_GRACE_MS = 300;
/**
 * `exit` 之后等 `close` 的宽限（毫秒）：**2000**。
 *
 * `close` = 子进程结束 **且** stdio 全关上。正常收尾时实测这条间隔不到 0.1 ms（吃完管道就发）；
 * 但孙进程继承 fds 时（stryker 的 `child-process-proxy-worker` 就是这类），写端一直在，`close` 永不触发。
 * 2 秒：比排空高三四个数量级，又短到不会让「卡死」再白坐两分钟——它只是这条路径的上界，不是等待策略。
 */
const CLOSE_GRACE_MS = 2000;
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
/**
 * 能不能对 pid 发信号：`pid <= 1` 一律拒绝。
 *
 * `pid = 1` 是 init，`pid = 0` 会被 `process.kill` 解释为「当前进程组广播」，都不能当普通目标。
 */
export function isSignalablePid(pid) {
    return pid > 1;
}
/**
 * 能不能对进程组发信号：`pgid <= 1` 一律拒绝。
 *
 * `sendGroup` 调的是 `process.kill(-pgid, …)`：`pgid = 1` 会变成 `kill(-1)` 全机广播，
 * `pgid = 0` 会变成 `kill(0)` 打到自己所在组。
 */
export function isSignalablePgid(pgid) {
    return pgid > 1;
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
    const stallMs = stallMsOf(plan);
    const [bin = "", ...rest] = command;
    /** 看护自己所在的进程组：子进程没脱离时它与看护同组，杀树必须跳过整组，否则会把看护与上层一起打掉。 */
    const ownPgid = psRows().find((row) => row.pid === process.pid)?.pgid;
    return await new Promise((resolve) => {
        let child = null;
        let sampling = null;
        let ownTimer = null;
        let wrapped = plan.timeoutMs > 0;
        let rssKilled = false;
        let stalled = false;
        let ownTimeout = false;
        /** 子进程 `exit` 的结论：`close` 迟迟不来时靠它收尾（`close` 给的 `code`/`signal` 与它相同）。 */
        let exitResult = null;
        /** `exit` 之后的排空宽限窗；到点而 `close` 未到就拆管道收尾（见 `CLOSE_GRACE_MS`）。 */
        let closeGrace = null;
        /** 最近一次从子进程读到新字节的时刻；无进展判据的基准。 */
        let lastOutputAt = Date.now();
        /** 无进展判据的计时器；与 RSS 采样是两个独立定时器，互不阻塞。 */
        let stallTimer = null;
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
        const stopStall = () => {
            if (stallTimer !== null) {
                clearTimeout(stallTimer);
                stallTimer = null;
            }
        };
        /** 杀整棵树，返回真发过信号的进程数。先礼（`SIGTERM` + 宽限）再后兵（多轮 `SIGKILL`）。 */
        const killTree = () => {
            const signaled = new Set();
            const send = (pid, signal) => {
                // 修 bug：目标表由进程组展开时会包含看护自身，且 pid <= 1 是 init / 组广播，绝不能发信号。
                if (!isSignalablePid(pid) || pid === process.pid) {
                    return;
                }
                try {
                    process.kill(pid, signal);
                    signaled.add(pid);
                }
                catch {
                    // ESRCH：已退出。
                }
            };
            const sendGroup = (pgid, signal) => {
                // 修 bug：子进程与看护同组时，`groups` 里会出现看护自己的 pgid；对它 `kill(-pgid)` 会杀掉看护与同组上层。
                // pgid <= 1 时 `kill(-pgid)` 是广播或打回自己组，必须一起拒掉。
                if (!isSignalablePgid(pgid) || pgid === ownPgid) {
                    return;
                }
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
                    if (targets.has(row.pid) && row.pgid !== ownPgid) {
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
                if (group !== ownPgid) {
                    groups.add(group);
                }
            }
            if (!shouldKill(tree.rssMb, plan.rssMb)) {
                return;
            }
            rssKilled = true;
            stopSampling();
            event(plan.label, rssKillText(tree, plan.rssMb, killTree()));
        };
        /**
         * 重新计时：子进程每来一批新字节就调一次。
         *
         * 与 RSS 采样是两个独立定时器：RSS 超限只停采样，无进展判据按自己的节拍走，两者互不阻塞。
         * 阈值为 0 就不装定时器（判据关闭）。
         */
        const armStall = (delayMs = stallMs) => {
            stopStall();
            if (stallMs <= 0) {
                return;
            }
            stallTimer = setTimeout(() => {
                stallTimer = null;
                // 定时器可能晚于阈值触发，也可能与最后一批输出擦身而过：按真实静默时长再判一次。
                const silentMs = Date.now() - lastOutputAt;
                if (!stallExpired(silentMs, stallMs)) {
                    // 按**剩余**时长重排：拿完整的 stallMs 重来，判死时刻最多再晚一个 stallMs。
                    armStall(stallMs - silentMs);
                    return;
                }
                stalled = true;
                stopSampling();
                event(plan.label, stallText(stallMs, killTree()));
            }, delayMs);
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
        /** 子进程的输出必须过一遍看护：既要原样转出去，也要靠它知道「还在动」。 */
        const forward = (proc) => {
            const pipe = (source, sink) => {
                source?.on("data", (chunk) => {
                    lastOutputAt = Date.now();
                    armStall();
                    sink.write(chunk);
                });
            };
            pipe(proc.stdout, process.stdout);
            pipe(proc.stderr, process.stderr);
        };
        /**
         * 停掉看护自己的所有定时器。三条退出路径（子进程起不来 / `close` / 排空宽限窗到点）都走这里：
         *
         * 漏掉 `ownTimer` 就会带着它 `resolve`：入口已改成 `process.exitCode`，进程会一直挂到
         * `plan.timeoutMs` 才退，到时又补写一行假的「外部超时 Ns 到点」（它根本没到点）。
         */
        const stopTimers = () => {
            stopSampling();
            stopStall();
            if (ownTimer !== null) {
                clearTimeout(ownTimer);
                ownTimer = null;
            }
            if (closeGrace !== null) {
                clearTimeout(closeGrace);
                closeGrace = null;
            }
        };
        /** 收尾：算一次退出结论并 `resolve`。`close` 与排空宽限窗两条路共用，免得两处各算一遍。 */
        const finish = (code, signal) => {
            stopTimers();
            const outcome = guardExit({
                code,
                signal,
                rssKilled,
                ownTimeout,
                stalled,
                wrapped,
                pastDeadline: Date.now() >= deadline,
            });
            if (outcome.timedOut) {
                event(plan.label, timeoutText(plan.timeoutMs));
            }
            resolve(outcome.code);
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
                stopTimers();
                process.stderr.write(`✗ 看护起不来 ${bin}：${error.message}\n`);
                resolve(1);
            });
            // stdio 从 `inherit` 换成 `pipe` 之后，「子进程退出」不等于「管道读完了」：`close` 才是 stdio 全关上
            // 的那一刻，退出瞬间管道里常还有没读完的字节（stryker 的失败摘要在尾部，`mutation-log-digest`
            // 从日志取根因，截断等于让台账单丢根因）。
            // 但 `close` 的另一面是它**等得到**才发：孙进程继承 fds 时（stryker 的 `child-process-proxy-worker`
            // 就是这类）写端一直在，`close` 永不触发——那时 RSS 采样照跑、看护不退出，`runStryker` 的
            // `spawnSync` 就跟着等下去，正是本单要消灭的「无限期占着单槽锁」。所以 `exit` 一到就记下结论并起一个
            // 有限宽限窗：正常收尾毫秒级就走 `close`，宽限窗只兜「管道没人关」这一面。
            proc.once("exit", (code, signal) => {
                // 照 `close` 那条的理：ENOENT 换路后，上一具尸体的回执不收。
                if (child !== proc) {
                    return;
                }
                exitResult = { code, signal };
                // 子进程已死，再报「无进展」等于伪造失败：先停表（无进展定时器 + RSS 采样），再装宽限窗。
                // 不断的话，只要上次输出距今落在 `stallMs - CLOSE_GRACE_MS` 以内，定时器就会在窗口里触发，
                // 把一轮正常结束（code 0）判成 76 / failed。
                stopStall();
                stopSampling();
                closeGrace = setTimeout(() => {
                    closeGrace = null;
                    event(plan.label, drainTimeoutText(CLOSE_GRACE_MS));
                    // 拆掉管道：`close` 不会来了，留着写端只会让看护多等。尾部可能还有没转出去的字节。
                    proc.stdout?.destroy();
                    proc.stderr?.destroy();
                    finish(exitResult?.code ?? null, exitResult?.signal ?? null);
                }, CLOSE_GRACE_MS);
            });
            proc.once("close", (code, signal) => {
                // spawn 起不来（ENOENT）时 `error` 之后还会来一条 `close`：那时 `start()` 已换了新的子进程，
                // 这条是上一具尸体的回执，收下会把结论按「起不来」算。
                if (child !== proc) {
                    return;
                }
                // 宽限窗内到了：管道已经排空，按 `close` 自己给的结论收尾。
                finish(code, signal);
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
                ], { stdio: ["inherit", "pipe", "pipe"], detached: true })
                : spawn(bin, rest, { stdio: ["inherit", "pipe", "pipe"], detached: true });
            deadline = Date.now() + plan.timeoutMs;
            lastOutputAt = Date.now();
            forward(child);
            armStall();
            wire(child);
        };
        start();
        sampling = setInterval(sample, WATCHDOG_SAMPLE_INTERVAL_MS);
    });
}
