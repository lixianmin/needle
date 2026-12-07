import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  configTargetsOf,
  mergedScope,
  readStrykerConfig,
  readStrykerConfigs,
  reportNameOf,
  runMutationOutcome,
  scopedFilesOf,
  strykerConfigFiles,
  strykerLogNameOf,
} from "../src/run.js";

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "needle-configs-"));
}

function writeConfig(dir: string, name: string, config: unknown): void {
  writeFileSync(join(dir, name), JSON.stringify(config));
}

/** 报告里一份最小的 `files`：`killed` 个 Killed + `survived` 个 Survived。 */
function report(killed: number, survived: number): unknown {
  const mutants = [
    ...Array.from({ length: killed }, () => ({ status: "Killed" })),
    ...Array.from({ length: survived }, () => ({
      status: "Survived",
      mutatorName: "ConditionalExpression",
      location: { start: { line: 3 } },
    })),
  ];

  return { files: { "core/a.ts": { mutants } } };
}

describe("readStrykerConfig 的多配置面", () => {
  test("读指定配置：file / inPlace / incrementalFile 都从那份文件来", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", { mutate: ["core/**/*.ts"] });
    writeConfig(dir, "stryker.logo.conf.json", {
      mutate: ["logo/**/*.ts"],
      inPlace: true,
      incremental: true,
      incrementalFile: "reports/stryker-incremental.logo.json",
    });

    const base = readStrykerConfig(dir);
    const logo = readStrykerConfig(dir, "stryker.logo.conf.json");

    expect(base.file).toBe("stryker.conf.json");
    expect(base.inPlace).toBe(false);
    expect(base.incrementalFile).toBeNull();
    expect(logo.file).toBe("stryker.logo.conf.json");
    expect(logo.inPlace).toBe(true);
    expect(logo.incrementalFile).toBe("reports/stryker-incremental.logo.json");
    rmSync(dir, { recursive: true, force: true });
  });

  test("incremental 为 true 却没写 incrementalFile：抛（会踩别人的缓存）", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", { mutate: ["core/**/*.ts"], incremental: true });

    expect(() => readStrykerConfig(dir)).toThrow(/必须写 incrementalFile/u);
    rmSync(dir, { recursive: true, force: true });
  });

  test("incremental 为 false：不写 incrementalFile 也合法", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", { mutate: ["core/**/*.ts"], incremental: false });

    expect(readStrykerConfig(dir).incrementalFile).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });

  test("坏配置要点名是哪一份文件", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.got.conf.json", { mutate: [] });

    expect(() => readStrykerConfig(dir, "stryker.got.conf.json")).toThrow(
      /stryker\.got\.conf\.json 的 mutate/u,
    );
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("strykerConfigFiles 与 readStrykerConfigs", () => {
  test("glob 根目录的 stryker*.conf.json：字典序，别的 json 不算", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.logo.conf.json", { mutate: ["logo/**/*.ts"] });
    writeConfig(dir, "stryker.conf.json", { mutate: ["core/**/*.ts"] });
    writeConfig(dir, "package.json", {});

    expect(strykerConfigFiles(dir)).toStrictEqual(["stryker.conf.json", "stryker.logo.conf.json"]);
    expect(readStrykerConfigs(dir).map((config) => config.file)).toStrictEqual([
      "stryker.conf.json",
      "stryker.logo.conf.json",
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  test("一份配置都没有：抛，不静默空跑", () => {
    const dir = tempRoot();

    expect(() => strykerConfigFiles(dir)).toThrow(/没有 stryker\*\.conf\.json/u);
    rmSync(dir, { recursive: true, force: true });
  });

  test("两份配置写同一个 incrementalFile：抛，点名两份", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", {
      mutate: ["core/**/*.ts"],
      incremental: true,
      incrementalFile: "reports/inc.json",
    });
    writeConfig(dir, "stryker.logo.conf.json", {
      mutate: ["logo/**/*.ts"],
      incremental: true,
      incrementalFile: "reports/inc.json",
    });

    expect(() => readStrykerConfigs(dir)).toThrow(/都写 reports\/inc\.json/u);
    rmSync(dir, { recursive: true, force: true });
  });

  test("同一个 incrementalFile 写成不同字面（.\/reports/ vs reports/）：也算撞车", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", {
      mutate: ["core/**/*.ts"],
      incremental: true,
      incrementalFile: "./reports/inc.json",
    });
    writeConfig(dir, "stryker.logo.conf.json", {
      mutate: ["logo/**/*.ts"],
      incremental: true,
      incrementalFile: "reports/inc.json",
    });

    expect(() => readStrykerConfigs(dir)).toThrow(/incrementalFile 撞车/u);
    rmSync(dir, { recursive: true, force: true });
  });

  test("每份配置独立的 incrementalFile：通过", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", {
      mutate: ["core/**/*.ts"],
      incremental: true,
      incrementalFile: "reports/inc-honox.json",
    });
    writeConfig(dir, "stryker.logo.conf.json", {
      mutate: ["logo/**/*.ts"],
      incremental: true,
      incrementalFile: "reports/inc-logo.json",
    });

    expect(readStrykerConfigs(dir)).toHaveLength(2);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("报告与日志的命名", () => {
  test("主配置保住 mutation.json，其余带后缀", () => {
    expect(reportNameOf("stryker.conf.json")).toBe("mutation.json");
    expect(reportNameOf("stryker.logo.conf.json")).toBe("mutation.logo.json");
    expect(strykerLogNameOf("stryker.conf.json")).toBe("stryker.log");
    expect(strykerLogNameOf("stryker.got.conf.json")).toBe("stryker.got.log");
  });
});

describe("mergedScope", () => {
  test("范围取并集；多配置不给合并门槛（合并分与单份门槛不可比）", () => {
    const configs = readStrykerConfigs(
      (() => {
        const dir = tempRoot();
        writeConfig(dir, "stryker.conf.json", {
          mutate: ["core/**/*.ts"],
          thresholds: { break: 90 },
        });
        writeConfig(dir, "stryker.logo.conf.json", {
          mutate: ["logo/**/*.ts", "core/**/*.ts"],
          thresholds: { break: 85 },
        });

        return dir;
      })(),
    );

    expect(mergedScope(configs).mutate).toStrictEqual(["core/**/*.ts", "logo/**/*.ts"]);
    // honox 93.7 / logo 85.5 那种「一份过一份不过」下，合并分不能对任何一份门槛。
    expect(mergedScope(configs).break).toBeNull();
    expect(mergedScope([]).break).toBeNull();
  });

  test("单配置：门槛照旧用自己那份", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", { mutate: ["core/**/*.ts"], thresholds: { break: 90 } });

    expect(mergedScope(readStrykerConfigs(dir)).break).toBe(90);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("configTargetsOf / scopedFilesOf", () => {
  test("没有 --only：每份配置各一个 target", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", { mutate: ["core/**/*.ts"] });
    writeConfig(dir, "stryker.logo.conf.json", { mutate: ["logo/**/*.ts"] });

    const targets = configTargetsOf({ root: dir, reportDir: "reports/x" });

    expect(targets.map((target) => target.config.file)).toStrictEqual([
      "stryker.conf.json",
      "stryker.logo.conf.json",
    ]);
    expect(targets.every((target) => target.only === undefined)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test("--only：只留给命中自己范围的配置，范围外的文件被滤掉", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", { mutate: ["core/**/*.ts"] });
    writeConfig(dir, "stryker.logo.conf.json", { mutate: ["logo/**/*.ts"] });

    const targets = configTargetsOf({
      root: dir,
      reportDir: "reports/x",
      only: "core/a.ts,logo/b.ts",
    });

    expect(targets).toStrictEqual([
      { config: readStrykerConfig(dir), only: "core/a.ts" },
      { config: readStrykerConfig(dir, "stryker.logo.conf.json"), only: "logo/b.ts" },
    ]);
    expect(scopedFilesOf(readStrykerConfig(dir), "")).toStrictEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });

  test("--only 一份配置都不命中：抛，不静默当「跑完了」", () => {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", { mutate: ["core/**/*.ts"] });

    expect(() => configTargetsOf({ root: dir, reportDir: "reports/x", only: "docs/a.md" })).toThrow(
      /不在任何 stryker 配置/u,
    );
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("runMutationOutcome 的多配置循环", () => {
  /** 两份配置：主配置门槛 50，logo 配置门槛 99，各自写自己的 json 报告。 */
  function multiRoot(): string {
    const dir = tempRoot();
    writeConfig(dir, "stryker.conf.json", {
      mutate: ["core/**/*.ts"],
      thresholds: { break: 50 },
      jsonReporter: { fileName: "reports/mutation/base.json" },
    });
    writeConfig(dir, "stryker.logo.conf.json", {
      mutate: ["logo/**/*.ts"],
      thresholds: { break: 99 },
      jsonReporter: { fileName: "reports/mutation/logo.json" },
      inPlace: true,
    });
    writeConfig(dir, "stryker.quiet.conf.json", {
      mutate: ["quiet/**/*.ts"],
      jsonReporter: { fileName: "reports/mutation/quiet.json" },
    });

    return dir;
  }

  /** 配置名 → 它自己那份 json 报告（`jsonReporter.fileName`）。 */
  function reportFileOf(configFile: string): string {
    if (configFile === "stryker.logo.conf.json") {
      return "reports/mutation/logo.json";
    }

    return configFile === "stryker.quiet.conf.json"
      ? "reports/mutation/quiet.json"
      : "reports/mutation/base.json";
  }

  test("逐个跑：每份配置各出报告、各留日志，退出码取最差，桶相加", () => {
    const dir = multiRoot();
    const calls: string[][] = [];
    const outcome = runMutationOutcome({
      root: dir,
      reportDir: "reports/stamp",
      stryker: (_root, args) => {
        calls.push([...args]);
        const configFile = args[2] ?? "";
        mkdirSync(join(dir, "reports/mutation"), { recursive: true });
        // logo 那份：1 杀 1 活 = 50% < 99 → 红；其余 100% → 绿。
        writeFileSync(
          join(dir, reportFileOf(configFile)),
          JSON.stringify(configFile === "stryker.logo.conf.json" ? report(1, 1) : report(2, 0)),
        );

        return { status: 0, stdout: "", stderr: "", spawnError: null };
      },
    });

    expect(calls).toHaveLength(3);
    // 配置名逐个传给 stryker，`--inPlace` 跟着配置走。
    expect(calls[0]).toContain("stryker.conf.json");
    expect(calls[0]).not.toContain("--inPlace");
    expect(calls[1]).toContain("stryker.logo.conf.json");
    expect(calls[1]).toContain("--inPlace");

    expect(existsSync(join(dir, "reports/stamp/mutation.json"))).toBe(true);
    expect(existsSync(join(dir, "reports/stamp/mutation.logo.json"))).toBe(true);
    expect(existsSync(join(dir, "reports/stamp/mutation.quiet.json"))).toBe(true);
    expect(existsSync(join(dir, "reports/stamp/stryker.log"))).toBe(true);
    expect(existsSync(join(dir, "reports/stamp/stryker.logo.log"))).toBe(true);

    expect(outcome.code).toBe(1);
    // 一份过一份不过：判定看各配置自己的退出码，不拿合并分对单份门槛。
    expect(outcome.scopes).toStrictEqual([
      { file: "stryker.conf.json", score: 100, breaking: 50, code: 0 },
      { file: "stryker.logo.conf.json", score: 50, breaking: 99, code: 1 },
      { file: "stryker.quiet.conf.json", score: 100, breaking: null, code: 0 },
    ]);
    expect(outcome.tally?.killed).toBe(5);
    expect(outcome.tally?.survived).toBe(1);
    expect(outcome.survivedFiles).toStrictEqual(["core/a.ts"]);
    expect(outcome.survivedCounts).toStrictEqual({ "core/a.ts": 1 });
    expect(outcome.survivedLocations).toStrictEqual({ "core/a.ts": 3 });
    rmSync(dir, { recursive: true, force: true });
  });

  test("--force 传给每份配置（全量车道不读增量缓存）", () => {
    const dir = multiRoot();
    const calls: string[][] = [];
    runMutationOutcome({
      root: dir,
      reportDir: "reports/stamp",
      force: true,
      stryker: (_root, args) => {
        calls.push([...args]);

        return { status: 1, stdout: "", stderr: "", spawnError: null };
      },
    });

    expect(calls.every((args) => args.includes("--force"))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test("有一份没产出报告：合并后 tally 为 null（缺一份不当成一个分数）", () => {
    const dir = multiRoot();
    const outcome = runMutationOutcome({
      root: dir,
      reportDir: "reports/stamp",
      stryker: (_root, args) => {
        const configFile = args[2] ?? "";
        if (configFile === "stryker.quiet.conf.json") {
          return { status: null, stdout: "", stderr: "", spawnError: "ENOENT bunx" };
        }

        const target = join(dir, "reports/mutation", "base.json");
        mkdirSync(join(dir, "reports/mutation"), { recursive: true });
        writeFileSync(target, JSON.stringify(report(2, 0)));

        return { status: 0, stdout: "", stderr: "", spawnError: null };
      },
    });

    expect(outcome.tally).toBeNull();
    expect(outcome.score).toBeNull();
    expect(outcome.code).toBe(1);
    expect(outcome.spawnError).toBe("ENOENT bunx");
    rmSync(dir, { recursive: true, force: true });
  });

  test("--only 指定单个文件：只有命中的那份配置被跑", () => {
    const dir = multiRoot();
    const calls: string[][] = [];
    const outcome = runMutationOutcome({
      root: dir,
      reportDir: "reports/stamp",
      only: "core/a.ts",
      lane: "diff",
      stryker: (_root, args) => {
        calls.push([...args]);
        const target = join(dir, "reports/mutation", "base.json");
        mkdirSync(join(dir, "reports/mutation"), { recursive: true });
        writeFileSync(target, JSON.stringify(report(2, 0)));

        return { status: 0, stdout: "", stderr: "", spawnError: null };
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--mutate");
    expect(calls[0]).toContain("core/a.ts");
    expect(calls[0]).not.toContain("--ignoreStatic");
    expect(outcome.code).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });

  test("主配置的日志保留 stryker 原文（失败现场能读）", () => {
    const dir = multiRoot();
    runMutationOutcome({
      root: dir,
      reportDir: "reports/stamp",
      stryker: () => ({ status: 1, stdout: "out\n", stderr: "boom\n", spawnError: null }),
    });

    expect(readFileSync(join(dir, "reports/stamp/stryker.log"), "utf8")).toContain("boom");
    expect(readFileSync(join(dir, "reports/stamp/stryker.logo.log"), "utf8")).toContain("boom");
    rmSync(dir, { recursive: true, force: true });
  });
});
