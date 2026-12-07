/**
 * 一轮变异看护的交接面：固定字段的 MD 摘要（≤25 行）。
 *
 * 为什么不是 JSON：`reports/<时刻>/mutation.json` 是 stryker 自己的输出格式（一个文件几千条突变体），
 * 人和 agent 都不会整份读。这里只渲染「这一轮能不能交接」需要的几个事实，纯函数、可直接钉住行数。
 *
 * 口径见 spec `11-24T11-04-mutation-candidates` 需求 4。
 */
import { unattributedFailureText } from "./mutation-log-digest.js";
import { SHANGHAI_OFFSET_MS, } from "./mutation-tally.js";
/** 硬上限：超过这个行数的摘要没人看，等于没有交接面。 */
export const SUMMARY_MAX_LINES = 25;
/** 候选文件最多列前 10 个（spec 需求 4）。 */
const CANDIDATE_HEAD = 10;
/** 存活文件最多列 8 个；剩下的用一行「还有 N 个」收住。 */
const SURVIVED_HEAD = 8;
/** sha 只显示前 12 位：全 sha 在摘要里读不动，前 12 位足够定位。 */
const SHA_HEAD = 12;
/** 东八区 `YYYY-MM-DD HH:mm:ss +08:00`：人读的时刻，与 `reportStamp` 同一偏移。 */
export function shanghaiTime(now) {
    const shifted = new Date(now + SHANGHAI_OFFSET_MS).toISOString();
    return `${shifted.slice(0, 10)} ${shifted.slice(11, 19)} +08:00`;
}
function shortSha(sha) {
    return sha.slice(0, SHA_HEAD);
}
const VERDICT_TEXT = {
    passed: "通过",
    failed: "未过",
    error: "没跑成",
};
function laneLine(facts) {
    // 只有「HEAD 读不到」算未评估：那条路上候选一个都没算过。
    if (facts.head === "") {
        return `- 候选：未评估（${facts.reason ?? facts.error ?? "读不到 HEAD"}）`;
    }
    if (facts.fullLane) {
        return `- 候选：全量（${facts.reason ?? "读不到 base"}）`;
    }
    if (facts.candidates.length === 0) {
        return `- 候选：0 个文件（${facts.reason ?? "无候选"}）`;
    }
    return `- 候选：${String(facts.candidates.length)} 个文件`;
}
/** 基底那一行：只读摘要的人必须一眼看出有没有推进，以及没推的原因。 */
function baseLine(facts) {
    if (facts.verdict !== "passed") {
        return "- 基底：没推（本轮未通过）";
    }
    return facts.pushed
        ? `- 基底：已推 → ${shortSha(facts.head)}`
        : `- 基底：没推（${facts.pushFailure ?? "写回失败"}）`;
}
function scoreLine(facts) {
    if (facts.error !== null) {
        const digestHead = facts.failureDigest?.split("\n")[0];
        return [
            digestHead === undefined
                ? `- 分数：没跑成（${facts.error}）`
                : `- 分数：没跑成（${facts.error}：${digestHead}）`,
        ];
    }
    const scopes = facts.scopes ?? [];
    if (scopes.length > 1) {
        return scopes.map((scope) => `- 分数：${scopeScoreText(scope)}`);
    }
    if (facts.score === null) {
        return [`- 分数：未跑（${facts.reason ?? "没有跑"}）`];
    }
    if (Number.isNaN(facts.score)) {
        return ["- 分数：n/a"];
    }
    const threshold = facts.breaking === null ? "未设" : String(facts.breaking);
    return [`- 分数：${facts.score.toFixed(2)}%（门槛 break ${threshold}）`];
}
/**
 * 一份配置自己的分数行：`<配置名> 分数 X / 门槛 break Y / 结论`。
 *
 * 合并分是各配置分桶相加，不能对任何一份配置的门槛：多配置时摘要与开单只印这行。
 * 结论看这份配置自己的退出码（`code`），不看合并分。
 */
export function scopeScoreText(scope) {
    const score = scope.score === null || Number.isNaN(scope.score) ? "n/a" : `${scope.score.toFixed(2)}%`;
    const breaking = scope.breaking === null ? "未设" : String(scope.breaking);
    const verdict = scope.code === 0 ? "通过" : "未过";
    return `${scope.file} 分数 ${score} / 门槛 break ${breaking} / ${verdict}`;
}
function tallyLine(tally) {
    return (`- killed ${String(tally.killed)} / timeout ${String(tally.timeout)} / ` +
        `survived ${String(tally.survived)} / noCoverage ${String(tally.noCoverage)}`);
}
/** 先按上限取，再按行数预算回退：优先保住固定字段，其次候选，最后存活清单。 */
function render(facts, candidateLimit, survivedLimit) {
    const lines = [
        `# 变异看护一轮：${shanghaiTime(facts.startAt)} → ${shanghaiTime(facts.endAt)}`,
        `- base → head：${facts.base === null ? "（无）" : shortSha(facts.base)} → ${shortSha(facts.head)}`,
        baseLine(facts),
        laneLine(facts),
    ];
    for (const path of facts.candidates.slice(0, candidateLimit)) {
        lines.push(`  - ${path}`);
    }
    const hiddenCandidates = facts.candidates.length - candidateLimit;
    if (hiddenCandidates > 0) {
        lines.push(`  - …还有 ${String(hiddenCandidates)} 个（见报告）`);
    }
    lines.push(...scoreLine(facts));
    if (facts.tally !== null) {
        lines.push(tallyLine(facts.tally));
    }
    if (facts.unattributedFailures !== undefined) {
        lines.push(`- 警告：${unattributedFailureText(facts.unattributedFailures)}`);
    }
    lines.push(`- 结论：${VERDICT_TEXT[facts.verdict]}`);
    if (facts.survivedFiles.length > 0) {
        lines.push(`- 存活文件（${String(facts.survivedFiles.length)} 个）：`);
        for (const path of facts.survivedFiles.slice(0, survivedLimit)) {
            // 每行缀上条数（台账 `t-96czss2a`）：「存活文件 1 个」正是被读成「1 个突变体」的那一形。
            const count = facts.survivedCounts[path];
            lines.push(count === undefined
                ? `  - ${path}`
                : `  - ${path}（该文件内 ${String(count)} 个突变体存活）`);
        }
        const hiddenSurvived = facts.survivedFiles.length - survivedLimit;
        if (hiddenSurvived > 0) {
            lines.push(`  - …还有 ${String(hiddenSurvived)} 个（见报告）`);
        }
    }
    lines.push(`- 报告：${facts.reportPath}（机器产物，不要整份读）`);
    return lines;
}
/**
 * 渲染一轮摘要。保证 `split("\n").length <= SUMMARY_MAX_LINES`：
 * 超了先砍存活清单（砍掉的那部分有「还有 N 个」兜住）。
 */
export function renderRoundSummary(facts) {
    const candidateLimit = Math.min(facts.candidates.length, CANDIDATE_HEAD);
    let survivedLimit = Math.min(facts.survivedFiles.length, SURVIVED_HEAD);
    let lines = render(facts, candidateLimit, survivedLimit);
    while (lines.length > SUMMARY_MAX_LINES && survivedLimit > 0) {
        survivedLimit -= 1;
        lines = render(facts, candidateLimit, survivedLimit);
    }
    return lines.slice(0, SUMMARY_MAX_LINES).join("\n");
}
