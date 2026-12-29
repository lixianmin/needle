#!/usr/bin/env bun
/**
 * 公开评测集下载：把原始数据落到 `data/public-datasets/`（已被 .gitignore 忽略）。
 *
 * - HotpotQA：HF datasets-server 前 200 行（distractor / validation），只用于抽样 20 题；
 * - MultiHop-RAG：整份题集与 corpus（~12 MB）；
 * - MMLongBench-Doc：整份题集元数据 + 抽样用到的 PDF（只下 <= 12 MB 的文档）。
 *
 * 许可与字段说明见 docs/benchmark-public-datasets.md；本脚本只落本地，不把原文入库。
 */
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { mmlongDocToSamples, parseEvidencePages, parseMmlongDocRows } from "./adapters.ts";

export const DATA_ROOT = "data/public-datasets";
const HOTPOT_ROWS_URL =
  "https://datasets-server.huggingface.co/rows?dataset=hotpotqa%2Fhotpot_qa&config=distractor&split=validation";
const MULTIHOPRAG_BASE = "https://huggingface.co/datasets/yixuantt/MultiHopRAG/resolve/main";
const MMLONGDOC_API = "https://huggingface.co/api/datasets/yubo2333/MMLongBench-Doc";
const MMLONGDOC_RESOLVE = "https://huggingface.co/datasets/yubo2333/MMLongBench-Doc/resolve/main";
const MMLONGDOC_ROWS_URL =
  "https://datasets-server.huggingface.co/rows?dataset=yubo2333%2FMMLongBench-Doc&config=default&split=train";
const CMRC_ROWS_URL =
  "https://datasets-server.huggingface.co/rows?dataset=hfl%2Fcmrc2018&config=default&split=validation";
const DUREADER_TARBALL_URL = "https://bj.bcebos.com/paddlenlp/datasets/dureader_robust-data.tar.gz";
const MUSIQUE_DEV_URL =
  "https://huggingface.co/datasets/dgslibisey/MuSiQue/resolve/main/musique_ans_v1.0_dev.jsonl";

export const HOTPOT_PAGES = 2;
export const HOTPOT_PAGE_SIZE = 100;
/** 试点抽样：默认 seed 1、每集 20 题（落在 20–40 题/集区间；预算与耗时控制）。 */
export const SAMPLE_LIMIT = 20;
export const SAMPLE_SEED = 1;
/** MMLongBench PDF 单文件上限（12 MB）：避免为 20 题拉几百 MB 超大文档。 */
export const MMLONGDOC_MAX_PDF_BYTES = 12 * 1024 * 1024;

interface Args {
  readonly limit: number;
  readonly seed: number;
  readonly skipHotpot: boolean;
  readonly skipMultiHop: boolean;
  readonly skipMmlong: boolean;
  readonly skipCmrc: boolean;
  readonly skipDureader: boolean;
  readonly skipMusique: boolean;
}

export function parseArgs(argv: readonly string[]): Args {
  const flagValue = (name: string): string | undefined => {
    const index = argv.indexOf(name);
    if (index === -1) {
      return undefined;
    }

    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${name} 缺值`);
    }

    return value;
  };

  const numberFlag = (name: string, fallback: number, min: number): number => {
    const raw = flagValue(name);
    if (raw === undefined) {
      return fallback;
    }

    const value = Number(raw);
    if (!Number.isInteger(value) || value < min) {
      throw new Error(`${name} 要是 >=${String(min)} 的整数`);
    }

    return value;
  };

  return {
    limit: numberFlag("--limit", SAMPLE_LIMIT, 1),
    seed: numberFlag("--seed", SAMPLE_SEED, 0),
    skipHotpot: argv.includes("--skip-hotpot"),
    skipMultiHop: argv.includes("--skip-multihop"),
    skipMmlong: argv.includes("--skip-mmlong"),
    skipCmrc: argv.includes("--skip-cmrc"),
    skipDureader: argv.includes("--skip-dureader"),
    skipMusique: argv.includes("--skip-musique"),
  };
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`下载失败 ${url}：HTTP ${String(response.status)}`);
  }

  return await response.json();
}

export function rowsOf(payload: unknown): unknown[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }

  const record = payload as Record<string, unknown>;
  return Array.isArray(record["rows"]) ? record["rows"] : [];
}

export function totalRowsOf(payload: unknown): number {
  if (typeof payload !== "object" || payload === null) {
    return 0;
  }

  const value = (payload as Record<string, unknown>)["num_rows_total"];
  return typeof value === "number" ? value : 0;
}

export async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`下载失败 ${url}：HTTP ${String(response.status)}`);
  }

  return new Uint8Array(await response.arrayBuffer());
}

export async function downloadHotpot(): Promise<void> {
  const rows: unknown[] = [];
  for (let page = 0; page < HOTPOT_PAGES; page += 1) {
    const offset = page * HOTPOT_PAGE_SIZE;
    const payload = await fetchJson(
      `${HOTPOT_ROWS_URL}&offset=${String(offset)}&length=${String(HOTPOT_PAGE_SIZE)}`,
    );
    rows.push(...rowsOf(payload));
  }

  const dir = join(DATA_ROOT, "hotpotqa");
  writeJson(join(dir, "rows.json"), { rows });
  writeJson(join(dir, "meta.json"), {
    source: HOTPOT_ROWS_URL,
    downloadedAt: new Date().toISOString(),
    pages: HOTPOT_PAGES,
    pageSize: HOTPOT_PAGE_SIZE,
    rows: rows.length,
    license: "CC BY-SA 4.0",
  });
  process.stdout.write(`HotpotQA：${String(rows.length)} 行 → ${dir}/rows.json\n`);
}

export async function downloadMultiHopRag(): Promise<void> {
  const queries = await fetchJson(`${MULTIHOPRAG_BASE}/MultiHopRAG.json`);
  const corpus = await fetchJson(`${MULTIHOPRAG_BASE}/corpus.json`);
  const dir = join(DATA_ROOT, "multihoprag");
  writeJson(join(dir, "queries.json"), queries);
  writeJson(join(dir, "corpus.json"), corpus);
  writeJson(join(dir, "meta.json"), {
    source: `${MULTIHOPRAG_BASE}/MultiHopRAG.json`,
    corpusSource: `${MULTIHOPRAG_BASE}/corpus.json`,
    downloadedAt: new Date().toISOString(),
    license: "ODC-BY 1.0",
  });
  const queryCount = Array.isArray(queries) ? queries.length : 0;
  const corpusCount = Array.isArray(corpus) ? corpus.length : 0;
  process.stdout.write(
    `MultiHop-RAG：${String(queryCount)} 题 / ${String(corpusCount)} 篇 → ${dir}\n`,
  );
}

export async function downloadMmlongDoc(args: Args): Promise<void> {
  const dir = join(DATA_ROOT, "mmlongdoc");
  const first = await fetchJson(`${MMLONGDOC_ROWS_URL}&offset=0&length=100`);
  const total = totalRowsOf(first);
  const rows: unknown[] = [];
  const firstRows = rowsOf(first);
  rows.push(...firstRows);
  for (let offset = firstRows.length; offset < total; offset += 100) {
    const payload = await fetchJson(`${MMLONGDOC_ROWS_URL}&offset=${String(offset)}&length=100`);
    rows.push(...rowsOf(payload));
  }

  writeJson(join(dir, "rows.json"), { rows });

  const tree = await fetchJson(`${MMLONGDOC_API}/tree/main/documents`);
  const sizes = new Map<string, number>();
  if (Array.isArray(tree)) {
    for (const item of tree) {
      if (
        typeof item === "object" &&
        item !== null &&
        typeof item["path"] === "string" &&
        typeof item["size"] === "number" &&
        item["path"].startsWith("documents/")
      ) {
        sizes.set(item["path"].slice("documents/".length), item["size"]);
      }
    }
  }

  const allowedDocIds = new Set(
    [...sizes.entries()]
      .filter(([, size]) => size <= MMLONGDOC_MAX_PDF_BYTES)
      .map(([name]) => name),
  );
  const parsed = parseMmlongDocRows({ rows });
  const samples = mmlongDocToSamples(parsed, {
    limit: args.limit,
    seed: args.seed,
    allowedDocIds,
  });
  const docIds = [...new Set(samples.map((sample) => sample.docId))].sort();
  for (const docId of docIds) {
    const target = join(dir, "documents", docId);
    mkdirSync(join(target, ".."), { recursive: true });
    const bytes = await fetchBytes(`${MMLONGDOC_RESOLVE}/documents/${encodeURIComponent(docId)}`);
    writeFileSync(target, bytes);
    process.stdout.write(`  PDF ${docId}（${(bytes.length / 1024 / 1024).toFixed(1)} MB）\n`);
  }

  writeJson(join(dir, "selection.json"), {
    limit: args.limit,
    seed: args.seed,
    allowedDocIds: [...allowedDocIds].sort(),
    sampleIds: samples.map((sample) => sample.id),
    docIds,
    evidencePagesSample: samples.map((sample) => ({
      id: sample.id,
      docId: sample.docId,
      pages: sample.evidencePages,
      sources: sample.evidenceSources,
    })),
  });
  writeJson(join(dir, "meta.json"), {
    source: MMLONGDOC_API,
    rowsSource: MMLONGDOC_ROWS_URL,
    documentsSource: `${MMLONGDOC_RESOLVE}/documents/<doc_id>`,
    downloadedAt: new Date().toISOString(),
    rows: rows.length,
    sampledQuestions: samples.length,
    docCount: docIds.length,
    maxPdfBytes: MMLONGDOC_MAX_PDF_BYTES,
    license: "CC BY-NC 4.0（仅研究/非商业；原文与标注不入库）",
  });
  process.stdout.write(
    `MMLongBench-Doc：${String(rows.length)} 行，抽 ${String(samples.length)} 题 / ${String(docIds.length)} 个 PDF → ${dir}\n`,
  );
}

export async function downloadCmrc(): Promise<void> {
  const payload = await fetchJson(`${CMRC_ROWS_URL}&offset=0&length=100`);
  const rows = rowsOf(payload);
  const dir = join(DATA_ROOT, "cmrc2018");
  writeJson(join(dir, "rows.json"), { rows });
  writeJson(join(dir, "meta.json"), {
    source: CMRC_ROWS_URL,
    downloadedAt: new Date().toISOString(),
    rows: rows.length,
    license: "CC BY-SA 4.0",
  });
  process.stdout.write(`CMRC2018：${String(rows.length)} 行 → ${dir}/rows.json\n`);
}

export async function downloadDureader(): Promise<void> {
  const dir = join(DATA_ROOT, "dureader");
  mkdirSync(dir, { recursive: true });
  const target = join(dir, "dev.json");
  if (!existsSync(target)) {
    const tarPath = join(dir, "dureader_robust-data.tar.gz");
    const bytes = await fetchBytes(DUREADER_TARBALL_URL);
    writeFileSync(tarPath, bytes);
    const extracted = Bun.spawnSync(["tar", "-xzf", tarPath, "-C", dir], { stderr: "pipe" });
    if (extracted.exitCode !== 0) {
      throw new Error(`解压 DuReader_robust 失败：${extracted.stderr.toString()}`);
    }

    const devPath = join(dir, "dureader_robust-data", "dev.json");
    if (!existsSync(devPath)) {
      throw new Error(`DuReader_robust 压缩包里没有 dev.json：${devPath}`);
    }

    renameSync(devPath, target);
    rmSync(join(dir, "dureader_robust-data"), { recursive: true, force: true });
    rmSync(tarPath, { force: true });
  }

  writeJson(join(dir, "meta.json"), {
    source: DUREADER_TARBALL_URL,
    downloadedAt: new Date().toISOString(),
    split: "dev.json",
    license: "Apache-2.0",
  });
  process.stdout.write(`DuReader_robust：${target}\n`);
}

export async function downloadMusique(): Promise<void> {
  const dir = join(DATA_ROOT, "musique");
  mkdirSync(dir, { recursive: true });
  const bytes = await fetchBytes(MUSIQUE_DEV_URL);
  writeFileSync(join(dir, "dev.jsonl"), bytes);
  writeJson(join(dir, "meta.json"), {
    source: MUSIQUE_DEV_URL,
    downloadedAt: new Date().toISOString(),
    split: "ans_v1.0_dev.jsonl",
    bytes: bytes.length,
    license: "CC BY 4.0",
  });
  process.stdout.write(
    `MuSiQue：${(bytes.length / 1024 / 1024).toFixed(1)} MB → ${dir}/dev.jsonl\n`,
  );
}

export async function main(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv);
  if (!args.skipHotpot) {
    await downloadHotpot();
  }

  if (!args.skipMultiHop) {
    await downloadMultiHopRag();
  }

  if (!args.skipMmlong) {
    await downloadMmlongDoc(args);
  }

  if (!args.skipCmrc) {
    await downloadCmrc();
  }

  if (!args.skipDureader) {
    await downloadDureader();
  }

  if (!args.skipMusique) {
    await downloadMusique();
  }

  return 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}

export type { Args as DownloadArgs };
export { parseEvidencePages };
