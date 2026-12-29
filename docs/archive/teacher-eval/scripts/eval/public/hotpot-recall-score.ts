#!/usr/bin/env bun
/**
 * HotpotQA supporting-fact Recall@8 离线复算：段级（goldUnitIds）与句级
 * （原始 supporting_facts 的 title+sent_id，按标题段落文本命中）。
 * 读既有 turns.jsonl、题集 JSONL、原始 rows.json 与 unit 库，不调模型。
 *
 * 用法：
 *   bun scripts/eval/public/hotpot-recall-score.ts --suite public-hotpotqa \
 *     --run reports/benchmark/<时刻> --raw data/public-datasets/hotpotqa/rows.json \
 *     --db data/teacher_dev.db
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Database } from "bun:sqlite";

import {
  type EvidenceText,
  type HotpotQuestionRecallMeta,
  type HotpotRecallTurn,
  type HotpotSentenceGold,
  hotpotRecallScoresOf,
} from "./metrics.ts";

const MANIFEST_PATH = "scripts/eval/datasets/benchmark/manifest.json";

const ARM_DISPLAY_NAMES: Record<string, string> = {
  deep1: "SAG-1",
  shallow2: "shallow-2",
  raw1: "Bitter-3",
  "SAG-1": "SAG-1",
  "shallow-2": "shallow-2",
  "Bitter-3": "Bitter-3",
  "bitter-3": "Bitter-3",
};

interface RawQuestion {
  readonly id: string;
  readonly bookId: string;
  readonly sourceRef: string;
  readonly goldUnitIds: readonly string[];
}

interface RawHotpotRow {
  readonly id: string;
  readonly context: {
    readonly title: readonly string[];
    readonly sentences: readonly (readonly string[])[];
  };
  readonly supporting_facts: {
    readonly title: readonly string[];
    readonly sent_id: readonly number[];
  };
}

interface RawTurn {
  readonly arm: string;
  readonly questionId: string;
  readonly evidenceUnitIds: readonly string[];
}

interface UnitRecord {
  readonly id: string;
  readonly bookId: string;
  readonly sourcePath: string | null;
  readonly text: string;
}

function parseArgs(argv: readonly string[]): {
  suite: string;
  run: string;
  raw: string;
  db: string;
} {
  const valueOf = (name: string): string => {
    const index = argv.indexOf(name);
    const value = index === -1 ? undefined : argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`缺参数 ${name}`);
    }

    return value;
  };

  return {
    suite: valueOf("--suite"),
    run: valueOf("--run"),
    raw: valueOf("--raw"),
    db: valueOf("--db"),
  };
}

function readLines(path: string): string[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "");
}

function rawRowsById(path: string): Map<string, RawHotpotRow> {
  const payload = JSON.parse(readFileSync(path, "utf8")) as {
    readonly rows: readonly { readonly row?: RawHotpotRow }[];
  };
  const byId = new Map<string, RawHotpotRow>();
  for (const entry of payload.rows) {
    if (entry.row !== undefined) {
      byId.set(entry.row.id, entry.row);
    }
  }

  return byId;
}

function headingOf(sourcePath: string | null): number {
  const match = /^p(\d+)-/u.exec(sourcePath ?? "");
  return match === null ? -1 : Number(match[1]);
}

function goldSentencesOf(row: RawHotpotRow): HotpotSentenceGold[] {
  const titles = row.supporting_facts.title;
  const sentIds = row.supporting_facts.sent_id;
  const contextTitles = row.context.title;
  const contextSentences = row.context.sentences;
  const facts: HotpotSentenceGold[] = [];
  for (let index = 0; index < Math.min(titles.length, sentIds.length); index += 1) {
    const title = titles[index];
    const sentId = sentIds[index];
    if (title === undefined || sentId === undefined) {
      continue;
    }

    const contextIndex = contextTitles.indexOf(title);
    const sentence = contextIndex === -1 ? undefined : contextSentences[contextIndex]?.[sentId];
    if (sentence !== undefined) {
      facts.push({ title, sentId, text: sentence });
    }
  }

  return facts;
}

function main(argv: readonly string[]): number {
  const { suite, run, raw, db: dbPath } = parseArgs(argv);
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
    versions: Record<string, { file: string }>;
  };
  const entry = manifest.versions[suite];
  if (entry === undefined) {
    throw new Error(`manifest 里没有题集 ${suite}`);
  }

  const rawQuestions = readLines(entry.file).map((line) => JSON.parse(line) as RawQuestion);
  const rows = rawRowsById(raw);
  const rowsByQuestion = new Map<string, RawHotpotRow>();
  const rowsByBook = new Map<string, RawHotpotRow>();
  for (const question of rawQuestions) {
    const rowId = question.sourceRef.slice(question.sourceRef.indexOf("#") + 1);
    const row = rows.get(rowId);
    if (row === undefined) {
      throw new Error(`题 ${question.id} 缺原始行 ${rowId}`);
    }

    rowsByQuestion.set(question.id, row);
    rowsByBook.set(question.bookId, row);
  }

  const bookIds = [...new Set(rawQuestions.map((question) => question.bookId))];
  const placeholders = bookIds.map(() => "?").join(",");
  const db = new Database(dbPath, { create: false });
  let units: UnitRecord[];
  try {
    units = db
      .query(
        `SELECT id, book_id AS bookId, source_path AS sourcePath, text FROM unit WHERE book_id IN (${placeholders})`,
      )
      .all(...bookIds) as UnitRecord[];
  } finally {
    db.close();
  }

  const evidenceByUnitId = new Map<string, EvidenceText>();
  for (const unit of units) {
    const row = rowsByBook.get(unit.bookId);
    if (row === undefined) {
      continue;
    }

    const index = headingOf(unit.sourcePath);
    const title = index === -1 ? "" : (row.context.title[index] ?? "");
    evidenceByUnitId.set(unit.id, { title, text: unit.text });
  }

  const metaById = new Map<string, HotpotQuestionRecallMeta>();
  for (const question of rawQuestions) {
    const row = rowsByQuestion.get(question.id);
    if (row === undefined) {
      continue;
    }

    metaById.set(question.id, {
      id: question.id,
      goldUnitIds: question.goldUnitIds,
      goldSentences: goldSentencesOf(row),
    });
  }

  const rawTurns = readLines(join(run, "turns.jsonl")).map((line) => JSON.parse(line) as RawTurn);
  const turns: HotpotRecallTurn[] = rawTurns.map((turn) => ({
    arm: ARM_DISPLAY_NAMES[turn.arm] ?? turn.arm,
    questionId: turn.questionId,
    evidenceUnitIds: turn.evidenceUnitIds,
  }));
  const output = {
    suite,
    run,
    questionCount: rawQuestions.length,
    scores: hotpotRecallScoresOf(turns, metaById, evidenceByUnitId),
  };
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
