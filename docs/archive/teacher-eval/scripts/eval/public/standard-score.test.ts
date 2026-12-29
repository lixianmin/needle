import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, spyOn, test } from "bun:test";

import { datasetOf, main, parseArgs } from "./standard-score.ts";

async function inTemp(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "public-standard-score-"));
  const old = process.cwd();
  process.chdir(dir);
  try {
    await fn(dir);
  } finally {
    process.chdir(old);
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

describe("standard-score parseArgs 与 datasetOf", () => {
  test("解析参数与缺参报错", () => {
    expect(parseArgs(["--suite", "s", "--run", "r"])).toStrictEqual({ suite: "s", run: "r" });
    expect(() => parseArgs(["--run", "r"])).toThrow(/缺参数 --suite/u);
    expect(() => parseArgs(["--suite", "s"])).toThrow(/缺参数 --run/u);
    expect(() => parseArgs(["--suite", "--run", "r"])).toThrow(/缺参数 --suite/u);
    expect(() => parseArgs(["--suite", "s", "--run", "--x"])).toThrow(/缺参数 --run/u);
  });

  test("datasetOf 识别 public 前缀与四集，未知抛错", () => {
    expect(datasetOf("public-hotpotqa")).toBe("hotpotqa");
    expect(datasetOf("hotpotqa")).toBe("hotpotqa");
    expect(datasetOf("public-cmrc2018")).toBe("cmrc2018");
    expect(datasetOf("public-dureader-robust")).toBe("dureader-robust");
    expect(datasetOf("public-mmlongdoc")).toBe("mmlongdoc");
    expect(() => datasetOf("unknown")).toThrow(/不认识的数据集/u);
  });
});

describe("standard-score main", () => {
  test("四集汇总与旧臂名映射、空行过滤", async () => {
    await inTemp((root) => {
      const manifestPath = join(root, "scripts", "eval", "datasets", "benchmark", "manifest.json");
      writeJson(manifestPath, {
        versions: {
          "public-hotpotqa": { file: "hotpot.jsonl" },
          "public-cmrc2018": { file: "cmrc.jsonl" },
          "public-dureader-robust": { file: "dureader.jsonl" },
          "public-mmlongdoc": { file: "mmlong.jsonl" },
        },
      });
      writeFileSync(
        "hotpot.jsonl",
        [
          "",
          JSON.stringify({
            id: "q1",
            goldAnswers: ["Ada"],
            goldUnitIds: ["u1"],
            answerType: "short",
          }),
          JSON.stringify({ id: "q2", goldAnswers: ["Bob"], goldUnitIds: [] }),
          "",
        ].join("\r\n"),
      );
      writeFileSync(
        "cmrc.jsonl",
        `${JSON.stringify({ id: "q1", goldAnswers: ["甲乙"], goldUnitIds: [] })}\n`,
      );
      writeFileSync(
        "dureader.jsonl",
        `${JSON.stringify({ id: "q1", goldAnswers: ["甲乙丙"], goldUnitIds: [] })}\n`,
      );
      writeFileSync(
        "mmlong.jsonl",
        `${JSON.stringify({ id: "q1", goldAnswers: ["2"], goldUnitIds: [], answerType: "Int" })}\n`,
      );

      mkdirSync("run", { recursive: true });
      const turns = [
        "",
        JSON.stringify({
          arm: "deep1",
          questionId: "q1",
          answer: "Ada",
          evidenceUnitIds: ["u1"],
          citedIds: ["u1"],
        }),
        JSON.stringify({
          arm: "shallow2",
          questionId: "q1",
          answer: "Ada",
          evidenceUnitIds: [],
          citedIds: [],
        }),
        JSON.stringify({
          arm: "raw1",
          questionId: "q2",
          answer: "Bob",
          evidenceUnitIds: [],
          citedIds: [],
        }),
        JSON.stringify({
          arm: "SAG-1",
          questionId: "missing",
          answer: "whatever",
          evidenceUnitIds: [],
          citedIds: [],
        }),
        "",
      ].join("\n");
      writeFileSync(join("run", "turns.jsonl"), turns);

      let out = "";
      const spy = spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
        out += String(chunk);
        return true;
      });
      try {
        expect(main(["--suite", "public-hotpotqa", "--run", "run"])).toBe(0);
        const hotpot = JSON.parse(out) as {
          suite: string;
          dataset: string;
          questionCount: number;
          scores: { arm: string; em: number; supportEm: number | null }[];
        };
        expect(hotpot).toMatchObject({
          suite: "public-hotpotqa",
          dataset: "hotpotqa",
          questionCount: 2,
        });
        expect(hotpot.scores.map((score) => score.arm)).toStrictEqual([
          "SAG-1",
          "shallow-2",
          "Bitter-3",
        ]);
        const sag = hotpot.scores.find((score) => score.arm === "SAG-1");
        expect(sag?.em).toBe(1);
        expect(sag?.supportEm).toBe(1);

        for (const [suite, dataset] of [
          ["public-cmrc2018", "cmrc2018"],
          ["public-dureader-robust", "dureader-robust"],
          ["public-mmlongdoc", "mmlongdoc"],
        ] as const) {
          out = "";
          expect(main(["--suite", suite, "--run", "run"])).toBe(0);
          const parsed = JSON.parse(out) as {
            dataset: string;
            scores: { arm: string; em: number }[];
          };
          expect(parsed.dataset).toBe(dataset);
          expect(parsed.scores.length).toBeGreaterThan(0);
        }
      } finally {
        spy.mockRestore();
      }
    });
  });

  test("缺套件与坏参数抛错", async () => {
    await inTemp((root) => {
      writeJson(join(root, "scripts", "eval", "datasets", "benchmark", "manifest.json"), {
        versions: {},
      });
      expect(() => main(["--suite", "public-hotpotqa", "--run", "run"])).toThrow(
        /manifest 里没有题集/u,
      );
      expect(() => main(["--suite", "unknown", "--run", "run"])).toThrow(/不认识的数据集/u);
      expect(() => main(["--suite", "public-hotpotqa"])).toThrow(/缺参数 --run/u);
    });
  });
});
