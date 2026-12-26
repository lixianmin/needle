/**
 * 扩展词：从第一轮留下种子里挑出「原 query 没有、但在证据附近反复出现」的词。
 *
 * score = (1 + ln tf) × idf(term) × (1 + context) × (0.5 + 0.5 × seed.score / maxSeedScore)
 * - `context` = 同一句里原 query 词的 idf 之和；
 * - `idf` = `ln(1 + (N - df + 0.5)/(df + 0.5))`，`N` 是片段数、`df` 来自 `chunk_vocab`；
 * - 实体名短语（连续大写词）整段当一个 term，`kind = "name_phrase"`。
 */
import { FtsStore } from "./store.js";
import type { Candidate, Term } from "./types.js";

/** 名字片段里单个大写词。 */
const NAME_PART = String.raw`(?:\p{Lu}\.|\p{Lu}[\p{L}\p{M}]*(?:[-’']\p{Lu}[\p{L}\p{M}]*)*)`;

/** 连续大写词：前后不能粘着字母数字，否则只是词的一部分。 */
const NAME_PHRASE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])${NAME_PART}(?:[ \t]+${NAME_PART})+(?![\p{L}\p{N}])`,
  "gu",
);

/** 句子边界：英文句点后跟空白、中文句末标点、换行。 */
const SENTENCE = /(?<!\b[A-Z])[.!?]\s+|[。！？]+\s*|\n+/gu;

type NamePhrase = { start: number; end: number; term: string };

type SentenceParts = {
  sentence: string;
  words: string[];
  names: NamePhrase[];
};

function namePhrases(text: string, store: FtsStore): NamePhrase[] {
  return [...text.matchAll(NAME_PHRASE)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    term: store.tokenizer.tokenize(match[0]).join(" "),
  }));
}

function sentences(text: string): string[] {
  return text.split(SENTENCE).filter((sentence) => sentence.trim() !== "");
}

function partsOf(sentence: string, store: FtsStore): SentenceParts {
  const names = namePhrases(sentence, store);
  let ungrouped = "";
  let end = 0;
  for (const name of names) {
    ungrouped += `${sentence.slice(end, name.start)} `;
    end = name.end;
  }

  ungrouped += sentence.slice(end);

  return {
    sentence,
    words: [...store.tokenizer.tokenizeQuery(ungrouped), ...names.map((name) => name.term)],
    names,
  };
}

function vocabularyOf(query: readonly string[], passages: readonly SentenceParts[][]): string[] {
  const vocabulary = new Set(query);
  for (const parts of passages) {
    for (const part of parts) {
      for (const word of part.words) {
        vocabulary.add(word);
      }
    }
  }

  return [...vocabulary];
}

function idfOf(total: number, df: number): number {
  return Math.log(1 + (total - df + 0.5) / (df + 0.5));
}

type SeedPassage = { seed: Candidate; parts: SentenceParts[] };

/** 从种子片段抽扩展词。 */
export class Expander {
  private readonly _store: FtsStore;

  public constructor(store: FtsStore) {
    this._store = store;
  }

  /** 抽最多 `limit` 个扩展词，score 降序、同分按词面升序。 */
  public expand(query: string, seeds: readonly Candidate[], limit: number): Term[] {
    const queryWords = this._store.tokenizer.tokenizeQuery(query);
    const querySet = new Set(queryWords);
    const maxScore = seeds.reduce((max, seed) => Math.max(max, seed.score), 0);
    const passages: SeedPassage[] = seeds.map((seed) => ({
      seed,
      parts: sentences(seed.content).map((sentence) => partsOf(sentence, this._store)),
    }));
    const frequencies = this._store.documentFrequency(
      vocabularyOf(
        queryWords,
        passages.map((p) => p.parts),
      ),
    );
    const total = this._store.chunkCount();
    const ranked = new Map<string, Term>();

    for (const passage of passages) {
      this._rankSeed(passage, { querySet, frequencies, total, maxScore, ranked });
    }

    return [...ranked.values()]
      .sort((left, right) => right.score - left.score || left.term.localeCompare(right.term, "en"))
      .slice(0, Math.max(0, limit));
  }

  private _rankSeed(
    passage: SeedPassage,
    context: {
      querySet: ReadonlySet<string>;
      frequencies: ReadonlyMap<string, number>;
      total: number;
      maxScore: number;
      ranked: Map<string, Term>;
    },
  ): void {
    const weight = 0.5 + 0.5 * (context.maxScore > 0 ? passage.seed.score / context.maxScore : 0);
    const counts = new Map<string, number>();
    const contexts = new Map<string, number>();
    const nameTerms = new Set<string>();
    for (const part of passage.parts) {
      const unique = new Set<string>();
      let nearby = 0;
      for (const word of this._store.tokenizer.tokenize(part.sentence)) {
        if (!unique.has(word) && context.querySet.has(word)) {
          unique.add(word);
          nearby += idfOf(context.total, context.frequencies.get(word) ?? 0);
        }
      }

      for (const word of part.words) {
        counts.set(word, (counts.get(word) ?? 0) + 1);
        contexts.set(word, Math.max(contexts.get(word) ?? 0, nearby));
      }

      for (const name of part.names) {
        nameTerms.add(name.term);
      }
    }

    for (const [term, tf] of counts) {
      const tokens = this._store.tokenizer.tokenizeQuery(term);
      const df = context.frequencies.get(term) ?? 0;
      if (df === 0 || tokens.every((token) => context.querySet.has(token))) {
        continue;
      }

      const score =
        (1 + Math.log(tf)) * idfOf(context.total, df) * (1 + (contexts.get(term) ?? 0)) * weight;
      const previous = context.ranked.get(term);
      if (previous === undefined || score > previous.score) {
        context.ranked.set(term, {
          term,
          kind: nameTerms.has(term) ? "name_phrase" : "word",
          score,
        });
      }
    }
  }
}
