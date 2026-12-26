/**
 * 分词封装：库内唯一的切词入口，拆成索引用与查询用两个口径。
 *
 * 两个口径都是 `jieba-wasm` 按词切（第二参数开 HMM），小写化后做同一套轻量归一：
 * 英文复数（`-ies` 双候选、`sses/xes/zes/ches/shes` 剥 `es`）、`-ed` 词干不短于 4 才剥；
 * 中英停用词过滤。**不做 n-gram**。
 *
 * - 索引口径 `tokenize`：`cut_for_search`，在精确词上再加子词。写进 FTS 的就是它。
 * - 查询口径 `tokenizeQuery`：`cut` 只要精确词，且丢掉单字 CJK。
 */
import { cut, cut_for_search } from "jieba-wasm";

import { EN_STOPWORDS, ZH_STOPWORDS } from "./stopwords.js";

/** 汉字区间（含扩展 A 与兼容区）。 */
const CJK_CHAR = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/u;

/** 算词的字符：`[\p{L}\p{N}]`。jieba 会把标点与空白原样返回。 */
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** 复数归一后的最短长度：更短的词不再剥 `s`。 */
const PLURAL_MIN_LENGTH = 3;

/** `es` 剥成两个字母的条件：词干以 `ss`/`x`/`z`/`ch`/`sh` 结尾时才是加 `es` 成的复数。 */
const ES_ENDINGS = /(?:ss|x|z|ch|sh)es$/u;

/** `-ed` 词干的最短长度：`used` 不剥，`divided` 剥。 */
const ED_STEM_MIN_LENGTH = 4;

/** 复数候选。 */
function pluralCandidates(word: string): string[] {
  if (word.length <= PLURAL_MIN_LENGTH || word.endsWith("ss")) {
    return [word];
  }

  if (word.endsWith("ies")) {
    const stem = word.slice(0, -3);
    return [`${stem}y`, word.slice(0, -1)];
  }

  if (word.endsWith("es")) {
    return [ES_ENDINGS.test(word) ? word.slice(0, -2) : word.slice(0, -1)];
  }

  return [word.endsWith("s") ? word.slice(0, -1) : word];
}

/** `-ed` 归一：词干不短于 4 才剥。 */
function edCandidates(word: string): string[] {
  if (!word.endsWith("ed")) {
    return [word];
  }

  const stem = word.slice(0, -2);

  return stem.length >= ED_STEM_MIN_LENGTH ? [stem] : [word];
}

/** 一个西文词的最终 token：先复数归一，再 `-ed` 归一，去重保序。 */
function latinTokens(word: string): string[] {
  return [...new Set(pluralCandidates(word).flatMap(edCandidates))];
}

/** 两个口径共用的归一：小写化、单字 CJK 过滤、中英停用词、英文词尾归一。 */
function normalize(parts: readonly string[], dropSingleCjk: boolean): string[] {
  const tokens: string[] = [];
  for (const part of parts) {
    if (!WORD_CHAR.test(part)) {
      continue;
    }

    const word = part.toLowerCase();
    if (CJK_CHAR.test(word)) {
      if (ZH_STOPWORDS.has(word)) {
        continue;
      }

      if (dropSingleCjk && word.length === 1) {
        continue;
      }

      tokens.push(word);

      continue;
    }

    if (EN_STOPWORDS.has(word)) {
      continue;
    }

    tokens.push(...latinTokens(word));
  }

  return tokens;
}

/** 分词器：构造时定语言，之后暴露索引用 `tokenize` 与查询用 `tokenizeQuery`。 */
export class Tokenizer {
  private readonly _language: string;

  public constructor(options: { readonly language?: string } = {}) {
    this._language = options.language ?? "zh";
  }

  /** 语言标签：只作记录。 */
  public get language(): string {
    return this._language;
  }

  /**
   * 索引口径：`cut_for_search`，精确词 + 子词。写进 FTS 的就是它。
   */
  public tokenize(text: string): string[] {
    return normalize(cut_for_search(text, true), false);
  }

  /**
   * 查询口径：`cut` 精确粒度，且丢单字 CJK。查询词表与扩展词都用它。
   */
  public tokenizeQuery(text: string): string[] {
    return normalize(cut(text, true), true);
  }
}
