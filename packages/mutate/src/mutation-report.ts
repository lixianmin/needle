/**
 * Stryker JSON 报告的**纯读法**：分桶、分数、判定、存活清单。
 *
 * 从 `scripts/mutate.ts` 切进 `orch/core/`（台账 `t-m5hym13w`）：`scripts/**` 不在
 * `stryker.conf.json` 的 `mutate` 范围里，留在那里就永远没有分数。读文件、跑 stryker 仍在
 * `scripts/mutate.ts`（装配与 IO 不进 `orch/core`）。
 */

import { type MutantTally, type SurvivedCounts, type SurvivedLocations } from "./mutation-tally.js";

/** 存活突变体摘要最多打这么多条：完整清单在报告里，终端刷屏没有信息量。 */
export const SURVIVED_HEAD = 10;

/** 报告里一个突变体（只取这里读的字段）。 */
interface Mutant {
  readonly mutatorName: string;
  readonly status: string;
  readonly location: { readonly start: { readonly line: number } };
}

/** Stryker JSON 报告里这里读的那一层。 */
export interface MutationReport {
  readonly files: Record<string, { readonly mutants: readonly Mutant[] }>;
}

export function tallyMutants(report: MutationReport): MutantTally {
  const counts = { killed: 0, timeout: 0, survived: 0, noCoverage: 0, runtimeError: 0 };

  let compileError = 0;
  for (const file of Object.values(report.files)) {
    for (const mutant of file.mutants) {
      switch (mutant.status) {
        case "Killed":
          counts.killed += 1;
          break;
        case "Timeout":
          counts.timeout += 1;
          break;
        case "Survived":
          counts.survived += 1;
          break;
        case "NoCoverage":
          counts.noCoverage += 1;
          break;
        case "RuntimeError":
          counts.runtimeError += 1;
          break;
        case "CompileError":
          compileError += 1;
          break;
        // Ignored / Pending：Stryker 既不进分母也不进分子，这里同样不数。
        default:
          break;
      }
    }
  }

  return { ...counts, compileError };
}

/**
 * 变异分数：`(killed + timeout) / (killed + timeout + survived + noCoverage)`。
 *
 * 与 `mutation-testing-metrics` 的 `mutationScore` 逐字一致：error 不进分母，
 * 一个有效突变体都没有时是 NaN（Stryker 的表格把它印成 `n/a`）。
 */
export function mutationScore(tally: MutantTally): number {
  const detected = tally.killed + tally.timeout;
  const undetected = tally.survived + tally.noCoverage;
  const valid = detected + undetected;

  return valid > 0 ? (detected / valid) * 100 : Number.NaN;
}

/** 退出码口径：低于 break 即 1；没设门槛或没有有效突变体（NaN）不算失败。 */
export function verdictOf(tally: MutantTally, breaking: number | null): number {
  const score = mutationScore(tally);

  return breaking !== null && !Number.isNaN(score) && score < breaking ? 1 : 0;
}

/** 门槛那一行的结论词：NaN 是「没有有效突变体」，不能念成「未设门槛」（break 明明设了）。 */
export function verdictText(score: number, breaking: number | null): string {
  if (Number.isNaN(score)) {
    return "无有效突变体";
  }

  if (breaking === null) {
    return "未设门槛";
  }

  return score >= breaking ? "通过" : "未过";
}

/** 还留着存活突变体的文件名（去重、按报告里的顺序），摘要的「存活清单」用它。 */
export function survivedFileNames(report: MutationReport): string[] {
  return Object.entries(report.files)
    .filter(([, file]) => file.mutants.some((mutant) => mutant.status === "Survived"))
    .map(([path]) => path);
}

/**
 * 还留着 `NoCoverage` 突变体的文件名（去重、按报告里的顺序）。
 *
 * 零存活轮的覆盖债就是这批文件：变异单的去重种子用它（`mutation-ticket` 的 `nocov:` 键），
 * 而不是用 head —— 同一批没被测到的文件换一个提交，仍是同一笔债。
 */
export function noCoverageFileNames(report: MutationReport): string[] {
  return Object.entries(report.files)
    .filter(([, file]) => file.mutants.some((mutant) => mutant.status === "NoCoverage"))
    .map(([path]) => path);
}

export function survivedLocations(report: MutationReport): SurvivedLocations {
  const locations: Record<string, number> = {};
  for (const [path, file] of Object.entries(report.files)) {
    const line = file.mutants.find((mutant) => mutant.status === "Survived")?.location?.start?.line;
    // NaN / Infinity 不是位置：写进表里就会在 spec 里印出一个假行号。
    if (typeof line === "number" && Number.isFinite(line)) {
      locations[path] = line;
    }
  }

  return locations;
}

/**
 * 每个文件的存活突变体条数（台账 `t-96czss2a`）：只有「存活文件 N 个」会被读成
 * 「N 个突变体存活」——今晚真发生过一次（133 个被当成 1 个）。这里给出每文件的真实条数。
 */
export function survivedCounts(report: MutationReport): SurvivedCounts {
  const counts: Record<string, number> = {};
  for (const [path, file] of Object.entries(report.files)) {
    const survived = file.mutants.filter((mutant) => mutant.status === "Survived").length;
    if (survived > 0) {
      counts[path] = survived;
    }
  }

  return counts;
}

/** 存活突变体摘要（文件:行 变异算子），最多 {@link SURVIVED_HEAD} 条。 */
export function survivedLines(report: MutationReport, head = SURVIVED_HEAD): string[] {
  const lines: string[] = [];
  for (const [path, file] of Object.entries(report.files)) {
    for (const mutant of file.mutants) {
      if (mutant.status === "Survived" && lines.length < head) {
        lines.push(`${path}:${String(mutant.location.start.line)} ${mutant.mutatorName}`);
      }
    }
  }

  return lines;
}
