/**
 * 公开集标准指标（纯函数，不联网、不读库）：
 * - HotpotQA：官方 eval 脚本的答案 EM/F1（含 yes/no/noanswer 特例）与 supporting-fact EM/F1；
 * - CMRC2018：官方脚本的混合切分（汉字逐字 + 英文片段）LCS F1 与去标点 EM；
 * - DuReader_robust：官方脚本的中文逐字切分 LCS F1 与去标点 EM；
 * - MMLongBench-Doc：官方规则评分器（Int/Float/Str/List）与 generalized accuracy/F1。
 *
 * 本仓模型输出是带引用的长回答，官方四集假设短答案；这里提供固定、不用 gold 的
 * 取首行短答案规则 `extractShortAnswer`，同时保留未抽取的 raw 官方分对照。
 * 与官方实现的差异见各函数注释与报告。
 */

export type PublicMetricDataset = "hotpotqa" | "cmrc2018" | "dureader-robust" | "mmlongdoc";

export interface StandardAnswerScore {
  readonly em: number;
  readonly f1: number;
}

export interface SupportScore extends StandardAnswerScore {
  readonly precision: number;
  readonly recall: number;
}

export interface StandardQuestionMeta {
  readonly id: string;
  readonly goldAnswers: readonly string[];
  readonly goldUnitIds: readonly string[];
  readonly answerFormat?: string;
}

export interface StandardTurnLike {
  readonly arm: string;
  readonly questionId: string;
  readonly answer: string;
  readonly evidenceUnitIds: readonly string[];
  readonly citedIds: readonly string[];
}

export interface StandardArmScore {
  readonly arm: string;
  readonly turns: number;
  /** 取首行短答案后的官方 EM（MMLong 为 generalized accuracy）。 */
  readonly em: number;
  /** 取首行短答案后的官方 F1（MMLong 为 generalized F1）。 */
  readonly f1: number;
  /** 未做答案抽取、直接对整段最终回答套官方口径的 EM / F1。 */
  readonly rawEm: number;
  readonly rawF1: number;
  /** HotpotQA：citedIds 对 goldUnitIds 的段级近似 supporting-fact EM / F1；其它集 null。 */
  readonly supportEm: number | null;
  readonly supportF1: number | null;
}

const UNIT_ID_CITATION = /\[(?:u-\d+|01[A-Z0-9]{20,})\]/gu;

/**
 * 固定的短答案抽取规则（不用 gold）：去 unit 引用与轻量 Markdown 标记，取首个非空正文行，
 * 跳过标题 / ::: 指令 / 表格 / 分隔线，并去掉「结论：」「Answer:」这类前缀。
 * 这是对官方短答案输入的近似；官方四集没有长回答抽取器（MMLong 用 GPT-4o 抽取）。
 */
export function extractShortAnswer(answer: string): string {
  const lines = answer.replaceAll(UNIT_ID_CITATION, "").split(/\r?\n/u);
  let inDirective = false;
  for (const raw of lines) {
    let line = raw.trim();
    if (line.startsWith(":::")) {
      inDirective = !inDirective;
      continue;
    }

    // Stryker disable next-line ConditionalExpression: 空行继续往下走同样被 cleaned = "" 拦掉，与早退等价
    if (inDirective || line === "") {
      continue;
    }

    if (/^#{1,6}\s/u.test(line)) {
      // Stryker disable next-line Regex, MethodExpression: 进入分支时行首必是 # 加空白；锚定 / 合并空白 / 末尾 trim 组合等价
      const heading = line.replace(/^#{1,6}\s*/u, "").trim();
      // Stryker disable next-line Regex: 后半句已拦下「只有关键词」的标题，结尾缺失 $ 时同样落入下一行 continue
      if (!/^(?:Answer|Conclusion|答案|结论|回答)(?=[\s:：]|$)/iu.test(heading)) {
        continue;
      }

      if (/^(?:Answer|Conclusion|答案|结论|回答)\s*[:：]?\s*$/iu.test(heading)) {
        continue;
      }

      line = heading;
    }

    if (/^(?:[-*_]{3,}$|\|)/u.test(line)) {
      continue;
    }

    const cleaned = line
      .replaceAll(/\*\*|__|`/gu, "")
      .replace(/^(?:简短结论|结论|答案|回答|Answer|Conclusion)\s*[:：]\s*/iu, "")
      .trim();
    if (cleaned !== "") {
      return cleaned;
    }
  }

  return "";
}

/** MMLongBench-Doc 官方是「长回答经抽取成短答案」；Int/Float 从首行取首个数字/百分数。 */
export function extractMmlongAnswer(answer: string, answerFormat: string): string {
  const first = extractShortAnswer(answer);
  if (answerFormat === "Int" || answerFormat === "Float") {
    const match = first.match(/[+-]?\d+(?:\.\d+)?%?/u);
    return match?.[0] ?? first;
  }

  return first;
}

function lcsLength(left: readonly string[], right: readonly string[]): number {
  // Stryker disable next-line ConditionalExpression, LogicalOperator, BlockStatement: 任一侧为空时循环自然结束返回 0，与早退等价
  if (left.length === 0 || right.length === 0) {
    return 0;
  }

  // Stryker disable next-line ArrayDeclaration, ArithmeticOperator: 首行 prev 全 0 或长度少 1，缺失格都被 ?? 0 兜成 0，后续行被 current 覆盖
  let previous = new Array<number>(right.length + 1).fill(0);
  for (const token of left) {
    // Stryker disable next-line ArrayDeclaration, ArithmeticOperator: 同上，缺失/缩短的格子被 ?? 0 兜成 0
    const current = new Array<number>(right.length + 1).fill(0);
    // Stryker disable next-line EqualityOperator: 多跑 index=right.length 一次只写 current[right.length+1]，返回值仍读 previous[right.length]
    for (let index = 0; index < right.length; index += 1) {
      if (token === right[index]) {
        current[index + 1] = (previous[index] ?? 0) + 1;
      } else {
        current[index + 1] = Math.max(previous[index + 1] ?? 0, current[index] ?? 0);
      }
    }

    previous = current;
  }

  return previous[right.length] ?? 0;
}

function lcsF1Of(prediction: readonly string[], gold: readonly string[]): number {
  const common = lcsLength(prediction, gold);
  if (common === 0) {
    return 0;
  }

  const precision = common / prediction.length;
  const recall = common / gold.length;
  return (2 * precision * recall) / (precision + recall);
}

/** HotpotQA 官方 `normalize_answer`：小写、去 ASCII 标点、剥冠词、压空白。 */
export function hotpotNormalize(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/gu, "")
    .replaceAll(/\b(a|an|the)\b/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

function tokensOnSpace(text: string): string[] {
  if (text === "") {
    return [];
  }

  return text.split(" ");
}

function countsOf(tokens: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }

  return counts;
}

/** HotpotQA 官方单 gold 答案 EM/F1；yes/no/noanswer 对不上时 F1 直接 0。 */
export function hotpotAnswerScoreOf(prediction: string, gold: string): StandardAnswerScore {
  const pred = hotpotNormalize(prediction);
  const truth = hotpotNormalize(gold);
  const em = pred === truth ? 1 : 0;
  const special = new Set(["yes", "no", "noanswer"]);
  if ((special.has(pred) || special.has(truth)) && pred !== truth) {
    return { em, f1: 0 };
  }

  const predTokens = tokensOnSpace(pred);
  const goldTokens = tokensOnSpace(truth);
  const predCounts = countsOf(predTokens);
  const goldCounts = countsOf(goldTokens);
  let shared = 0;
  for (const [token, amount] of predCounts) {
    shared += Math.min(amount, goldCounts.get(token) ?? 0);
  }

  if (shared === 0) {
    return { em, f1: 0 };
  }

  const precision = shared / predTokens.length;
  const recall = shared / goldTokens.length;
  return { em, f1: (2 * precision * recall) / (precision + recall) };
}

/** HotpotQA 官方 supporting-fact 集合口径；我们用于段级 unit 代理分。 */
export function supportScoreOf(
  predictedIds: readonly string[],
  goldIds: readonly string[],
): SupportScore {
  const predicted = new Set(predictedIds);
  const gold = new Set(goldIds);
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const id of predicted) {
    if (gold.has(id)) {
      tp += 1;
    } else {
      fp += 1;
    }
  }

  for (const id of gold) {
    if (!predicted.has(id)) {
      fn += 1;
    }
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return { em: fp + fn === 0 ? 1 : 0, f1, precision, recall };
}

/** CMRC2018 官方 `remove_punctuation` 的标点表（逐字比较；`……` 在原脚本里也不会命中单字）。 */
const CMRC_SPECIAL_CHARS = [
  "-",
  ":",
  "_",
  "*",
  "^",
  "/",
  "\\",
  "~",
  "`",
  "+",
  "=",
  "，",
  "。",
  "：",
  "？",
  "！",
  "“",
  "”",
  "；",
  "’",
  "‘",
  "–",
  "─",
  "━",
  "—",
  "﹏",
  "〈",
  "〉",
  "〖",
  "〗",
  "《",
  "》",
  "……",
  "·",
  "、",
  "「",
  "」",
  "（",
  "）",
  "－",
  "～",
  "『",
  "』",
] as const;

function cmrcAsciiTokensOf(text: string): string[] {
  // 官方对英文片段调 nltk.word_tokenize；这里按 [a-z0-9]+ 切（不含缩写/所有格差异）。
  return [...text.matchAll(/[a-z0-9]+/gu)].map((match) => match[0]);
}

/** CMRC2018 官方 EM 归一化：小写、trim、删除标点表字符。 */
export function cmrcNormalizeForEm(text: string): string {
  let result = "";
  for (const char of text.toLowerCase().trim()) {
    if (!CMRC_SPECIAL_CHARS.includes(char as (typeof CMRC_SPECIAL_CHARS)[number])) {
      result += char;
    }
  }

  return result;
}

/** CMRC2018 官方 `mixed_segmentation(rm_punc=True)`：汉字逐字、英文片段按词。 */
export function cmrcSegment(text: string): string[] {
  const segments: string[] = [];
  let buffer = "";
  // Stryker disable next-line MethodExpression: 末尾空白只会进 buffer，随后被 cmrcAsciiTokensOf 的 [a-z0-9]+ 忽略
  for (const char of text.toLowerCase().trim()) {
    if (CMRC_SPECIAL_CHARS.includes(char as (typeof CMRC_SPECIAL_CHARS)[number])) {
      continue;
    }

    if (/[\u4e00-\u9fa5]/u.test(char)) {
      // Stryker disable next-line ConditionalExpression, StringLiteral: 空 buffer 进块只 push 空数组并把 buffer 置空，无副作用
      if (buffer !== "") {
        segments.push(...cmrcAsciiTokensOf(buffer));
        buffer = "";
      }

      segments.push(char);
    } else {
      buffer += char;
    }
  }

  // Stryker disable next-line ConditionalExpression, StringLiteral: 空 buffer 只 push 空数组；buffer 已被 toLowerCase 过，不可能等于含大写字母的哨兵串
  if (buffer !== "") {
    segments.push(...cmrcAsciiTokensOf(buffer));
  }

  return segments;
}

/** CMRC2018 官方口径：EM 任一 gold 去标点相等，F1 取多 gold 的 LCS 最大。 */
export function cmrcAnswerScoreOf(
  prediction: string,
  goldAnswers: readonly string[],
): StandardAnswerScore {
  // Stryker disable next-line ConditionalExpression, BlockStatement: gold 为空时 some 为 false、循环零次，同样返回 { em: 0, f1: 0 }
  if (goldAnswers.length === 0) {
    return { em: 0, f1: 0 };
  }

  const predNorm = cmrcNormalizeForEm(prediction);
  const em = goldAnswers.some((gold) => cmrcNormalizeForEm(gold) === predNorm) ? 1 : 0;
  const predSegments = cmrcSegment(prediction);
  let bestF1 = 0;
  for (const gold of goldAnswers) {
    bestF1 = Math.max(bestF1, lcsF1Of(predSegments, cmrcSegment(gold)));
  }

  return { em, f1: bestF1 };
}

/** DuReader_robust 官方 `_normalize` 标点表。 */
const DURADER_SPECIAL_CHARS = new Set([
  ":",
  "_",
  "`",
  "，",
  "。",
  "：",
  "？",
  "！",
  "(",
  ")",
  "“",
  "”",
  "；",
  "’",
  "《",
  "》",
  "……",
  "·",
  "、",
  ",",
  "「",
  "」",
  "（",
  "）",
  "－",
  "～",
  "『",
  "』",
  "|",
]);

function isChineseChar(codePoint: number): boolean {
  return (
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x20000 && codePoint <= 0x2a6df) ||
    (codePoint >= 0x2a700 && codePoint <= 0x2b73f) ||
    (codePoint >= 0x2b740 && codePoint <= 0x2b81f) ||
    (codePoint >= 0x2b820 && codePoint <= 0x2ceaf) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0x2f800 && codePoint <= 0x2fa1f)
  );
}

/** DuReader_robust 官方 `_normalize`：小写、删除标点表字符。 */
export function dureaderNormalize(text: string): string {
  let result = "";
  for (const char of text.toLowerCase()) {
    if (!DURADER_SPECIAL_CHARS.has(char)) {
      result += char;
    }
  }

  return result;
}

/** DuReader_robust 官方 `_tokenize_chinese_chars(_normalize(...))`：汉字/`=`逐字，其余连续段一块。 */
export function dureaderTokensOf(text: string): string[] {
  const normalized = dureaderNormalize(text);
  const tokens: string[] = [];
  let buffer = "";
  for (const char of normalized) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (isChineseChar(codePoint) || char === "=") {
      if (buffer !== "") {
        tokens.push(buffer);
        buffer = "";
      }

      tokens.push(char);
    } else {
      buffer += char;
    }
  }

  if (buffer !== "") {
    tokens.push(buffer);
  }

  return tokens;
}

/** DuReader_robust 官方口径：多 gold 任一 EM、F1 取 LCS 最大（字符/片段级）。 */
export function dureaderAnswerScoreOf(
  prediction: string,
  goldAnswers: readonly string[],
): StandardAnswerScore {
  // Stryker disable next-line ConditionalExpression, BlockStatement: gold 为空时 some 为 false、循环零次，同样返回 { em: 0, f1: 0 }
  if (goldAnswers.length === 0) {
    return { em: 0, f1: 0 };
  }

  const predNorm = dureaderNormalize(prediction);
  const em = goldAnswers.some((gold) => dureaderNormalize(gold) === predNorm) ? 1 : 0;
  const predTokens = dureaderTokensOf(prediction);
  let bestF1 = 0;
  for (const gold of goldAnswers) {
    bestF1 = Math.max(bestF1, lcsF1Of(predTokens, dureaderTokensOf(gold)));
  }

  return { em, f1: bestF1 };
}

function levenshteinDistance(left: string, right: string): number {
  let a = Array.from(left);
  let b = Array.from(right);
  // Stryker disable next-line ConditionalExpression, EqualityOperator, BlockStatement: 编辑距离对称，交换与否及等长时交换都不改结果
  if (a.length > b.length) {
    const swap = a;
    a = b;
    b = swap;
  }

  // Stryker disable next-line ArithmeticOperator: swap 后 a 较短；a.length>=2 时 b 至少两行，首行末格差异被后续行覆盖，结果恒等
  let previous = Array.from({ length: a.length + 1 }, (_, index) => index);
  for (let i2 = 0; i2 < b.length; i2 += 1) {
    const current = [i2 + 1];
    // Stryker disable next-line EqualityOperator: 多跑 i1=a.length 一次只多 push 一格，返回值仍读 previous[a.length]
    for (let i1 = 0; i1 < a.length; i1 += 1) {
      if (a[i1] === b[i2]) {
        current.push(previous[i1] ?? 0);
      } else {
        current.push(1 + Math.min(previous[i1] ?? 0, previous[i1 + 1] ?? 0, current[i1] ?? 0));
      }
    }

    previous = current;
  }

  return previous[a.length] ?? 0;
}

/** MMLongBench-Doc 官方 `anls_compute`：1 - 归一化编辑距离，≤ 阈值（默认 0.5）记 0。 */
export function anlsOf(groundtruth: string, prediction: string, threshold = 0.5): number {
  const distance = levenshteinDistance(groundtruth, prediction);
  const gtLength = Array.from(groundtruth.toUpperCase()).length;
  const predLength = Array.from(prediction.toUpperCase()).length;
  const length = Math.max(gtLength, predLength);
  const anls = 1 - (length === 0 ? 0 : distance / length);
  return anls <= threshold ? 0 : anls;
}

/** MMLongBench-Doc 官方 `get_clean_string`（原脚本里 rstrip("mile") 未赋值，等价无效，这里不复刻）。 */
export function mmlongCleanString(value: string): string {
  let result = value.toLowerCase();
  // Stryker disable next-line MethodExpression: 下一步去括号后还会 trim，且括号匹配自带前导空白，首次 trim 等价
  result = result.trim();
  result = result.replace(/\s*\([^)]*\)/gu, "");
  result = result.trim();
  result = result.replace(/^['"]|['"]$/gu, "");
  result = result.trim();
  result = result.replace(/^\$+/u, "");
  // Stryker disable next-line MethodExpression: 上一步只删行首、下一步只删行尾，最终仍会 trim 兜底
  result = result.trim();
  result = result.replace(/%+$/u, "");
  result = result.trim();
  return result;
}

function isExactMatchType(text: string): boolean {
  if (text.includes("https://")) {
    return true;
  }

  if (text.endsWith(".py") || text.endsWith("ipynb")) {
    return true;
  }

  if (text.startsWith("page")) {
    return true;
  }

  if (/^\d+(?:-\d+|\s\d+)?$/u.test(text)) {
    return true;
  }

  if (text.includes("a.m.") || text.includes("p.m.")) {
    return true;
  }

  if (/^\d{4}[-\s]\d{2}[-\s]\d{2}$/u.test(text)) {
    return true;
  }

  // Stryker disable next-line ConditionalExpression, Regex, BlockStatement: 本行命中集已被 514 数字正则覆盖，细化表达式等价且无法分条豁免
  if (/^\d{4}[-\s]\d{2}$/u.test(text)) {
    // Stryker disable next-line BooleanLiteral: 上一行不可达，return true 不可达
    return true;
  }

  return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/u.test(text);
}

function precisionDigitsOf(value: number): number {
  const text = String(value);
  if (!text.includes(".")) {
    return 3;
  }

  // Stryker disable next-line StringLiteral: 无小数点时上一行已早退，split(".")[1] 一定有值，?? "" 兜底不可达
  return (text.split(".")[1] ?? "").length;
}

function parseFiniteNumber(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") {
    return null;
  }

  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** MMLongBench-Doc 官方 `is_float_equal`：默认 1% 相对容差，并可把百分数按 /100、×100 对齐。 */
export function isFloatEqual(
  reference: number,
  prediction: number,
  includePercentage = false,
  isClose = false,
): boolean {
  if (!Number.isFinite(reference) || !Number.isFinite(prediction)) {
    return false;
  }

  const candidates = includePercentage
    ? [reference / 100, reference, reference * 100]
    : [reference];
  for (const candidate of candidates) {
    if (isClose) {
      const tolerance = 0.01 * Math.max(Math.abs(candidate), Math.abs(prediction));
      if (Math.abs(candidate - prediction) <= tolerance) {
        return true;
      }

      continue;
    }

    const precision = Math.max(
      Math.min(precisionDigitsOf(prediction), precisionDigitsOf(candidate)),
      2,
    );
    const factor = 10 ** precision;
    if (Math.round(prediction * factor) === Math.round(candidate * factor)) {
      return true;
    }
  }

  return false;
}

function parseListValue(value: string | readonly string[]): string[] {
  if (typeof value !== "string") {
    return value.map((item) => String(item));
  }

  const trimmed = value.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const quoted = [...trimmed.matchAll(/'([^']*)'|"([^"]*)"/gu)].map((match) => {
      // Stryker disable next-line StringLiteral: 两个捕获组必有其一命中，?? "" 兜底不可达
      return match[1] ?? match[2] ?? "";
    });
    if (quoted.length > 0) {
      return quoted;
    }

    const inner = trimmed.slice(1, -1).trim();
    // Stryker disable next-line MethodExpression: 解析出的列表项随后都会走 mmlongCleanString 去空白，此处不 trim 结果等价
    return inner === "" ? [] : inner.split(",").map((item) => item.trim());
  }

  // Stryker disable next-line ConditionalExpression, BlockStatement: 空串继续走 split/filter 也返回 []，与早退等价
  if (trimmed === "") {
    return [];
  }

  return trimmed
    .split(/[,，]/u)
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function mmlongListScoreOf(
  prediction: string | readonly string[],
  gold: string | readonly string[],
): number {
  const predItems = parseListValue(prediction);
  const goldItems = parseListValue(gold);
  if (goldItems.length === 0 || predItems.length !== goldItems.length) {
    return 0;
  }

  const sortedGold = goldItems.map(mmlongCleanString).sort();
  const sortedPred = predItems.map(mmlongCleanString).sort();
  // Stryker disable next-line StringLiteral: goldItems 非空已在上面早退，sortedGold[0] 必有值，?? "" 兜底不可达
  const head = sortedGold[0] ?? "";
  if (parseFiniteNumber(head) !== null || isExactMatchType(head)) {
    return sortedGold.join("-") === sortedPred.join("-") ? 1 : 0;
  }

  let lowest = 1;
  // Stryker disable next-line EqualityOperator: 前一行已保证两数组等长，多跑一格读取两端空串得 anlsOf("", "")=1，不改变最小值
  for (let index = 0; index < sortedGold.length; index += 1) {
    // Stryker disable next-line StringLiteral: 下标必有值，?? "" 兜底不可达
    lowest = Math.min(lowest, anlsOf(sortedGold[index] ?? "", sortedPred[index] ?? ""));
  }

  return lowest;
}

/** MMLongBench-Doc 官方 `eval_score`：按 answer_format 选 Int/Float/Str/List 规则。 */
export function mmlongScoreOf(
  prediction: string | readonly string[],
  gold: string | readonly string[],
  answerFormat: string,
): number {
  if (answerFormat === "Int") {
    // Stryker disable next-line StringLiteral: 空数组时 "" 与 "Stryker was here!" 都让 parseFiniteNumber 得到 null
    const goldText = typeof gold === "string" ? gold : (gold[0] ?? "");
    // Stryker disable next-line StringLiteral: 同上，空数组兜底字面量都过 parseFiniteNumber 返回 null
    const predText = typeof prediction === "string" ? prediction : (prediction[0] ?? "");
    const goldNumber = parseFiniteNumber(goldText);
    const predNumber = parseFiniteNumber(predText);
    if (goldNumber === null || predNumber === null) {
      return 0;
    }

    return Math.trunc(goldNumber) === Math.trunc(predNumber) ? 1 : 0;
  }

  if (answerFormat === "Float") {
    // Stryker disable next-line StringLiteral: 空数组时 "" 与 "Stryker was here!" 都让 parseFiniteNumber 得到 null
    const goldText = typeof gold === "string" ? gold : (gold[0] ?? "");
    // Stryker disable next-line StringLiteral: 同上，空数组兜底字面量都过 parseFiniteNumber 返回 null
    const predText = typeof prediction === "string" ? prediction : (prediction[0] ?? "");
    const goldNumber = parseFiniteNumber(mmlongCleanString(goldText));
    const predNumber = parseFiniteNumber(mmlongCleanString(predText));
    // Stryker disable next-line ConditionalExpression, LogicalOperator, BlockStatement: 非有限值会被 isFloatEqual 直接判 false，早退与否同结果
    if (goldNumber === null || predNumber === null) {
      return 0;
    }

    return isFloatEqual(goldNumber, predNumber, true, true) ? 1 : 0;
  }

  if (answerFormat === "Str" || answerFormat === "None") {
    const goldText = typeof gold === "string" ? gold : (gold[0] ?? "");
    const predText = typeof prediction === "string" ? prediction : (prediction[0] ?? "");
    const cleanGold = mmlongCleanString(goldText);
    const cleanPred = mmlongCleanString(predText);
    return isExactMatchType(cleanGold)
      ? cleanGold === cleanPred
        ? 1
        : 0
      : anlsOf(cleanGold, cleanPred);
  }

  return mmlongListScoreOf(prediction, gold);
}

export interface MmlongGeneralizedInput {
  readonly score: number;
  readonly answer: string;
  readonly pred: string;
}

export interface MmlongGeneralizedScore {
  readonly accuracy: number;
  readonly f1: number;
}

/** MMLongBench-Doc 官方 `eval_acc_and_f1`：答案准确率与正/负例平衡的 generalized F1。 */
export function mmlongGeneralizedScoresOf(
  samples: readonly MmlongGeneralizedInput[],
): MmlongGeneralizedScore {
  if (samples.length === 0) {
    return { accuracy: 0, f1: 0 };
  }

  const accuracy = samples.reduce((sum, sample) => sum + sample.score, 0) / samples.length;
  const answerable = samples.filter((sample) => sample.answer !== "Not answerable");
  const predicted = samples.filter((sample) => sample.pred !== "Not answerable");
  const answerableSum = answerable.reduce((sum, sample) => sum + sample.score, 0);
  // Stryker disable next-line ConditionalExpression: answerable 为空时 recall=NaN 且 precision=0，末式同样给出 f1 0
  if (answerable.length === 0 || predicted.length === 0) {
    return { accuracy, f1: 0 };
  }

  const recall = answerableSum / answerable.length;
  const precision = answerableSum / predicted.length;
  const f1 = recall + precision > 0 ? (2 * recall * precision) / (precision + recall) : 0;
  return { accuracy, f1 };
}

function answerScoreForDataset(
  dataset: Exclude<PublicMetricDataset, "mmlongdoc">,
  prediction: string,
  meta: StandardQuestionMeta,
): StandardAnswerScore {
  if (dataset === "hotpotqa") {
    return hotpotAnswerScoreOf(prediction, meta.goldAnswers[0] ?? "");
  }

  if (dataset === "cmrc2018") {
    return cmrcAnswerScoreOf(prediction, meta.goldAnswers);
  }

  return dureaderAnswerScoreOf(prediction, meta.goldAnswers);
}

function meanOf(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function meanOrNull(values: readonly (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length === 0 ? null : meanOf(present);
}

/** 逐轮汇总到臂：标准答案分、raw 整段分、Hotpot 的 supporting-fact 代理分。 */
export function standardScoresOf(
  dataset: PublicMetricDataset,
  turns: readonly StandardTurnLike[],
  questions: ReadonlyMap<string, StandardQuestionMeta>,
): StandardArmScore[] {
  const arms = [...new Set(turns.map((turn) => turn.arm))];
  return arms.map((arm) => {
    const mine = turns.filter((turn) => turn.arm === arm);
    const emScores: number[] = [];
    const f1Scores: number[] = [];
    const rawEmScores: number[] = [];
    const rawF1Scores: number[] = [];
    const supportEmScores: (number | null)[] = [];
    const supportF1Scores: (number | null)[] = [];
    const mmlongInputs: MmlongGeneralizedInput[] = [];
    const rawMmlongInputs: MmlongGeneralizedInput[] = [];
    for (const turn of mine) {
      const meta = questions.get(turn.questionId);
      if (meta === undefined) {
        continue;
      }

      const extracted = extractShortAnswer(turn.answer);
      if (dataset === "mmlongdoc") {
        const format = meta.answerFormat ?? "Str";
        const gold = format === "List" ? meta.goldAnswers : (meta.goldAnswers[0] ?? "");
        const goldText =
          // Stryker disable next-line StringLiteral: goldText 只用于与 "Not answerable" 判等，多元素列表换任何分隔符都不等于该串
          format === "List" ? meta.goldAnswers.join(", ") : (meta.goldAnswers[0] ?? "");
        const prediction = extractMmlongAnswer(turn.answer, format);
        mmlongInputs.push({
          score: mmlongScoreOf(prediction, gold, format),
          answer: goldText,
          pred: prediction,
        });
        rawMmlongInputs.push({
          score: mmlongScoreOf(turn.answer, gold, format),
          answer: goldText,
          pred: turn.answer,
        });
      } else {
        const extractedScore = answerScoreForDataset(dataset, extracted, meta);
        const rawScore = answerScoreForDataset(dataset, turn.answer, meta);
        emScores.push(extractedScore.em);
        f1Scores.push(extractedScore.f1);
        rawEmScores.push(rawScore.em);
        rawF1Scores.push(rawScore.f1);
      }

      if (dataset === "hotpotqa") {
        const support = supportScoreOf(turn.citedIds, meta.goldUnitIds);
        // Stryker disable BlockStatement: 非 hotpot 分支去掉 push(null) 后，空数组与全 null 的均值都是 null
        supportEmScores.push(support.em);
        supportF1Scores.push(support.f1);
      } else {
        // Stryker disable next-line CallExpression: 不 push null 时空数组的 meanOrNull 同样返回 null
        supportEmScores.push(null);
        // Stryker disable next-line CallExpression: 同上，去掉 push(null) 与 push(null) 同结果
        supportF1Scores.push(null);
      }
    }

    // Stryker restore BlockStatement
    if (dataset === "mmlongdoc") {
      const extractedScore = mmlongGeneralizedScoresOf(mmlongInputs);
      const rawScore = mmlongGeneralizedScoresOf(rawMmlongInputs);
      emScores.push(extractedScore.accuracy);
      f1Scores.push(extractedScore.f1);
      rawEmScores.push(rawScore.accuracy);
      rawF1Scores.push(rawScore.f1);
    }

    return {
      arm,
      turns: mine.length,
      em: meanOf(emScores),
      f1: meanOf(f1Scores),
      rawEm: meanOf(rawEmScores),
      rawF1: meanOf(rawF1Scores),
      supportEm: meanOrNull(supportEmScores),
      supportF1: meanOrNull(supportF1Scores),
    };
  });
}
