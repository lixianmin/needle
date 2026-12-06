import { describe, expect, test } from "bun:test";

import { parseArgs, reportStamp, strykerArgs } from "../src/mutate-args.js";

describe("strykerArgs", () => {
  test("diff 车道带 --ignoreStatic，全量车道不带（AGENTS §11.2 车道差异）", () => {
    expect(strykerArgs({ only: "core/a.ts", lane: "diff" })).toStrictEqual([
      "stryker",
      "run",
      "--mutate",
      "core/a.ts",
      "--ignoreStatic",
    ]);
    expect(strykerArgs({ only: "core/a.ts" })).toStrictEqual([
      "stryker",
      "run",
      "--mutate",
      "core/a.ts",
    ]);
  });

  test("没给 --only 就不拼 --mutate（跑配置里的全范围）", () => {
    expect(strykerArgs({})).toStrictEqual(["stryker", "run"]);
  });
});

describe("reportStamp", () => {
  test("东八区，冒号换成 -，可直接当目录名", () => {
    expect(reportStamp(0)).toBe("1970-01-01T08-00-00");
  });

  test("跨日按东八区算（UTC 16:00 已是次日）", () => {
    expect(reportStamp(Date.UTC(2026, 10, 23, 16, 30, 5))).toBe("2026-11-24T00-30-05");
  });
});

describe("parseArgs", () => {
  test("不带参数：两个可选项都缺省", () => {
    expect(parseArgs([])).toStrictEqual({});
  });

  test("--only 与 --report-dir 各带一个值", () => {
    expect(parseArgs(["--only", "core/id.ts", "--report-dir", "reports/x"])).toStrictEqual({
      only: "core/id.ts",
      reportDir: "reports/x",
    });
  });

  test("值缺失或看着像另一个参数：抛错", () => {
    expect(() => parseArgs(["--only"])).toThrow("需要一个值");
    expect(() => parseArgs(["--only", "--report-dir", "x"])).toThrow("需要一个值");
  });

  test("拼错的参数抛错，不静默忽略", () => {
    expect(() => parseArgs(["--olny", "core/id.ts"])).toThrow("未知参数");
  });

  test("--diff：基线缺省 main，给了就用给的", () => {
    expect(parseArgs(["--diff", "--wait"])).toStrictEqual({ diff: { base: "main" } });
    expect(parseArgs(["--diff", "--wait", "develop"])).toStrictEqual({
      diff: { base: "develop" },
    });
  });

  test("--diff 缺 --wait：拒", () => {
    expect(() => parseArgs(["--diff"])).toThrow("需要 --wait");
    expect(() => parseArgs(["--diff", "main"])).toThrow("需要 --wait");
  });

  test("--wait 只与 --diff 一起用；位置参数与 --only 不许混进 --diff", () => {
    expect(() => parseArgs(["--wait"])).toThrow("只与 --diff");
    expect(() => parseArgs(["main"])).toThrow("只与 --diff");
    expect(() => parseArgs(["--diff", "--wait", "main", "other"])).toThrow("至多一个基线");
    expect(() => parseArgs(["--diff", "--wait", "--only", "core/id.ts"])).toThrow("不能与 --diff");
    expect(() => parseArgs(["--diff", "--wait", "--report-dir", "reports/x"])).toThrow(
      "不能与 --diff",
    );
  });

  test("--only / --report-dir 写在 --diff 前面也不许被静默丢掉", () => {
    expect(() => parseArgs(["--only", "core/id.ts", "--diff", "--wait"])).toThrow("不能与 --diff");
    expect(() => parseArgs(["--report-dir", "reports/x", "--diff", "--wait"])).toThrow(
      "不能与 --diff",
    );
  });
});
