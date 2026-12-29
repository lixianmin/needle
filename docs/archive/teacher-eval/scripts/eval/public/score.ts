#!/usr/bin/env bun
/**
 * 公开集运行结果补充汇总：读 `reports/benchmark/<时刻>/` 的 turns.jsonl + summary.json
 * 与公开题集 JSONL，输出每臂 EM/F1、页级证据召回精准、gold 引用命中，并带出原报告的核心指标。
 *
 * 用法：`ENV=dev bun scripts/eval/public/score.ts --suite public-mmlongdoc --run reports/benchmark/<时刻>`
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Database } from "bun:sqlite";

import { viper } from "../../../app/viper.ts";
import { type PublicQuestionMeta, type PublicTurnLike, scoreTurnsOf } from "./metrics.ts";

const MANIFEST_PATH = "scripts/eval/datasets/benchmark/manifest.json";

interface RawQuestion {
  readonly id: string;
  readonly bookId: string;
  readonly goldAnswers?: readonly string[];
  readonly goldPages?: readonly number[];
  readonly goldUnitIds: readonly string[];
}

type RawTurn = PublicTurnLike;

export function parseArgs(argv: readonly string[]): { suite: string; run: string } {
  const valueOf = (name: string): string => {
    const index = argv.indexOf(name);
    const value = index === -1 ? undefined : argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`缺参数 ${name}`);
    }

    return value;
  };

  return { suite: valueOf("--suite"), run: valueOf("--run") };
}

export function main(argv: readonly string[]): number {
  const { suite, run } = parseArgs(argv);
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
    versions: Record<string, { file: string }>;
  };
  const entry = manifest.versions[suite];
  if (entry === undefined) {
    throw new Error(`manifest 里没有题集 ${suite}`);
  }

  const questionLines = readFileSync(entry.file, "utf8")
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "");
  const rawQuestions = questionLines.map((line) => JSON.parse(line) as RawQuestion);
  const metaById = new Map<string, PublicQuestionMeta>(
    rawQuestions.map((question) => [
      question.id,
      {
        id: question.id,
        goldAnswers: question.goldAnswers ?? [],
        goldUnitIds: question.goldUnitIds,
        ...(question.goldPages === undefined ? {} : { goldPages: question.goldPages }),
      },
    ]),
  );
  const turns = readFileSync(join(run, "turns.jsonl"), "utf8")
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as RawTurn);

  const pageByUnitId = new Map<string, number>();
  if (rawQuestions.some((question) => (question.goldPages ?? []).length > 0)) {
    const bookIds = [...new Set(rawQuestions.map((question) => question.bookId))];
    const dbPath = viper.getString("db.path", "data/teacher.db");
    const db = new Database(dbPath, { create: false });
    try {
      const placeholders = bookIds.map(() => "?").join(",");
      const rows = db
        .query(`SELECT id, page FROM unit WHERE book_id IN (${placeholders})`)
        .all(...bookIds) as { id: string; page: number }[];
      for (const row of rows) {
        pageByUnitId.set(row.id, row.page);
      }
    } finally {
      db.close();
    }
  }

  const scores = scoreTurnsOf(turns, metaById, pageByUnitId);
  const summary = JSON.parse(readFileSync(join(run, "summary.json"), "utf8")) as {
    arms?: unknown;
    metrics?: unknown;
    cost?: unknown;
    judge?: unknown;
  };
  const output = {
    suite,
    run,
    questionCount: rawQuestions.length,
    scores,
    metrics: summary.metrics ?? null,
    judge: summary.judge ?? null,
    cost: summary.cost ?? null,
  };
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
