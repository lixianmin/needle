/**
 * benchmark 题集（v1）校验：读 JSONL 与 manifest，核对字段、分层、sha256；
 * dev 库里确实有 v1 大书 unit 时再核对 goldUnitIds 存在、归属同一本书、expects 命中 gold 单元文本。
 *
 * 离线测试不依赖 data/teacher_dev.db：无库或空库（别的测试在 data/ 下建的空库）都只判 JSONL / manifest。
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Database } from "bun:sqlite";

import { normalize } from "../rubric.ts";

export const MANIFEST_PATH = "scripts/eval/datasets/benchmark/manifest.json";
export const DEV_DB_PATH = "data/teacher_dev.db";
export const SUITE = "v1";

const KINDS = ["fact", "multi-hop", "concept", "negative"] as const;
const MIN_QUESTIONS = 36;
const MAX_QUESTIONS = 44;
const MIN_NEGATIVES = 2;

/** 分层比例区间：事实 40–50%，多跳 ≈30%，概念 ≈15%，负例 5–10%。 */
const STRATA: readonly {
  readonly kind: QuestionKind;
  readonly min: number;
  readonly max: number;
}[] = [
  { kind: "fact", min: 0.4, max: 0.5 },
  { kind: "multi-hop", min: 0.25, max: 0.35 },
  { kind: "concept", min: 0.1, max: 0.2 },
  { kind: "negative", min: 0.05, max: 0.1 },
];

export type QuestionKind = (typeof KINDS)[number];

export interface BenchmarkQuestionRecord {
  readonly id: string;
  readonly version: string;
  readonly bookId: string;
  readonly scope: { readonly kind: "book" };
  readonly kind: QuestionKind;
  readonly text: string;
  readonly expects: readonly string[];
  readonly answerType: string;
  readonly answerable: boolean;
  readonly mustCite: boolean;
  readonly goldUnitIds: readonly string[];
  readonly costBudget: number;
  readonly source: string;
  readonly sourceRef: string;
}

export interface DatasetManifestEntry {
  readonly file: string;
  readonly sha256: string;
  readonly questions: number;
  readonly createdAt?: string;
  readonly source?: string;
  readonly baselineUsable?: boolean;
  readonly deprecated?: boolean;
  readonly deprecatedAt?: string;
  readonly deprecatedReason?: string;
  readonly corpus?: unknown;
}

export interface DatasetManifest {
  readonly current?: string;
  readonly versions: Readonly<Record<string, DatasetManifestEntry>>;
}

export interface GoldUnitRecord {
  readonly id: string;
  readonly bookId: string;
  readonly sourcePath: string;
  readonly text: string;
}

export interface ValidationResult {
  readonly questions: readonly BenchmarkQuestionRecord[];
  readonly issues: readonly string[];
  readonly dbChecked: boolean;
  readonly deprecatedNotice: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sha256Of(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function isKind(value: unknown): value is QuestionKind {
  return (KINDS as readonly string[]).includes(value as string);
}

function parseQuestion(raw: unknown, lineNumber: number): BenchmarkQuestionRecord {
  const label = `第 ${String(lineNumber)} 行`;
  if (!isRecord(raw)) {
    throw new Error(`${label}不是对象`);
  }

  const {
    id,
    version,
    bookId,
    scope,
    kind,
    text,
    expects,
    answerType,
    answerable,
    mustCite,
    goldUnitIds,
    costBudget,
    source,
    sourceRef,
  } = raw;
  if (
    typeof id !== "string" ||
    id === "" ||
    typeof version !== "string" ||
    typeof bookId !== "string" ||
    !isRecord(scope) ||
    scope["kind"] !== "book" ||
    !isKind(kind) ||
    typeof text !== "string" ||
    text.trim() === "" ||
    !Array.isArray(expects) ||
    expects.length === 0 ||
    expects.some((item) => typeof item !== "string" || item.trim() === "") ||
    typeof answerType !== "string" ||
    typeof answerable !== "boolean" ||
    typeof mustCite !== "boolean" ||
    !Array.isArray(goldUnitIds) ||
    goldUnitIds.some((item) => typeof item !== "string" || item.trim() === "") ||
    !Number.isFinite(costBudget as number) ||
    (costBudget as number) <= 0 ||
    typeof source !== "string" ||
    typeof sourceRef !== "string" ||
    sourceRef === ""
  ) {
    throw new Error(`${label}字段缺失或类型不对`);
  }

  return {
    id,
    version,
    bookId,
    scope: { kind: "book" },
    kind,
    text,
    expects: expects as string[],
    answerType,
    answerable,
    mustCite,
    goldUnitIds: goldUnitIds as string[],
    costBudget: costBudget as number,
    source,
    sourceRef,
  };
}

export function parseQuestionsJsonl(text: string): BenchmarkQuestionRecord[] {
  const questions: BenchmarkQuestionRecord[] = [];
  const ids = new Set<string>();
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== "");
  for (const [index, line] of lines.entries()) {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (cause) {
      throw new Error(`第 ${String(index + 1)} 行不是合法 JSON（${String(cause)}）`, { cause });
    }

    const question = parseQuestion(raw, index + 1);
    if (ids.has(question.id)) {
      throw new Error(`题集 id 重复：${question.id}`);
    }

    ids.add(question.id);
    questions.push(question);
  }

  return questions;
}

export function parseManifest(text: string): DatasetManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    throw new Error(`manifest 不是合法 JSON（${String(cause)}）`, { cause });
  }

  if (!isRecord(raw) || !isRecord(raw["versions"])) {
    throw new Error("manifest 缺 versions");
  }

  const versions: Record<string, DatasetManifestEntry> = {};
  for (const [key, value] of Object.entries(raw["versions"])) {
    versions[key] = parseManifestEntry(value, key);
  }

  return {
    ...(typeof raw["current"] === "string" ? { current: raw["current"] } : {}),
    versions,
  };
}

function parseManifestEntry(value: unknown, key: string): DatasetManifestEntry {
  if (!isRecord(value)) {
    throw new Error(`manifest 版本 ${key} 不是对象`);
  }

  const { file, sha256, questions } = value;
  if (typeof file !== "string" || typeof sha256 !== "string" || typeof questions !== "number") {
    throw new Error(`manifest 版本 ${key} 字段缺失或类型不对`);
  }

  return {
    file,
    sha256,
    questions,
    ...(typeof value["createdAt"] === "string" ? { createdAt: value["createdAt"] } : {}),
    ...(typeof value["source"] === "string" ? { source: value["source"] } : {}),
    ...(typeof value["baselineUsable"] === "boolean"
      ? { baselineUsable: value["baselineUsable"] }
      : {}),
    ...(typeof value["deprecated"] === "boolean" ? { deprecated: value["deprecated"] } : {}),
    ...(typeof value["deprecatedAt"] === "string" ? { deprecatedAt: value["deprecatedAt"] } : {}),
    ...(typeof value["deprecatedReason"] === "string"
      ? { deprecatedReason: value["deprecatedReason"] }
      : {}),
    ...(value["corpus"] === undefined ? {} : { corpus: value["corpus"] }),
  };
}

/** deprecated 题集仍可校验，但输出显式提示。 */
export function deprecatedNoticeOf(entry: DatasetManifestEntry, suite = SUITE): string | null {
  if (entry.deprecated !== true) {
    return null;
  }

  const when = entry.deprecatedAt === undefined ? "" : `（${entry.deprecatedAt}）`;
  const reason = entry.deprecatedReason === undefined ? "" : `：${entry.deprecatedReason}`;
  return `警告：题集 ${suite} 已弃用${when}${reason}；仍可校验供历史参考，评测请改用公开集。\n`;
}

/** 只读 JSONL / manifest 就能判的检查：字段、分层、负例、题数。 */
export function offlineIssues(
  questions: readonly BenchmarkQuestionRecord[],
  entry: DatasetManifestEntry,
  suite = SUITE,
): string[] {
  const issues: string[] = [];
  const total = questions.length;
  if (total < MIN_QUESTIONS || total > MAX_QUESTIONS) {
    issues.push(
      `题数 ${String(total)} 不在 ${String(MIN_QUESTIONS)}–${String(MAX_QUESTIONS)} 之间`,
    );
  }

  if (questions.length !== entry.questions) {
    issues.push(`manifest 题数 ${String(entry.questions)} 与题集 ${String(total)} 不一致`);
  }

  const bookIds = new Set(questions.map((question) => question.bookId));
  if (bookIds.size !== 1 || bookIds.has("")) {
    issues.push(`题集 bookId 应唯一且非空，收到 ${[...bookIds].join(",")}`);
  }

  for (const stratum of STRATA) {
    const count = questions.filter((question) => question.kind === stratum.kind).length;
    const ratio = count / total;
    if (ratio < stratum.min || ratio > stratum.max) {
      issues.push(
        `分层 ${stratum.kind} 占 ${ratio.toFixed(3)}（${String(count)}/${String(total)}）不在 [${String(stratum.min)}, ${String(stratum.max)}]`,
      );
    }
  }

  for (const question of questions) {
    if (question.version !== suite) {
      issues.push(`${question.id} version=${question.version}，应为 ${suite}`);
    }

    if (question.kind === "negative") {
      if (question.answerable || question.mustCite || question.goldUnitIds.length > 0) {
        issues.push(`${question.id} 负例必须是 answerable=false、mustCite=false、gold 为空`);
      }

      continue;
    }

    if (!question.answerable || !question.mustCite) {
      issues.push(`${question.id} 正例必须 answerable=true、mustCite=true`);
    }

    if (question.goldUnitIds.length === 0) {
      issues.push(`${question.id} 正例缺 goldUnitIds`);
    }

    if (question.kind === "multi-hop" && question.goldUnitIds.length < 2) {
      issues.push(`${question.id} 多跳题 goldUnitIds 少于 2 个`);
    }
  }

  const negatives = questions.filter((question) => question.kind === "negative").length;
  if (negatives < MIN_NEGATIVES) {
    issues.push(`负例只有 ${String(negatives)} 道，至少需要 ${String(MIN_NEGATIVES)} 道`);
  }

  return issues;
}

/** 有 unit 表时判：gold id 存在、属于同一本书、expects 命中 gold 文本、多跳跨节。 */
export function goldIssues(
  questions: readonly BenchmarkQuestionRecord[],
  units: ReadonlyMap<string, GoldUnitRecord>,
): string[] {
  const issues: string[] = [];
  for (const question of questions) {
    if (question.kind === "negative") {
      continue;
    }

    const goldUnits: GoldUnitRecord[] = [];
    for (const unitId of question.goldUnitIds) {
      const unit = units.get(unitId);
      if (unit === undefined) {
        issues.push(`${question.id} gold 单元不存在：${unitId}`);
        continue;
      }

      if (unit.bookId !== question.bookId) {
        issues.push(`${question.id} gold 单元 ${unitId} 不属于书 ${question.bookId}`);
        continue;
      }

      goldUnits.push(unit);
    }

    if (goldUnits.length > 0) {
      for (const group of question.expects) {
        if (!expectGroupHit(group, goldUnits)) {
          issues.push(`${question.id} expects 项未命中任何 gold 单元文本：${group}`);
        }
      }

      if (question.kind === "multi-hop") {
        const paths = new Set(goldUnits.map((unit) => unit.sourcePath));
        if (paths.size < 2) {
          issues.push(`${question.id} 多跳题的 gold 单元来自同一节`);
        }
      }
    }
  }

  return issues;
}

function expectGroupHit(group: string, goldUnits: readonly GoldUnitRecord[]): boolean {
  const aliases = group
    .split("|")
    .map((part) => normalize(part))
    .filter((part) => part !== "");
  return goldUnits.some((unit) => {
    const haystack = normalize(unit.text);
    return aliases.some((alias) => haystack.includes(alias));
  });
}

export type GoldLoadStatus = "skip" | "checked" | "missing" | "error";

export interface GoldUnitsLoad {
  readonly units: Map<string, GoldUnitRecord>;
  readonly status: GoldLoadStatus;
  readonly error?: string;
}

function tableExistsOf(db: Database, name: string): boolean {
  const row = db
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { name: string } | null;
  return row !== null;
}

/**
 * 读目标书的 gold unit：区分「无库 / 空库 / 无 unit 表（skip）」「有数据但没有目标书（missing）」
 * 与「打开 / 查询失败（error）」；后两种由 validateDataset 记 issue、退出非 0，不静默跳过。
 */
export function loadGoldUnitsWithStatus(dbPath: string, bookIds: readonly string[]): GoldUnitsLoad {
  const empty = new Map<string, GoldUnitRecord>();
  if (bookIds.length === 0) {
    return { units: empty, status: "skip" };
  }

  if (!existsSync(dbPath)) {
    return { units: empty, status: "skip" };
  }

  let db: Database | null = null;
  try {
    // 空 WAL 库 readonly 打不开（还会把空库误判成错误）；这里 create:false + query_only 只读打开。
    // Stryker disable next-line ObjectLiteral, BooleanLiteral: 前置 existsSync 已保证文件存在，create 缺省 true 与 false 都打开同一文件（空文件在下方无 unit 表时回 skip）
    db = new Database(dbPath, { create: false });
    db.run("PRAGMA query_only = ON");
    if (!tableExistsOf(db, "unit")) {
      return { units: empty, status: "skip" };
    }

    const placeholders = bookIds.map(() => "?").join(",");
    const rows = db
      .query(`SELECT id, book_id, source_path, text FROM unit WHERE book_id IN (${placeholders})`)
      .all(...bookIds) as { id: string; book_id: string; source_path: string; text: string }[];
    const units = new Map<string, GoldUnitRecord>();
    for (const row of rows) {
      units.set(row.id, {
        id: row.id,
        bookId: row.book_id,
        sourcePath: row.source_path,
        text: row.text,
      });
    }

    if (units.size > 0) {
      return { units, status: "checked" };
    }

    const unitCount = (
      db.query("SELECT COUNT(*) AS count FROM unit").get() as { readonly count: number }
    ).count;
    const bookCount = tableExistsOf(db, "book")
      ? (db.query("SELECT COUNT(*) AS count FROM book").get() as { readonly count: number }).count
      : 0;
    if (unitCount > 0 || bookCount > 0) {
      return { units, status: "missing" };
    }

    return { units, status: "skip" };
  } catch (cause) {
    return {
      units: empty,
      status: "error",
      error: cause instanceof Error ? cause.message : String(cause),
    };
  } finally {
    db?.close();
  }
}

export function loadGoldUnits(
  dbPath: string,
  bookIds: readonly string[],
): Map<string, GoldUnitRecord> {
  return loadGoldUnitsWithStatus(dbPath, bookIds).units;
}

/** CLI 入口：离线检查必跑；dev 库里确实有 v1 大书 unit 时才做 gold 检查。 */
export function validateDataset(root = "."): ValidationResult {
  // Stryker disable next-line StringLiteral: Bun 的 readFileSync 空编码回退 Buffer，JSON.parse 的 ToString 与 utf8 解码结果一致
  const manifestText = readFileSync(join(root, MANIFEST_PATH), "utf8");
  const manifest = parseManifest(manifestText);
  const entry = manifest.versions[SUITE];
  if (entry === undefined) {
    throw new Error(`manifest 里没有题集版本 ${SUITE}`);
  }

  const deprecatedNotice = deprecatedNoticeOf(entry);
  const filePath = join(root, entry.file);
  const text = readFileSync(filePath, "utf8");
  const actualSha = sha256Of(text);
  const questions = parseQuestionsJsonl(text);
  const issues = offlineIssues(questions, entry);
  if (actualSha !== entry.sha256) {
    issues.push(`sha256 不一致：manifest=${entry.sha256} 实际=${actualSha}`);
  }

  const dbPath = join(root, DEV_DB_PATH);
  const bookIds = [...new Set(questions.map((question) => question.bookId))];
  const loaded = loadGoldUnitsWithStatus(dbPath, bookIds);
  if (loaded.status === "checked") {
    issues.push(...goldIssues(questions, loaded.units));
    return { questions, issues, dbChecked: true, deprecatedNotice };
  }

  if (loaded.status === "missing") {
    issues.push(
      `dev 库里没有题集目标书的 unit（bookId=${bookIds.join(",")}）：库里有书或 unit，但没有任何目标书的 unit`,
    );
  }

  if (loaded.status === "error") {
    issues.push(`读取 dev 库失败：${loaded.error ?? "未知错误"}`);
  }

  return { questions, issues, dbChecked: false, deprecatedNotice };
}

export function main(root = "."): number {
  const result = validateDataset(root);
  if (result.issues.length > 0) {
    for (const issue of result.issues) {
      process.stderr.write(`${issue}\n`);
    }

    return 1;
  }

  if (result.deprecatedNotice !== null) {
    process.stdout.write(result.deprecatedNotice);
  }

  const scope = result.dbChecked ? "JSONL + dev 库" : "仅 JSONL";
  process.stdout.write(
    `benchmark v1 校验通过：${String(result.questions.length)} 题（${scope}）\n`,
  );
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
