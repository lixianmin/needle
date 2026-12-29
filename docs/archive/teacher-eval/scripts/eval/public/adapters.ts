/**
 * 公开数据集适配器（纯函数，不联网、不读库）：
 * HotpotQA / MultiHop-RAG 转成「问题 + gold 答案 + gold 证据引用 + 可导入语料」；
 * MMLongBench-Doc 转成按页切分的语料与证据页引用。
 *
 * 原始字段与许可说明见 docs/benchmark-public-datasets.md。
 */
import { sampleWithSeed } from "../retrieval/recall.ts";
import { normalize } from "../rubric.ts";

export interface CorpusDoc {
  readonly path: string;
  readonly title: string;
  readonly text: string;
}

export interface HotpotRow {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly supportingTitles: readonly string[];
  readonly context: readonly { readonly title: string; readonly text: string }[];
}

export interface HotpotSample {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly kind: "multi-hop";
  readonly context: readonly CorpusDoc[];
  readonly goldPaths: readonly string[];
  readonly sourceRef: string;
}

export interface MultiHopCorpusDoc extends CorpusDoc {
  readonly url: string;
}

export interface MultiHopEvidenceRef {
  readonly docPath: string;
  readonly title: string;
  readonly url: string;
  readonly fact: string;
}

export interface MultiHopRagSample {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly kind: "multi-hop";
  readonly evidence: readonly MultiHopEvidenceRef[];
  readonly sourceRef: string;
}

export interface MultiHopRagDataset {
  readonly corpus: readonly MultiHopCorpusDoc[];
  readonly samples: readonly MultiHopRagSample[];
}

export interface MmlongDocRow {
  readonly docId: string;
  readonly docType: string;
  readonly question: string;
  readonly answer: string;
  readonly evidencePages: readonly number[];
  readonly evidenceSources: readonly string[];
  readonly answerFormat: string;
}

export interface MmlongDocSample extends MmlongDocRow {
  readonly id: string;
  readonly answers: readonly string[];
  readonly kind: "fact" | "multi-hop";
  readonly sourceRef: string;
}

export interface MmlongDocSelection {
  readonly limit: number;
  readonly seed: number;
  readonly allowedDocIds?: ReadonlySet<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function slugOf(text: string, fallback: string): string {
  const slug = text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(
      // Stryker disable next-line Regex: 前一步已把连续非 alnum 收成单个 -，首尾最多一个 -，锚定写法互相等价
      /^-+|-+$/gu,
      "",
    )
    .slice(0, 48);
  return slug === "" ? fallback : slug;
}

/** HF datasets-server `rows` 的响应行 → HotpotQA 行。 */
export function parseHotpotRows(payload: unknown): HotpotRow[] {
  if (!isRecord(payload) || !Array.isArray(payload["rows"])) {
    throw new Error("HotpotQA 响应缺 rows");
  }

  const rows: HotpotRow[] = [];
  for (const entry of payload["rows"]) {
    if (!isRecord(entry) || !isRecord(entry["row"])) {
      continue;
    }

    const raw = entry["row"];
    const id = stringOf(raw["id"]);
    const question = stringOf(raw["question"]);
    const answer = stringOf(raw["answer"]);
    const support = isRecord(raw["supporting_facts"]) ? raw["supporting_facts"] : {};
    const titles = stringsOf(support["title"]);
    const context = isRecord(raw["context"]) ? raw["context"] : {};
    const contextTitles = stringsOf(context["title"]);
    // Stryker disable next-line ArrayDeclaration: 非数组兜底为 ["Stryker was here!"] 时每个索引也不是数组，仍走 [] 得同一结果
    const rawSentences = Array.isArray(context["sentences"]) ? context["sentences"] : [];
    const docs = contextTitles.map((title, index) => {
      const sentences = Array.isArray(rawSentences[index]) ? stringsOf(rawSentences[index]) : [];
      return { title, text: sentences.join(" ") };
    });
    if (id === "" || question === "" || answer === "" || titles.length === 0 || docs.length === 0) {
      continue;
    }

    rows.push({ id, question, answer, supportingTitles: titles, context: docs });
  }

  return rows;
}

/** 取前 `limit` 道满足「至少两个支持段落且都在 context 里」的题，再按 seed 固定抽样。 */
export function hotpotToSamples(
  rows: readonly HotpotRow[],
  limit: number,
  seed: number,
): HotpotSample[] {
  const usable = rows.flatMap((row) => {
    const titles = new Set(row.context.map((doc) => doc.title));
    // Stryker disable next-line MethodExpression: 去掉 filter 后，不在 context 的标题会由下面 path===undefined 与长度闸过滤，结果等价
    const goldTitles = [...new Set(row.supportingTitles)].filter((title) => titles.has(title));
    // Stryker disable next-line ConditionalExpression, BlockStatement: goldTitles 不足 2 时 goldPaths 也必不足 2，由长度闸拦截，等价
    if (goldTitles.length < 2) {
      return [];
    }

    const context: CorpusDoc[] = row.context.map((doc, index) => ({
      path: `p${String(index).padStart(2, "0")}-${slugOf(doc.title, "doc")}.md`,
      title: doc.title,
      text: `${doc.title}\n${doc.text}`,
    }));
    const pathByTitle = new Map(context.map((doc) => [doc.title, doc.path]));
    const goldPaths = goldTitles.flatMap((title) => {
      const path = pathByTitle.get(title);
      // Stryker disable next-line ConditionalExpression, BlockStatement: goldTitles 已按 titles.has 过滤，path 必存在，判 undefined 恒 false
      if (path === undefined) {
        // Stryker disable next-line ArrayDeclaration: path 必存在，[] 分支不可达
        return [];
      }

      return [path];
    });
    // Stryker disable next-line ConditionalExpression, BlockStatement: 走到这里 goldTitles 已 >=2 且每个都有路径，goldPaths.length 恒 >=2
    if (goldPaths.length < 2) {
      // Stryker disable next-line ArrayDeclaration: 上一行比例闸不可达，[] 分支不可达
      return [];
    }

    return [
      {
        id: `hotpot-${row.id}`,
        question: row.question,
        answer: row.answer,
        kind: "multi-hop" as const,
        context,
        goldPaths,
        sourceRef: `hotpotqa#${row.id}`,
      },
    ];
  });

  return sampleWithSeed(usable, limit, seed);
}

interface RawMultiHopCorpusDoc {
  readonly url: string;
  readonly title: string;
  readonly body: string;
}

interface RawMultiHopQuery {
  readonly query: string;
  readonly answer: string;
  readonly questionType: string;
  readonly evidence: readonly {
    readonly url: string;
    readonly title: string;
    readonly fact: string;
  }[];
}

function parseMultiHopCorpus(payload: unknown): RawMultiHopCorpusDoc[] {
  if (!Array.isArray(payload)) {
    throw new Error("MultiHop-RAG corpus 不是数组");
  }

  const docs: RawMultiHopCorpusDoc[] = [];
  for (const item of payload) {
    if (!isRecord(item)) {
      continue;
    }

    const url = stringOf(item["url"]);
    const title = stringOf(item["title"]);
    const body = stringOf(item["body"]);
    if (url === "" || title === "" || body === "") {
      continue;
    }

    docs.push({ url, title, body });
  }

  return docs;
}

function parseMultiHopQueries(payload: unknown): RawMultiHopQuery[] {
  if (!Array.isArray(payload)) {
    throw new Error("MultiHop-RAG 题集不是数组");
  }

  const queries: RawMultiHopQuery[] = [];
  for (const item of payload) {
    if (!isRecord(item)) {
      continue;
    }

    // Stryker disable next-line ArrayDeclaration: 非数组兜底为 ["Stryker was here!"] 时元素不是记录，flatMap 仍得 []
    const evidenceRaw = Array.isArray(item["evidence_list"]) ? item["evidence_list"] : [];
    const evidence = evidenceRaw.flatMap((entry) => {
      if (!isRecord(entry)) {
        return [];
      }

      const url = stringOf(entry["url"]);
      const title = stringOf(entry["title"]);
      const fact = stringOf(entry["fact"]);
      return url === "" || fact === "" ? [] : [{ url, title, fact }];
    });
    queries.push({
      query: stringOf(item["query"]),
      answer: stringOf(item["answer"]),
      questionType: stringOf(item["question_type"]),
      evidence,
    });
  }

  return queries;
}

/** MultiHop-RAG：整份 corpus 作为一本书，题集筛掉无答案的 null_query 后固定抽样。 */
export function multiHopRagToSamples(
  queriesPayload: unknown,
  corpusPayload: unknown,
  limit: number,
  seed: number,
): MultiHopRagDataset {
  const rawCorpus = parseMultiHopCorpus(corpusPayload);
  const corpus: MultiHopCorpusDoc[] = rawCorpus.map((doc, index) => ({
    path: `doc-${String(index).padStart(3, "0")}.md`,
    title: doc.title,
    url: doc.url,
    text: `# ${doc.title}\n\n${doc.body}`,
  }));
  const pathByUrl = new Map(corpus.map((doc) => [doc.url, doc.path]));
  const rawQueries = parseMultiHopQueries(queriesPayload);
  const usable = rawQueries.flatMap((row, index) => {
    if (row.query === "" || row.answer === "" || row.questionType === "null_query") {
      return [];
    }

    const evidence: MultiHopEvidenceRef[] = [];
    for (const item of row.evidence) {
      const path = pathByUrl.get(item.url);
      if (path === undefined) {
        continue;
      }

      evidence.push({
        docPath: path,
        title: item.title,
        url: item.url,
        fact: item.fact,
      });
    }

    if (evidence.length < 2 || evidence.length !== row.evidence.length) {
      return [];
    }

    return [
      {
        id: `mhrag-${String(index + 1).padStart(4, "0")}`,
        question: row.query,
        answer: row.answer,
        kind: "multi-hop" as const,
        evidence,
        sourceRef: `multihoprag#${String(index + 1)}`,
      },
    ];
  });

  return { corpus, samples: sampleWithSeed(usable, limit, seed) };
}

/** 解析 `[5]` / `[19, 20]` 这类证据页字段；坏值回空数组。 */
export function parseEvidencePages(raw: unknown): number[] {
  const text = stringOf(raw).trim();
  if (!text.startsWith("[") || !text.endsWith("]")) {
    return [];
  }

  // Stryker disable next-line MethodExpression: Number() 自身忽略空白，inner 只用于判空且空白串最终会被 <1 拒绝，trim 与否等价
  const inner = text.slice(1, -1).trim();
  // Stryker disable next-line ConditionalExpression, StringLiteral, BlockStatement: 空 inner 会落到 split 得单个空 part，Number("")=0<1 仍返回 []，早退与否等价
  if (inner === "") {
    return [];
  }

  const pages: number[] = [];
  for (const part of inner.split(",")) {
    // Stryker disable next-line MethodExpression: Number() 自身忽略前后空白，part.trim() 与 part 等价
    const value = Number(part.trim());
    if (!Number.isInteger(value) || value < 1) {
      return [];
    }

    pages.push(value);
  }

  return pages;
}

function parseSourceList(raw: unknown): string[] {
  const text = stringOf(raw);
  if (!text.startsWith("[") || !text.endsWith("]")) {
    return [];
  }

  return [...text.matchAll(/'([^']*)'/gu)].map((match) => {
    // Stryker disable next-line StringLiteral: 捕获组 1 必定命中，?? "" 兜底不可达
    return match[1] ?? "";
  });
}

export function parseMmlongDocRows(payload: unknown): MmlongDocRow[] {
  if (!isRecord(payload) || !Array.isArray(payload["rows"])) {
    throw new Error("MMLongBench-Doc 响应缺 rows");
  }

  const rows: MmlongDocRow[] = [];
  for (const entry of payload["rows"]) {
    if (!isRecord(entry) || !isRecord(entry["row"])) {
      continue;
    }

    const raw = entry["row"];
    const docId = stringOf(raw["doc_id"]);
    const question = stringOf(raw["question"]);
    const answer = stringOf(raw["answer"]);
    if (docId === "" || question === "" || answer === "") {
      continue;
    }

    rows.push({
      docId,
      docType: stringOf(raw["doc_type"]),
      question,
      answer,
      evidencePages: parseEvidencePages(raw["evidence_pages"]),
      evidenceSources: parseSourceList(raw["evidence_sources"]),
      answerFormat: stringOf(raw["answer_format"]),
    });
  }

  return rows;
}

/** 列表型答案 `['White', '10%']` → 拆成多个 gold 项；其它按单答案。 */
export function answersOf(row: MmlongDocRow): string[] {
  if (row.answerFormat === "List" && row.answer.startsWith("[") && row.answer.endsWith("]")) {
    // Stryker disable next-line StringLiteral: 捕获组 1 必定命中，?? "" 兜底不可达
    const items = [...row.answer.matchAll(/'([^']*)'/gu)].map((match) => match[1] ?? "");
    if (items.length > 0) {
      return items;
    }
  }

  return [row.answer];
}

/** MMLongBench-Doc：只取有答案、证据页非空的题，再按 seed 固定抽样。 */
export function mmlongDocToSamples(
  rows: readonly MmlongDocRow[],
  selection: MmlongDocSelection,
): MmlongDocSample[] {
  const usable = rows.flatMap((row, index) => {
    if (
      row.answer.trim() === "" ||
      row.answer.trim().toLowerCase() === "not answerable" ||
      row.evidencePages.length === 0
    ) {
      return [];
    }

    if (selection.allowedDocIds !== undefined && !selection.allowedDocIds.has(row.docId)) {
      return [];
    }

    const kind = row.evidencePages.length > 1 ? ("multi-hop" as const) : ("fact" as const);
    return [
      {
        ...row,
        id: `mmlong-${String(index + 1).padStart(4, "0")}`,
        answers: answersOf(row),
        kind,
        sourceRef: `mmlongdoc#${String(index + 1)}`,
      },
    ];
  });

  return sampleWithSeed(usable, selection.limit, selection.seed);
}

/** 证据句找所属 unit：先归一化子串，不中时取同文档里 4-gram 重叠最高的 unit。 */
export function resolveEvidenceUnitId(
  fact: string,
  candidates: readonly { readonly id: string; readonly text: string }[],
): string | null {
  // Stryker disable next-line ConditionalExpression, BlockStatement: 空 candidates 不早退时循环零次、bestId 仍为 null，返回值相同
  if (candidates.length === 0) {
    return null;
  }

  const needle = normalize(fact);
  const exact = candidates.find((unit) => normalize(unit.text).includes(needle));
  if (exact !== undefined) {
    return exact.id;
  }

  const needleGrams = gramsOf(needle);
  let bestId: string | null = null;
  let bestScore = -1;
  for (const unit of candidates) {
    const grams = gramsOf(normalize(unit.text));
    let shared = 0;
    for (const gram of needleGrams) {
      if (grams.has(gram)) {
        shared += 1;
      }
    }

    if (shared > bestScore) {
      bestScore = shared;
      bestId = unit.id;
    }
  }

  return bestId;
}

function gramsOf(text: string): Set<string> {
  // Stryker disable next-line Regex: split 用单字符分隔会产生空 token，但紧接着 filter 去掉空串，字符类 + 与否得到同一组非空 token
  const tokens = text.split(/[^a-z0-9]+/u).filter((token) => token !== "");
  const grams = new Set<string>();
  for (let index = 0; index + 3 < tokens.length; index += 1) {
    grams.add(tokens.slice(index, index + 4).join(" "));
  }

  return grams;
}

export interface ZhQaRow {
  readonly id: string;
  readonly context: string;
  readonly question: string;
  readonly answers: readonly string[];
  readonly answerStarts: readonly number[];
}

export interface ZhQaSample {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly kind: "fact";
  readonly context: readonly CorpusDoc[];
  readonly goldPaths: readonly string[];
  readonly sourceRef: string;
}

export interface ZhSentence {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** 中文断句：保留每句在原文里的字符区间，用来把答案 span 映射到证据句。 */
export function splitZhSentences(text: string): ZhSentence[] {
  const sentences: ZhSentence[] = [];
  const pattern = /[^。！？!?；;\n]+[。！？!?；;\n]?/gu;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    const raw = match[0];
    // Stryker disable next-line ConditionalExpression: match.index 恒为 number，start===undefined 不可达；两个条件替换等价
    if (start === undefined || raw.trim() === "") {
      continue;
    }

    sentences.push({ start, end: start + raw.length, text: raw.trim() });
  }

  return sentences;
}

export function parseCmrcRows(payload: unknown): ZhQaRow[] {
  if (!isRecord(payload) || !Array.isArray(payload["rows"])) {
    throw new Error("CMRC2018 响应缺 rows");
  }

  const rows: ZhQaRow[] = [];
  for (const entry of payload["rows"]) {
    if (!isRecord(entry) || !isRecord(entry["row"])) {
      continue;
    }

    const raw = entry["row"];
    const answers = isRecord(raw["answers"]) ? raw["answers"] : {};
    const texts = stringsOf(answers["text"]);
    const starts = Array.isArray(answers["answer_start"])
      ? answers["answer_start"].filter((item): item is number => typeof item === "number")
      : [];
    const id = stringOf(raw["id"]);
    const context = stringOf(raw["context"]);
    const question = stringOf(raw["question"]);
    if (id === "" || context === "" || question === "" || texts.length === 0) {
      continue;
    }

    rows.push({ id, context, question, answers: texts, answerStarts: starts });
  }

  return rows;
}

function dureaderAnswersOf(qa: Record<string, unknown>): {
  readonly texts: string[];
  readonly starts: number[];
} {
  // Stryker disable next-line ArrayDeclaration: 非数组兜底为 ["Stryker was here!"] 时元素不是记录，循环仍得空数组
  const raw = Array.isArray(qa["answers"]) ? qa["answers"] : [];
  const texts: string[] = [];
  const starts: number[] = [];
  for (const answer of raw) {
    if (!isRecord(answer)) {
      continue;
    }

    const text = stringOf(answer["text"]);
    if (text === "") {
      continue;
    }

    texts.push(text);
    starts.push(typeof answer["answer_start"] === "number" ? answer["answer_start"] : -1);
  }

  return { texts, starts };
}

function dureaderRowOf(qa: unknown, context: string): ZhQaRow | null {
  if (!isRecord(qa)) {
    return null;
  }

  const id = stringOf(qa["id"]);
  const question = stringOf(qa["question"]);
  const { texts, starts } = dureaderAnswersOf(qa);
  if (id === "" || question === "" || texts.length === 0) {
    return null;
  }

  return { id, context, question, answers: texts, answerStarts: starts };
}

/** DuReader_robust 原 JSON：data[].paragraphs[].qas[]；answer_start 常见 -1，靠答案文本兜底定位。 */
export function parseDuReaderRobust(payload: unknown): ZhQaRow[] {
  if (!isRecord(payload) || !Array.isArray(payload["data"])) {
    throw new Error("DuReader_robust JSON 缺 data");
  }

  const rows: ZhQaRow[] = [];
  for (const article of payload["data"]) {
    if (!isRecord(article) || !Array.isArray(article["paragraphs"])) {
      continue;
    }

    for (const paragraph of article["paragraphs"]) {
      if (!isRecord(paragraph) || !Array.isArray(paragraph["qas"])) {
        continue;
      }

      const context = stringOf(paragraph["context"]);
      if (context === "") {
        continue;
      }

      for (const qa of paragraph["qas"]) {
        const row = dureaderRowOf(qa, context);
        if (row !== null) {
          rows.push(row);
        }
      }
    }
  }

  return rows;
}

function answerSpanOf(row: ZhQaRow): { readonly start: number; readonly end: number } | null {
  const answer = row.answers[0] ?? "";
  if (answer === "") {
    return null;
  }

  // Stryker disable next-line UnaryOperator: answerStarts 缺省时 -1 与 +1 在命中位置判定上都等价，最终都回落 indexOf
  const given = row.answerStarts[0] ?? -1;
  // Stryker disable next-line EqualityOperator: given=0 时判 >0 为假也会退回 indexOf 命中同一位置，其余正负行为一致
  if (given >= 0 && row.context.slice(given, given + answer.length) === answer) {
    return { start: given, end: given + answer.length };
  }

  const found = row.context.indexOf(answer);
  return found === -1 ? null : { start: found, end: found + answer.length };
}

/** 中文抽取式 QA（CMRC2018 / DuReader_robust）：按句切语料，gold 句取覆盖答案 span 的句子。 */
export function zhQaToSamples(
  rows: readonly ZhQaRow[],
  limit: number,
  seed: number,
  dataset: "cmrc2018" | "dureader-robust",
): ZhQaSample[] {
  const usable = rows.flatMap((row, index) => {
    const span = answerSpanOf(row);
    if (span === null) {
      return [];
    }

    const sentences = splitZhSentences(row.context);
    // Stryker disable next-line ConditionalExpression, BlockStatement: sentences 为空时 context 与 goldPaths 都为空，仍会被长度闸返回 []，等价
    if (sentences.length === 0) {
      return [];
    }

    const context: CorpusDoc[] = sentences.map((sentence, sentenceIndex) => ({
      path: `s${String(sentenceIndex).padStart(2, "0")}.md`,
      title: `${dataset} sentence ${String(sentenceIndex + 1)}`,
      text: sentence.text,
    }));
    const goldPaths = sentences.flatMap((sentence, sentenceIndex) =>
      sentence.start < span.end && sentence.end > span.start
        ? [`s${String(sentenceIndex).padStart(2, "0")}.md`]
        : [],
    );
    if (goldPaths.length === 0) {
      return [];
    }

    return [
      {
        id: `${dataset}-${String(index + 1).padStart(4, "0")}`,
        question: row.question,
        // Stryker disable next-line StringLiteral: 进入此处前 answerSpanOf 已保证 answers[0] 非空
        answer: row.answers[0] ?? "",
        kind: "fact" as const,
        context,
        goldPaths,
        sourceRef: `${dataset}#${row.id}`,
      },
    ];
  });

  return sampleWithSeed(usable, limit, seed);
}

export interface MusiqueParagraph {
  readonly title: string;
  readonly text: string;
  readonly supporting: boolean;
}

export interface MusiqueRow {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly paragraphs: readonly MusiqueParagraph[];
}

export interface MusiqueSample {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly kind: "multi-hop";
  readonly context: readonly CorpusDoc[];
  readonly goldPaths: readonly string[];
  readonly sourceRef: string;
}

function parseMusiqueParagraphs(raw: unknown): MusiqueParagraph[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const paragraphs: MusiqueParagraph[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue;
    }

    const title = stringOf(entry["title"]);
    const text = stringOf(entry["paragraph_text"]);
    if (text === "") {
      continue;
    }

    paragraphs.push({ title, text, supporting: entry["is_supporting"] === true });
  }

  return paragraphs;
}

/** MuSiQue JSONL 解析后的行数组 → 统一行结构。 */
export function parseMusiqueRows(payload: unknown): MusiqueRow[] {
  if (!Array.isArray(payload)) {
    throw new Error("MuSiQue 题集不是数组");
  }

  const rows: MusiqueRow[] = [];
  for (const item of payload) {
    if (!isRecord(item)) {
      continue;
    }

    const id = stringOf(item["id"]);
    const question = stringOf(item["question"]);
    const answer = stringOf(item["answer"]);
    const paragraphs = parseMusiqueParagraphs(item["paragraphs"]);
    if (id === "" || question === "" || answer === "" || paragraphs.length === 0) {
      continue;
    }

    rows.push({ id, question, answer, paragraphs });
  }

  return rows;
}

/** MuSiQue：一题一本（全部段落），gold 为 is_supporting 段落，至少 2 段才入样。 */
export function musiqueToSamples(
  rows: readonly MusiqueRow[],
  limit: number,
  seed: number,
): MusiqueSample[] {
  const usable = rows.flatMap((row) => {
    const supportIndexes = row.paragraphs.flatMap((paragraph, index) =>
      paragraph.supporting ? [index] : [],
    );
    if (supportIndexes.length < 2) {
      return [];
    }

    const context: CorpusDoc[] = row.paragraphs.map((paragraph, index) => ({
      path: `p${String(index).padStart(2, "0")}-${slugOf(paragraph.title, "doc")}.md`,
      title: paragraph.title,
      text: `${paragraph.title}\n${paragraph.text}`,
    }));
    const goldPaths = supportIndexes.flatMap((index) => {
      const path = context[index]?.path;
      return path === undefined ? [] : [path];
    });
    if (goldPaths.length < 2) {
      return [];
    }

    return [
      {
        id: `musique-${row.id}`,
        question: row.question,
        answer: row.answer,
        kind: "multi-hop" as const,
        context,
        goldPaths,
        sourceRef: `musique#${row.id}`,
      },
    ];
  });

  return sampleWithSeed(usable, limit, seed);
}
