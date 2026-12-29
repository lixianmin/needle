/**
 * SAG2 全语料复现的数据集与指标口径（照 `Zleap-AI/SAG-Benchmark` 的
 * `dataset/README.md`、`scripts/benchmark_data.py` 与 `scripts/run_sag2_benchmark.py`）。
 *
 * 三个数据集来自 HippoRAG 2 的固定修订，原始文件落 `data/sag2-datasets/`（已被
 * `.gitignore` 忽略，不入库）。每集 1,000 题，语料是全量候选池（不是一题一本）。
 */
export const SAG2_DATASETS = ["hotpotqa", "2wikimultihopqa", "musique"] as const;
export type Sag2DatasetName = (typeof SAG2_DATASETS)[number];

export const SAG2_DATA_ROOT = "data/sag2-datasets";
export const SAG2_DATA_RELEASE = "5ec05b38deecc3318bb432c69865959c56058990";
export const SAG2_HIPPORAG_BASE = `https://huggingface.co/datasets/osunlp/HippoRAG_2/resolve/${SAG2_DATA_RELEASE}`;

/** 评测主口径的 k 值：论文报 1/2/5/10，spec 另要 8/10（shallow-2 对照）。 */
export const SAG2_K_VALUES = [1, 2, 5, 8, 10] as const;

export interface CorpusDoc {
  readonly docKey: string;
  readonly title: string;
  readonly text: string;
  /** 评测单位：上游 `DatasetLoader.get_docs()` 的 `${title}\n${text}`。 */
  readonly fullDoc: string;
}

export interface Sag2Question {
  readonly id: string;
  readonly question: string;
  readonly goldDocs: readonly string[];
}

export interface Sag2Dataset {
  readonly name: Sag2DatasetName;
  readonly docs: readonly CorpusDoc[];
  readonly questions: readonly Sag2Question[];
}

export interface MetricRow {
  readonly [key: string]: number;
}

export function rawPathOf(name: Sag2DatasetName, root: string = SAG2_DATA_ROOT): string {
  return `${root}/${name}.json`;
}

export function corpusPathOf(name: Sag2DatasetName, root: string = SAG2_DATA_ROOT): string {
  return `${root}/${name}_corpus.json`;
}

export function datasetUrlOf(name: Sag2DatasetName, kind: "questions" | "corpus"): string {
  const suffix = kind === "questions" ? "" : "_corpus";
  return `${SAG2_HIPPORAG_BASE}/${name}${suffix}.json`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function fullDocOf(title: string, text: string): string {
  return `${title}\n${text}`;
}

/** 语料行（`{title,text}` 或带 `idx`）→ 文档；重复全文按上游规则只留第一条。 */
export function parseCorpus(raw: unknown, name: Sag2DatasetName): CorpusDoc[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${name} corpus 不是数组`);
  }

  const docs: CorpusDoc[] = [];
  const seen = new Set<string>();
  for (const [position, item] of raw.entries()) {
    if (!isRecord(item)) {
      continue;
    }

    const title = stringOf(item["title"]).trim();
    const text = stringOf(item["text"]);
    if (title === "" || text.trim() === "") {
      throw new Error(`${name} corpus 第 ${String(position)} 行缺 title 或 text`);
    }

    const fullDoc = fullDocOf(title, text);
    if (seen.has(fullDoc)) {
      continue;
    }

    seen.add(fullDoc);
    docs.push({ docKey: `${name}-${String(position)}`, title, text, fullDoc });
  }

  return docs;
}

function goldDocsOfHotpot(sample: Record<string, unknown>): string[] {
  // Stryker disable next-line ArrayDeclaration: 非数组时兜底数组里的字符串项必被跳过，两侧同为空 titles
  const facts = Array.isArray(sample["supporting_facts"]) ? sample["supporting_facts"] : [];
  const titles = new Set<string>();
  for (const fact of facts) {
    if (Array.isArray(fact) && typeof fact[0] === "string") {
      titles.add(fact[0].trim());
    }
  }

  // Stryker disable next-line ArrayDeclaration: 非数组时兜底数组里的字符串项必被跳过，两侧同为空 gold
  const context = Array.isArray(sample["context"]) ? sample["context"] : [];
  const gold: string[] = [];
  for (const entry of context) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string") {
      continue;
    }

    // 上游 `benchmark_data.py` 用 `title.strip() + "\\n" + text` 拼 gold 全文；语料侧标题已 trim，
    // 这侧不同步 trim 会对不上。
    const title = entry[0].trim();
    if (!titles.has(title)) {
      continue;
    }

    const sentences = Array.isArray(entry[1])
      ? entry[1].filter((item): item is string => typeof item === "string")
      : [];
    // 上游 HotpotQA 的句子已经自带前导空格，按空串连接；2Wiki 用空格连接。
    gold.push(fullDocOf(title, sentences.join("")));
  }

  return gold;
}

function goldDocsOf2Wiki(sample: Record<string, unknown>): string[] {
  // Stryker disable next-line ArrayDeclaration: 非数组时兜底数组里的字符串项必被跳过，两侧同为空 titles
  const facts = Array.isArray(sample["supporting_facts"]) ? sample["supporting_facts"] : [];
  const titles = new Set<string>();
  for (const fact of facts) {
    if (Array.isArray(fact) && typeof fact[0] === "string") {
      titles.add(fact[0].trim());
    }
  }

  // Stryker disable next-line ArrayDeclaration: 非数组时兜底数组里的字符串项必被跳过，两侧同为空 gold
  const context = Array.isArray(sample["context"]) ? sample["context"] : [];
  const gold: string[] = [];
  for (const entry of context) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string") {
      continue;
    }

    const title = entry[0].trim();
    if (!titles.has(title)) {
      continue;
    }

    const sentences = Array.isArray(entry[1])
      ? entry[1].filter((item): item is string => typeof item === "string")
      : [];
    gold.push(fullDocOf(title, sentences.join(" ")));
  }

  return gold;
}

function goldDocsOfMusique(sample: Record<string, unknown>): string[] {
  // Stryker disable next-line ArrayDeclaration: 非数组时兜底数组里的字符串项必被 isRecord 过滤，两侧同为空 gold
  const paragraphs = Array.isArray(sample["paragraphs"]) ? sample["paragraphs"] : [];
  const gold: string[] = [];
  for (const paragraph of paragraphs) {
    if (!isRecord(paragraph) || paragraph["is_supporting"] !== true) {
      continue;
    }

    const title = stringOf(paragraph["title"]).trim();
    const text = stringOf(paragraph["paragraph_text"]) || stringOf(paragraph["text"]);
    if (title !== "" && text !== "") {
      gold.push(fullDocOf(title, text));
    }
  }

  return gold;
}

/** 题集（原集格式）→ 题号、问题与去重后的 gold 全文档串。 */
export function parseQuestions(raw: unknown, name: Sag2DatasetName): Sag2Question[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${name} 题集不是数组`);
  }

  const questions: Sag2Question[] = [];
  for (const [position, sample] of raw.entries()) {
    if (!isRecord(sample)) {
      continue;
    }

    const id = stringOf(sample["_id"]) || stringOf(sample["id"]);
    const question = stringOf(sample["question"]).trim();
    const gold =
      name === "hotpotqa"
        ? goldDocsOfHotpot(sample)
        : name === "2wikimultihopqa"
          ? goldDocsOf2Wiki(sample)
          : goldDocsOfMusique(sample);
    if (id === "" || question === "" || gold.length === 0) {
      throw new Error(`${name} 第 ${String(position)} 题缺 id / question / gold_docs`);
    }

    questions.push({ id, question, goldDocs: [...new Set(gold)] });
  }

  return questions;
}

/** 原始两份 JSON 对象 → 数据集；纯函数，测试直接喂小 fixture。 */
export function datasetFromObjects(
  name: Sag2DatasetName,
  questionsRaw: unknown,
  corpusRaw: unknown,
): Sag2Dataset {
  return {
    name,
    docs: parseCorpus(corpusRaw, name),
    questions: parseQuestions(questionsRaw, name),
  };
}

export async function readJson(path: string): Promise<unknown> {
  return await Bun.file(path).json();
}

/** 读本地已下载的数据集；任一文件缺失就报错并提示下载命令。 */
export async function loadSag2Dataset(
  name: Sag2DatasetName,
  root: string = SAG2_DATA_ROOT,
): Promise<Sag2Dataset> {
  const questionsPath = rawPathOf(name, root);
  const corpusPath = corpusPathOf(name, root);
  for (const path of [questionsPath, corpusPath]) {
    if (!(await Bun.file(path).exists())) {
      throw new Error(`缺数据文件 ${path}：先跑 --download 下载`);
    }
  }

  return datasetFromObjects(name, await readJson(questionsPath), await readJson(corpusPath));
}

/** 下载缺的原始 JSON 到 `root`；已存在的文件跳过（固定 pin，可断点复用）。 */
export async function downloadSag2Dataset(
  name: Sag2DatasetName,
  root: string = SAG2_DATA_ROOT,
): Promise<string[]> {
  const downloaded: string[] = [];
  for (const [kind, url, path] of [
    ["questions", datasetUrlOf(name, "questions"), rawPathOf(name, root)],
    ["corpus", datasetUrlOf(name, "corpus"), corpusPathOf(name, root)],
  ] as const) {
    if (await Bun.file(path).exists()) {
      continue;
    }

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`下载 ${kind} 失败 ${url}：HTTP ${String(response.status)}`);
    }

    await Bun.write(path, await response.arrayBuffer());
    downloaded.push(path);
  }

  return downloaded;
}

/**
 * R@k（段级，按题宏平均）与 AllEvidence@k（全部 gold 进前 k 的题比例）的逐题口径。
 * 检索列表先去重（与上游 `unique_documents` 同口径），再截前 k。
 */
export function recallOf(
  gold: readonly string[],
  retrieved: readonly string[],
  ks: readonly number[] = SAG2_K_VALUES,
): MetricRow {
  const goldSet = new Set(gold);
  const ordered = [...new Set(retrieved)];
  const row: Record<string, number> = {};
  for (const k of ks) {
    const top = ordered.slice(0, k);
    const found = top.filter((doc) => goldSet.has(doc));
    row[`Recall@${String(k)}`] = goldSet.size === 0 ? 0 : found.length / goldSet.size;
    row[`AllEvidence@${String(k)}`] = goldSet.size > 0 && found.length === goldSet.size ? 1 : 0;
  }

  return row;
}

/** 逐题指标 → 宏平均（只平均出现过的键，顺序按第一行）。 */
export function meanMetrics(rows: readonly MetricRow[]): Record<string, number> {
  // Stryker disable next-line ConditionalExpression, BlockStatement: 空数组时 keys 兜底 ?? {} 后同样返回 {}，提前返回仅为可读性
  if (rows.length === 0) {
    return {};
  }

  const keys = Object.keys(rows[0] ?? {});
  const result: Record<string, number> = {};
  for (const key of keys) {
    result[key] = rows.reduce((sum, row) => sum + (row[key] ?? 0), 0) / rows.length;
  }

  return result;
}
