import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, spyOn, test } from "bun:test";

import { viper } from "../../../app/viper.ts";
import { main, parseArgs } from "./score.ts";

async function inTemp(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "public-score-"));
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

describe("score parseArgs", () => {
  test("解析 --suite/--run 与缺参报错", () => {
    expect(parseArgs(["--suite", "s", "--run", "r"])).toStrictEqual({ suite: "s", run: "r" });
    expect(() => parseArgs(["--run", "r"])).toThrow(/缺参数 --suite/u);
    expect(() => parseArgs(["--suite", "s"])).toThrow(/缺参数 --run/u);
    expect(() => parseArgs(["--suite", "--run", "r"])).toThrow(/缺参数 --suite/u);
    expect(() => parseArgs(["--suite", "s", "--run", "--x"])).toThrow(/缺参数 --run/u);
  });
});

describe("score main", () => {
  test("读 DB 页映射、汇总 turns 与透传 summary 指标", async () => {
    await inTemp((root) => {
      writeJson(join(root, "scripts", "eval", "datasets", "benchmark", "manifest.json"), {
        versions: {
          "suite-multi": { file: "questions.jsonl" },
          "suite-plain": { file: "questions-plain.jsonl" },
        },
      });
      writeFileSync(
        "questions.jsonl",
        [
          "",
          JSON.stringify({
            id: "q1",
            bookId: "b1",
            goldAnswers: ["Ada"],
            goldPages: [3],
            goldUnitIds: ["u1"],
          }),
          JSON.stringify({
            id: "q2",
            bookId: "b2",
            goldAnswers: ["Bob"],
            goldUnitIds: ["u2"],
          }),
          "",
        ].join("\r\n"),
      );
      writeFileSync(
        "questions-plain.jsonl",
        `${JSON.stringify({ id: "q1", bookId: "b1", goldUnitIds: ["u1"] })}\n`,
      );

      const dbPath = viper.getString("db.path", "data/teacher.db");
      mkdirSync(dirname(dbPath), { recursive: true });
      const db = new Database(dbPath, { create: true });
      db.run("CREATE TABLE unit (id TEXT, page INTEGER, book_id TEXT)");
      db.run("INSERT INTO unit (id, page, book_id) VALUES (?, ?, ?)", ["u1", 3, "b1"]);
      db.run("INSERT INTO unit (id, page, book_id) VALUES (?, ?, ?)", ["u2", 4, "b2"]);
      db.close();

      mkdirSync("run", { recursive: true });
      writeFileSync(
        join("run", "turns.jsonl"),
        [
          "",
          JSON.stringify({
            arm: "A",
            questionId: "q1",
            answer: "Ada",
            evidenceUnitIds: ["u1", "u2"],
            citedIds: ["u1", "u2"],
          }),
          JSON.stringify({
            arm: "B",
            questionId: "q2",
            answer: "wrong",
            evidenceUnitIds: ["u2"],
            citedIds: [],
          }),
          "",
        ].join("\n"),
      );
      writeJson(join("run", "summary.json"), {
        metrics: { m: 1 },
        judge: { j: 2 },
        cost: { c: 3 },
      });

      let out = "";
      const spy = spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
        out += String(chunk);
        return true;
      });
      try {
        expect(main(["--suite", "suite-multi", "--run", "run"])).toBe(0);
        const parsed = JSON.parse(out) as {
          suite: string;
          run: string;
          questionCount: number;
          metrics: unknown;
          judge: unknown;
          cost: unknown;
          scores: { arm: string; em: number; pageRecall: number | null }[];
        };
        expect(parsed).toMatchObject({
          suite: "suite-multi",
          run: "run",
          questionCount: 2,
          metrics: { m: 1 },
          judge: { j: 2 },
          cost: { c: 3 },
        });
        const armA = parsed.scores.find((score) => score.arm === "A");
        expect(armA?.em).toBe(1);
        expect(armA?.pageRecall).toBe(1);
        expect(armA?.pageRecall).not.toBeNull();

        out = "";
        expect(main(["--suite", "suite-plain", "--run", "run"])).toBe(0);
        const plain = JSON.parse(out) as {
          scores: { arm: string; pageRecall: number | null }[];
        };
        expect(plain.scores.find((score) => score.arm === "A")?.pageRecall).toBeNull();

        writeJson(join("run", "summary.json"), {});
        out = "";
        expect(main(["--suite", "suite-plain", "--run", "run"])).toBe(0);
        const emptySummary = JSON.parse(out) as {
          metrics: unknown;
          judge: unknown;
          cost: unknown;
        };
        expect(emptySummary).toMatchObject({ metrics: null, judge: null, cost: null });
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
      expect(() => main(["--suite", "missing", "--run", "run"])).toThrow(/manifest 里没有题集/u);
      expect(() => main(["--suite", "missing"])).toThrow(/缺参数 --run/u);
    });
  });
});
