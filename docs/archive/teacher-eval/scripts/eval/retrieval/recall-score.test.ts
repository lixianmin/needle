import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, spyOn, test } from "bun:test";

import { displayArmOf, main, parseArgs } from "./recall-score.ts";

async function inTemp(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "recall-score-"));
  const old = process.cwd();
  process.chdir(dir);
  try {
    await fn(dir);
  } finally {
    process.chdir(old);
    rmSync(dir, { recursive: true, force: true });
  }
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function captureOutput(): { readonly text: () => string; readonly restore: () => void } {
  let out = "";
  const spy = spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    out += String(chunk);
    return true;
  });
  return {
    text: () => out,
    restore: () => spy.mockRestore(),
  };
}

describe("recall-score 参数与臂名", () => {
  test("解析 --suite/--run 与缺参报错", () => {
    expect(parseArgs(["--suite", "s", "--run", "r"])).toStrictEqual({ suite: "s", run: "r" });
    expect(() => parseArgs(["--run", "r"])).toThrow(/缺参数 --suite/u);
    expect(() => parseArgs(["--suite", "s"])).toThrow(/缺参数 --run/u);
    expect(() => parseArgs(["--suite", "--run", "r"])).toThrow(/缺参数 --suite/u);
    expect(() => parseArgs(["--suite", "s", "--run"])).toThrow(/缺参数 --run/u);
  });

  test("旧臂名映射到规范显示名，未知名原样保留", () => {
    expect(displayArmOf("deep1")).toBe("SAG-1");
    expect(displayArmOf("shallow2")).toBe("shallow-2");
    expect(displayArmOf("raw1")).toBe("Bitter-3");
    expect(displayArmOf("bitter-3")).toBe("Bitter-3");
    expect(displayArmOf("custom")).toBe("custom");
  });
});

describe("recall-score main", () => {
  test("读题集与 turns 输出指标与表格", async () => {
    await inTemp(async () => {
      write(
        "scripts/eval/datasets/benchmark/manifest.json",
        JSON.stringify({ versions: { suite: { file: "questions.jsonl" } } }),
      );
      write("questions.jsonl", `${JSON.stringify({ id: "q1", goldUnitIds: ["u1", "u2"] })}\n\n`);
      write(
        "run/turns.jsonl",
        [
          JSON.stringify({ arm: "deep1", questionId: "q1", evidenceUnitIds: ["u1"] }),
          JSON.stringify({ arm: "raw1", questionId: "q1", evidenceUnitIds: ["u1", "u2"] }),
        ].join("\n"),
      );
      write("run/ignored.txt", "x");
      const output = captureOutput();
      try {
        expect(main(["--suite", "suite", "--run", "run"])).toBe(0);
        const parsed = JSON.parse(output.text()) as {
          readonly suite: string;
          readonly questionCount: number;
          readonly table: string;
          readonly scores: readonly {
            readonly arm: string;
            readonly metrics: readonly {
              readonly k: number;
              readonly recall: number;
              readonly allEvidence: number;
            }[];
          }[];
        };
        expect(parsed.suite).toBe("suite");
        expect(parsed.questionCount).toBe(1);
        expect(parsed.scores[0]).toMatchObject({ arm: "SAG-1" });
        expect(parsed.scores[0]?.metrics.at(0)).toStrictEqual({
          k: 8,
          recall: 0.5,
          allEvidence: 0,
        });
        expect(parsed.scores[1]).toMatchObject({ arm: "Bitter-3" });
        expect(parsed.table).toContain("| Recall@8 | 0.500 | 1.000 |");
      } finally {
        output.restore();
      }
    });
  });

  test("缺套件报错", async () => {
    await inTemp(() => {
      write("scripts/eval/datasets/benchmark/manifest.json", JSON.stringify({ versions: {} }));
      expect(() => main(["--suite", "missing", "--run", "run"])).toThrow(
        /manifest 里没有题集 missing/u,
      );
    });
  });
});
