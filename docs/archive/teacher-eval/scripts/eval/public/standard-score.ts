#!/usr/bin/env bun
/**
 * 用既有公开集运行产物离线重算标准指标（不调模型、不花模型钱、不读 DB）：
 * 读 `reports/benchmark/<时刻>/turns.jsonl` 与公开题集 JSONL，按各集官方口径输出每臂分数。
 *
 * 用法：
 *   bun scripts/eval/public/standard-score.ts --suite public-hotpotqa --run reports/benchmark/<时刻>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  type PublicMetricDataset,
  type StandardQuestionMeta,
  standardScoresOf,
  type StandardTurnLike,
} from "./standard-metrics.ts";

const MANIFEST_PATH = "scripts/eval/datasets/benchmark/manifest.json";

/** 试点产物里旧臂名到规范显示名的映射；已是规范名则原样保留。 */
const ARM_DISPLAY_NAMES: Record<string, string> = {
  deep1: "SAG-1",
  shallow2: "shallow-2",
  raw1: "Bitter-3",
  "SAG-1": "SAG-1",
  "shallow-2": "shallow-2",
  "Bitter-3": "Bitter-3",
};

interface RawQuestion {
  readonly id: string;
  readonly goldAnswers?: readonly string[];
  readonly goldUnitIds: readonly string[];
  readonly answerType?: string;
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

export function datasetOf(suite: string): PublicMetricDataset {
  const name = suite.startsWith("public-") ? suite.slice("public-".length) : suite;
  if (
    name === "hotpotqa" ||
    name === "cmrc2018" ||
    name === "dureader-robust" ||
    name === "mmlongdoc"
  ) {
    return name;
  }

  throw new Error(`不认识的数据集 ${suite}`);
}

export function main(argv: readonly string[]): number {
  const { suite, run } = parseArgs(argv);
  const dataset = datasetOf(suite);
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
  const metaById = new Map<string, StandardQuestionMeta>(
    rawQuestions.map((question) => [
      question.id,
      {
        id: question.id,
        goldAnswers: question.goldAnswers ?? [],
        goldUnitIds: question.goldUnitIds,
        ...(question.answerType === undefined ? {} : { answerFormat: question.answerType }),
      },
    ]),
  );
  const turns = readFileSync(join(run, "turns.jsonl"), "utf8")
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as StandardTurnLike)
    .map((turn) => ({ ...turn, arm: ARM_DISPLAY_NAMES[turn.arm] ?? turn.arm }));

  const output = {
    suite,
    run,
    dataset,
    questionCount: rawQuestions.length,
    scores: standardScoresOf(dataset, turns, metaById),
  };
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
