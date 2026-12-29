#!/usr/bin/env bun
/**
 * 公开集构建：把 `data/public-datasets/` 的原始数据转成我们的评测题集与语料。
 *
 * 步骤：适配器转统一样本 → 写 Markdown 语料目录（MMLongBench 按 PDF 页抽文，一页一个 unit）
 * → 调导入服务落库 → 查 unit id 回填 goldUnitIds → 写
 * `scripts/eval/datasets/public/<suite>/questions.jsonl` 并更新 benchmark manifest。
 *
 * 依赖 `ENV=dev` 的库（缺省 data/teacher_dev.db）；不联网（先跑 download.ts）。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { Database } from "bun:sqlite";

import { openDb, migrate } from "../../../app/dao/db.ts";
import { queryUnits, type UnitRow } from "../../../app/dao/unit.ts";
import { readPdf } from "../../../app/import/pdf-reader.ts";
import { createImportService } from "../../../app/import/service.ts";
import { viper } from "../../../app/viper.ts";
import { joinLines } from "../../../core/text/normalize.ts";
import {
  hotpotToSamples,
  mmlongDocToSamples,
  musiqueToSamples,
  parseCmrcRows,
  parseDuReaderRobust,
  parseHotpotRows,
  parseMmlongDocRows,
  parseMusiqueRows,
  type ZhQaRow,
  zhQaToSamples,
} from "./adapters.ts";
import { DATA_ROOT, SAMPLE_LIMIT, SAMPLE_SEED } from "./download.ts";

const MANIFEST_PATH = "scripts/eval/datasets/benchmark/manifest.json";
const PUBLIC_DATASETS_ROOT = "scripts/eval/datasets/public";
const COST_BUDGET = 12000;
const RECALL_SAMPLE_LIMIT = 100;

export const SUITE_HOTPOT = "public-hotpotqa";
export const SUITE_MUSIQUE = "public-musique";
export const SUITE_MMLONGDOC = "public-mmlongdoc";
export const SUITE_CMRC = "public-cmrc2018";
export const SUITE_DUREADER = "public-dureader-robust";

export interface QuestionExtra {
  readonly id: string;
  readonly version: string;
  readonly bookId: string;
  readonly scope: { readonly kind: "book" };
  readonly kind: "fact" | "multi-hop";
  readonly text: string;
  readonly expects: readonly string[];
  readonly answerType: string;
  readonly answerable: boolean;
  readonly mustCite: boolean;
  readonly goldUnitIds: readonly string[];
  readonly costBudget: number;
  readonly source: string;
  readonly sourceRef: string;
  readonly goldAnswers: readonly string[];
  readonly goldPages?: readonly number[];
}

interface ManifestEntry {
  readonly file: string;
  readonly sha256: string;
  readonly createdAt: string;
  readonly source: string;
  readonly questions: number;
  readonly baselineUsable: boolean;
  readonly license?: string;
}

export interface ManifestFile {
  current?: string;
  versions: Record<string, ManifestEntry | Record<string, unknown>>;
}

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

function readJsonl(path: string): unknown[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown);
}

export function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function sha256Of(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export async function importDir(db: Database, dir: string, key: string): Promise<string> {
  const service = createImportService({ db });
  const { importId } = service.start({ kind: "md", path: resolve(dir) }, key);
  for (;;) {
    const job = service.get(importId);
    if (job === null) {
      throw new Error(`导入任务消失：${key}`);
    }

    if (job.status === "running") {
      await new Promise((done) => {
        setTimeout(done, 20);
      });
      continue;
    }

    if (job.status === "failed" || job.bookId === null) {
      throw new Error(`导入失败 ${key}：${job.error ?? "未知原因"}`);
    }

    return job.bookId;
  }
}

export function writeCorpusDocs(
  dir: string,
  docs: readonly { readonly path: string; readonly text: string }[],
): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const doc of docs) {
    const text = doc.text.trim() === "" ? "(empty)" : doc.text.trim();
    writeFileSync(join(dir, doc.path), `${text}\n`);
  }
}

export function unitsByPathOf(units: readonly UnitRow[]): Map<string, UnitRow[]> {
  const byPath = new Map<string, UnitRow[]>();
  for (const unit of units) {
    const path = unit.sourcePath ?? "";
    const list = byPath.get(path) ?? [];
    list.push(unit);
    byPath.set(path, list);
  }

  return byPath;
}

export async function buildHotpot(db: Database): Promise<QuestionExtra[]> {
  const raw = parseHotpotRows(readJson(join(DATA_ROOT, "hotpotqa", "rows.json")));
  const samples = hotpotToSamples(raw, RECALL_SAMPLE_LIMIT, SAMPLE_SEED);
  if (samples.length === 0) {
    throw new Error("HotpotQA 抽样为空");
  }

  const questions: QuestionExtra[] = [];
  for (const sample of samples) {
    const slug = sample.id.slice("hotpot-".length);
    const corpusDir = join(DATA_ROOT, "hotpotqa", "corpus", slug);
    writeCorpusDocs(corpusDir, sample.context);
    const bookId = await importDir(db, corpusDir, `public-hotpotqa:${slug}`);
    const byPath = unitsByPathOf(queryUnits(db, { bookId }));
    const goldUnitIds = sample.goldPaths.flatMap((path) => {
      const units = byPath.get(path) ?? [];
      return units.slice(0, 1).map((unit) => unit.id);
    });
    if (goldUnitIds.length < 2) {
      throw new Error(`${sample.id} 的 gold 段落没映射到 unit：${sample.goldPaths.join(",")}`);
    }

    questions.push({
      id: sample.id,
      version: SUITE_HOTPOT,
      bookId,
      scope: { kind: "book" },
      kind: sample.kind,
      text: sample.question,
      expects: [sample.answer],
      answerType: "short",
      answerable: true,
      mustCite: true,
      goldUnitIds,
      costBudget: COST_BUDGET,
      source: "hotpotqa",
      sourceRef: sample.sourceRef,
      goldAnswers: [sample.answer],
    });
  }

  return questions;
}

export async function buildMusique(db: Database): Promise<QuestionExtra[]> {
  const raw = parseMusiqueRows(readJsonl(join(DATA_ROOT, "musique", "dev.jsonl")));
  const samples = musiqueToSamples(raw, RECALL_SAMPLE_LIMIT, SAMPLE_SEED);
  if (samples.length === 0) {
    throw new Error("MuSiQue 抽样为空");
  }

  const questions: QuestionExtra[] = [];
  for (const sample of samples) {
    const slug = sample.id.slice("musique-".length);
    const corpusDir = join(DATA_ROOT, "musique", "corpus", slug);
    writeCorpusDocs(corpusDir, sample.context);
    const bookId = await importDir(db, corpusDir, `public-musique:${slug}`);
    const byPath = unitsByPathOf(queryUnits(db, { bookId }));
    const goldUnitIds = sample.goldPaths.flatMap((path) => {
      const units = byPath.get(path) ?? [];
      return units.slice(0, 1).map((unit) => unit.id);
    });
    if (goldUnitIds.length < 2) {
      throw new Error(`${sample.id} 的 gold 段落没映射到 unit：${sample.goldPaths.join(",")}`);
    }

    questions.push({
      id: sample.id,
      version: SUITE_MUSIQUE,
      bookId,
      scope: { kind: "book" },
      kind: sample.kind,
      text: sample.question,
      expects: [sample.answer],
      answerType: "short",
      answerable: true,
      mustCite: true,
      goldUnitIds,
      costBudget: COST_BUDGET,
      source: "musique",
      sourceRef: sample.sourceRef,
      goldAnswers: [sample.answer],
    });
  }

  process.stdout.write(`MuSiQue：${String(questions.length)} 题\n`);
  return questions;
}

export async function buildZhQa(
  db: Database,
  suite: string,
  dataset: "cmrc2018" | "dureader-robust",
  rawDir: string,
  rows: readonly ZhQaRow[],
  source: string,
): Promise<QuestionExtra[]> {
  const samples = zhQaToSamples(rows, SAMPLE_LIMIT, SAMPLE_SEED, dataset);
  if (samples.length === 0) {
    throw new Error(`${suite} 抽样为空`);
  }

  const questions: QuestionExtra[] = [];
  for (const sample of samples) {
    const corpusDir = join(DATA_ROOT, rawDir, "corpus", sample.id);
    writeCorpusDocs(corpusDir, sample.context);
    const bookId = await importDir(db, corpusDir, `${suite}:${sample.id}`);
    const byPath = unitsByPathOf(queryUnits(db, { bookId }));
    const goldUnitIds = sample.goldPaths.flatMap((path) => {
      const units = byPath.get(path) ?? [];
      return units.slice(0, 1).map((unit) => unit.id);
    });
    if (goldUnitIds.length === 0) {
      throw new Error(`${sample.id} 的 gold 句没映射到 unit`);
    }

    questions.push({
      id: sample.id,
      version: suite,
      bookId,
      scope: { kind: "book" },
      kind: sample.kind,
      text: sample.question,
      expects: [sample.answer],
      answerType: "short",
      answerable: true,
      mustCite: true,
      goldUnitIds,
      costBudget: COST_BUDGET,
      source: dataset,
      sourceRef: sample.sourceRef,
      goldAnswers: [sample.answer],
    });
  }

  process.stdout.write(`${suite}：${String(questions.length)} 题（${source}）\n`);
  return questions;
}

export async function pdfPagesAsMarkdown(pdfPath: string, dir: string): Promise<number> {
  const pdf = await readPdf(pdfPath);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  pdf.pages.forEach((lines, index) => {
    const raw = joinLines(lines.map((line) => line.text));
    const text = raw.trim() === "" ? `Page ${String(index + 1)} has no extractable text.` : raw;
    writeFileSync(join(dir, `page-${String(index + 1).padStart(4, "0")}.md`), `${text}\n`);
  });
  return pdf.numPages;
}

export async function buildMmlongDoc(db: Database): Promise<QuestionExtra[]> {
  const dir = join(DATA_ROOT, "mmlongdoc");
  const selection = readJson(join(dir, "selection.json")) as {
    readonly limit: number;
    readonly seed: number;
    readonly allowedDocIds: readonly string[];
  };
  const rows = parseMmlongDocRows(readJson(join(dir, "rows.json")));
  const samples = mmlongDocToSamples(rows, {
    limit: selection.limit,
    seed: selection.seed,
    allowedDocIds: new Set(selection.allowedDocIds),
  });
  const docIds = [...new Set(samples.map((sample) => sample.docId))].sort();
  const bookByDoc = new Map<
    string,
    { bookId: string; pageCount: number; byPath: Map<string, UnitRow[]> }
  >();
  for (const docId of docIds) {
    const pdfPath = join(dir, "documents", docId);
    if (!existsSync(pdfPath)) {
      throw new Error(`缺 PDF：${pdfPath}（先跑 download.ts）`);
    }

    const corpusDir = join(dir, "corpus", docId.replaceAll(/[^a-zA-Z0-9._-]/gu, "_"));
    const pageCount = await pdfPagesAsMarkdown(pdfPath, corpusDir);
    const bookId = await importDir(db, corpusDir, `public-mmlongdoc:${docId}`);
    const byPath = unitsByPathOf(queryUnits(db, { bookId }));
    bookByDoc.set(docId, { bookId, pageCount, byPath });
    process.stdout.write(`  MMLong ${docId}：${String(pageCount)} 页\n`);
  }

  const questions: QuestionExtra[] = [];
  for (const sample of samples) {
    const doc = bookByDoc.get(sample.docId);
    if (doc === undefined) {
      continue;
    }

    if (sample.evidencePages.some((page) => page > doc.pageCount)) {
      process.stderr.write(`跳过 ${sample.id}：证据页超出 PDF 页数\n`);
      continue;
    }

    const goldUnitIds = sample.evidencePages.flatMap((page) => {
      const path = `page-${String(page).padStart(4, "0")}.md`;
      const units = doc.byPath.get(path) ?? [];
      return units.slice(0, 1).map((unit) => unit.id);
    });
    if (goldUnitIds.length !== new Set(sample.evidencePages).size) {
      throw new Error(`${sample.id} 的 gold 页没映射到 unit`);
    }

    questions.push({
      id: sample.id,
      version: SUITE_MMLONGDOC,
      bookId: doc.bookId,
      scope: { kind: "book" },
      kind: sample.kind,
      text: sample.question,
      expects: [sample.answers.join(" ")],
      answerType: sample.answerFormat,
      answerable: true,
      mustCite: true,
      goldUnitIds,
      costBudget: COST_BUDGET,
      source: "mmlongdoc",
      sourceRef: sample.sourceRef,
      goldAnswers: sample.answers,
      goldPages: sample.evidencePages,
    });
  }

  return questions;
}

export function writeSuite(
  manifest: ManifestFile,
  suite: string,
  questions: readonly QuestionExtra[],
  source: string,
  license: string,
): void {
  const file = `${PUBLIC_DATASETS_ROOT}/${suite.replace(/^public-/u, "")}/questions.jsonl`;
  const text = `${questions.map((question) => JSON.stringify(question)).join("\n")}\n`;
  writeText(file, text);
  manifest.versions[suite] = {
    file,
    sha256: sha256Of(text),
    createdAt: new Date().toISOString().slice(0, 10),
    source,
    questions: questions.length,
    baselineUsable: false,
    license,
  };
  process.stdout.write(`${suite}：${String(questions.length)} 题 → ${file}\n`);
}

export async function main(argv: readonly string[]): Promise<number> {
  const onlyIndex = argv.indexOf("--only");
  const only = onlyIndex === -1 ? undefined : argv[onlyIndex + 1];
  const dbPath = viper.getString("db.path", "data/teacher_dev.db");
  const db = openDb(dbPath);
  migrate(db);
  const manifest = readJson(MANIFEST_PATH) as ManifestFile;
  try {
    if (only === undefined || only === SUITE_HOTPOT) {
      writeSuite(
        manifest,
        SUITE_HOTPOT,
        await buildHotpot(db),
        `HotpotQA distractor validation (HF hotpotqa/hotpot_qa) 前 200 行过滤后抽 ${String(RECALL_SAMPLE_LIMIT)} 题`,
        "CC BY-SA 4.0",
      );
    }

    if (only === undefined || only === SUITE_MUSIQUE) {
      writeSuite(
        manifest,
        SUITE_MUSIQUE,
        await buildMusique(db),
        `MuSiQue answerable dev (HF dgslibisey/MuSiQue) 抽 ${String(RECALL_SAMPLE_LIMIT)} 题`,
        "CC BY 4.0",
      );
    }

    if (only === undefined || only === SUITE_CMRC) {
      writeSuite(
        manifest,
        SUITE_CMRC,
        await buildZhQa(
          db,
          SUITE_CMRC,
          "cmrc2018",
          "cmrc2018",
          parseCmrcRows(readJson(join(DATA_ROOT, "cmrc2018", "rows.json"))),
          `CMRC2018 validation 前 100 行抽 ${String(SAMPLE_LIMIT)} 题（中文，Wikipedia 段落）`,
        ),
        `CMRC2018 (HF hfl/cmrc2018) 抽 ${String(SAMPLE_LIMIT)} 题`,
        "CC BY-SA 4.0",
      );
    }

    if (only === undefined || only === SUITE_DUREADER) {
      writeSuite(
        manifest,
        SUITE_DUREADER,
        await buildZhQa(
          db,
          SUITE_DUREADER,
          "dureader-robust",
          "dureader",
          parseDuReaderRobust(readJson(join(DATA_ROOT, "dureader", "dev.json"))),
          `DuReader_robust dev.json 抽 ${String(SAMPLE_LIMIT)} 题（中文）`,
        ),
        `DuReader_robust (PaddlePaddle/dureader_robust) dev 抽 ${String(SAMPLE_LIMIT)} 题`,
        "Apache-2.0",
      );
    }

    if (only === undefined || only === SUITE_MMLONGDOC) {
      writeSuite(
        manifest,
        SUITE_MMLONGDOC,
        await buildMmlongDoc(db),
        `MMLongBench-Doc (HF yubo2333/MMLongBench-Doc) 抽 ${String(SAMPLE_LIMIT)} 题（PDF ≤ 12 MB）`,
        "CC BY-NC 4.0（仅研究/非商业）",
      );
    }
  } finally {
    db.close();
  }

  writeText(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`DB：${dbPath}\n`);
  return 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
