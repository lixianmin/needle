import { describe, expect, test } from "bun:test";

import type { MutationReport } from "../src/mutation-report.js";
import {
  mutationScore,
  noCoverageFileNames,
  survivedCounts,
  survivedFileNames,
  survivedLines,
  survivedLocations,
  tallyMutants,
  verdictOf,
  verdictText,
} from "../src/mutation-report.js";

function reportOf(statuses: readonly string[]): MutationReport {
  return {
    files: {
      "core/x.ts": {
        mutants: statuses.map((status, index) => ({
          mutatorName: "EqualityOperator",
          status,
          location: { start: { line: index + 1 } },
        })),
      },
    },
  };
}

describe("tallyMutants", () => {
  test("按状态分桶，Ignored / Pending 不计", () => {
    const tally = tallyMutants(
      reportOf([
        "Killed",
        "Timeout",
        "Survived",
        "NoCoverage",
        "RuntimeError",
        "CompileError",
        "Ignored",
        "Pending",
      ]),
    );

    expect(tally).toStrictEqual({
      killed: 1,
      timeout: 1,
      survived: 1,
      noCoverage: 1,
      runtimeError: 1,
      compileError: 1,
    });
  });
});

describe("mutationScore", () => {
  test("(killed + timeout) / 有效突变体：error 不进分母", () => {
    const tally = tallyMutants(
      reportOf(["Killed", "Killed", "Survived", "NoCoverage", "RuntimeError"]),
    );

    expect(mutationScore(tally)).toBe(50);
  });

  test("没有有效突变体时是 NaN（Stryker 的表格印成 n/a）", () => {
    expect(mutationScore(tallyMutants(reportOf(["RuntimeError"])))).toBeNaN();
  });
});

describe("verdictOf", () => {
  const half = tallyMutants(reportOf(["Killed", "Survived"]));

  test("分数等于 break 算通过", () => {
    expect(verdictOf(half, 50)).toBe(0);
  });

  test("低于 break 退出码 1", () => {
    expect(verdictOf(half, 50.5)).toBe(1);
  });

  test("没设门槛、或者没有有效突变体：不判失败", () => {
    expect(verdictOf(half, null)).toBe(0);
    expect(verdictOf(tallyMutants(reportOf([])), 90)).toBe(0);
  });
});

describe("verdictText", () => {
  test("没有有效突变体：说「无有效突变体」，不把「门槛没设」当真话念", () => {
    expect(verdictText(Number.NaN, 80)).toBe("无有效突变体");
  });

  test("没设门槛 / 通过 / 未过", () => {
    expect(verdictText(50, null)).toBe("未设门槛");
    expect(verdictText(80, 80)).toBe("通过");
    expect(verdictText(79.99, 80)).toBe("未过");
  });
});

describe("survivedFileNames", () => {
  test("只留还存活的文件名（去重、按报告顺序）", () => {
    const report: MutationReport = {
      files: {
        "core/a.ts": {
          mutants: [
            { mutatorName: "Eq", status: "Survived", location: { start: { line: 1 } } },
            { mutatorName: "Eq", status: "Survived", location: { start: { line: 2 } } },
          ],
        },
        "core/b.ts": {
          mutants: [{ mutatorName: "Eq", status: "Killed", location: { start: { line: 1 } } }],
        },
      },
    };

    expect(survivedFileNames(report)).toStrictEqual(["core/a.ts"]);
  });
});

describe("noCoverageFileNames", () => {
  test("只留带 NoCoverage 突变体的文件（去重、按报告顺序）", () => {
    const report: MutationReport = {
      files: {
        "core/a.ts": {
          mutants: [{ mutatorName: "Eq", status: "Killed", location: { start: { line: 1 } } }],
        },
        "core/b.ts": {
          mutants: [
            { mutatorName: "Eq", status: "NoCoverage", location: { start: { line: 1 } } },
            { mutatorName: "Eq", status: "NoCoverage", location: { start: { line: 2 } } },
          ],
        },
        "core/c.ts": {
          mutants: [{ mutatorName: "Eq", status: "Survived", location: { start: { line: 3 } } }],
        },
      },
    };

    // `core/c.ts` 只存活、没 noCoverage：不进这批（零存活轮与零覆盖轮是两笔不同的债）。
    expect(noCoverageFileNames(report)).toStrictEqual(["core/b.ts"]);
  });
});

describe("survivedLocations", () => {
  test("存活文件 → 第一处行号；没给行号的文件不出现在表里（不许编位置）", () => {
    const report: MutationReport = {
      files: {
        "core/a.ts": {
          mutants: [
            { mutatorName: "Eq", status: "Survived", location: { start: { line: 9 } } },
            { mutatorName: "Eq", status: "Survived", location: { start: { line: 20 } } },
          ],
        },
        "core/b.ts": {
          mutants: [
            {
              mutatorName: "Eq",
              status: "Survived",
              location: { start: { line: Number.NaN } },
            },
          ],
        },
        "core/c.ts": {
          mutants: [{ mutatorName: "Eq", status: "Killed", location: { start: { line: 1 } } }],
        },
      },
    };

    const locations = survivedLocations(report);

    expect(locations["core/a.ts"]).toBe(9);
    expect(Object.hasOwn(locations, "core/b.ts")).toBe(false);
    expect(locations["core/c.ts"]).toBeUndefined();
  });
});

describe("survivedLines", () => {
  test("只列存活突变体，带文件与行号；按上限截断", () => {
    const report = reportOf(["Killed", "Survived", "Survived"]);

    expect(survivedLines(report)).toStrictEqual([
      "core/x.ts:2 EqualityOperator",
      "core/x.ts:3 EqualityOperator",
    ]);
    expect(survivedLines(report, 1)).toStrictEqual(["core/x.ts:2 EqualityOperator"]);
  });
});

describe("survivedCounts", () => {
  test("每文件存活条数：只数 Survived，没有存活的文件不出现", () => {
    const report: MutationReport = {
      files: {
        "core/a.ts": {
          mutants: [
            { mutatorName: "Eq", status: "Survived", location: { start: { line: 9 } } },
            { mutatorName: "Eq", status: "Killed", location: { start: { line: 10 } } },
            { mutatorName: "Eq", status: "Survived", location: { start: { line: 20 } } },
            { mutatorName: "Eq", status: "Ignored", location: { start: { line: 21 } } },
          ],
        },
        "core/b.ts": {
          mutants: [{ mutatorName: "Eq", status: "Killed", location: { start: { line: 1 } } }],
        },
      },
    };

    expect(survivedCounts(report)).toStrictEqual({ "core/a.ts": 2 });
  });
});
