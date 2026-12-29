#!/usr/bin/env bun
/**
 * 共用证据召回离线汇总：读任意公开集的 runs turns.jsonl 与题集 JSONL，
 * 输出每臂 Recall@8/10、AllEvidence@8/10 与逐题漏召回明细（不调模型、不读库）。
 *
 * 用法：
 *   bun scripts/eval/retrieval/recall-score.ts --suite public-hotpotqa --run reports/benchmark/<时刻>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  RECALL_KS,
  type RecallQuestionMeta,
  recallScoresOf,
  recallTableMarkdownOf,
} from "./recall.ts";

const MANIFEST_PATH = "scripts/eval/datasets/benchmark/manifest.json";

const ARM_DISPLAY_NAMES: Record<string, string> = {
  deep1: "SAG-1",
  "sag-1": "SAG-1",
  SAG1: "SAG-1",
  shallow2: "shallow-2",
  "shallow-2": "shallow-2",
  raw1: "Bitter-3",
  "bitter-3": "Bitter-3",
  bitter3: "Bitter-3",
  "Bitter-3": "Bitter-3",
};

interface RawQuestion {
  readonly id: string;
  readonly goldUnitIds: readonly string[];
}

interface RawTurn {
  readonly arm: string;
  readonly questionId: string;
  readonly evidenceUnitIds: readonly string[];
}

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

export function displayArmOf(arm: string): string {
  return ARM_DISPLAY_NAMES[arm] ?? arm;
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

  const questions = readFileSync(entry.file, "utf8")
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as RawQuestion);
  const metaById = new Map<string, RecallQuestionMeta>(
    questions.map((question) => [
      question.id,
      { id: question.id, goldUnitIds: question.goldUnitIds },
    ]),
  );
  const turns = readFileSync(join(run, "turns.jsonl"), "utf8")
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as RawTurn)
    .map((turn) => ({
      arm: displayArmOf(turn.arm),
      questionId: turn.questionId,
      evidenceUnitIds: turn.evidenceUnitIds,
    }));
  const scores = recallScoresOf(turns, metaById, RECALL_KS);
  const output = {
    suite,
    run,
    questionCount: questions.length,
    scores,
    table: recallTableMarkdownOf(scores, RECALL_KS),
  };
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
