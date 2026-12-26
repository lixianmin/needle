import { blocksOf } from "./chunker-blocks.js";
import { applyOverlap, draftsOf } from "./chunker-sentences.js";
import type { ChunkInput } from "./types.js";

/** 块字符数下限：低于它就没法同时装下正文与重叠前缀。 */
export const MIN_CHUNK_CHARS = 400;
export const MAX_CHUNK_CHARS = 12_000;
export const DEFAULT_CHUNK_CHARS = 512;
export const DEFAULT_OVERLAP_CHARS = 80;

export type ChunkOfInput = {
  readonly text: string;
  readonly headingPath?: string;
  readonly page?: number;
  readonly chunkChars?: number;
  readonly overlapChars?: number;
};

export function overlapCharsOf(chunkChars: number, overlapChars: number): number {
  if (!Number.isInteger(overlapChars) || overlapChars < 0 || overlapChars >= chunkChars) {
    throw new Error(
      `overlapChars 必须是不小于 0 的整数、且小于 chunkChars：${String(overlapChars)}`,
    );
  }

  return chunkChars < 160 ? 0 : overlapChars;
}

export function chunkOf(input: ChunkOfInput): ChunkInput[] {
  const chunkChars = input.chunkChars ?? DEFAULT_CHUNK_CHARS;
  if (!Number.isInteger(chunkChars) || chunkChars < MIN_CHUNK_CHARS || chunkChars > MAX_CHUNK_CHARS) {
    throw new Error(
      `chunkChars 必须是不小于 ${String(MIN_CHUNK_CHARS)}、不大于 ${String(MAX_CHUNK_CHARS)} 的整数：${String(chunkChars)}`,
    );
  }

  const overlapChars = overlapCharsOf(chunkChars, input.overlapChars ?? DEFAULT_OVERLAP_CHARS);
  const bodyLimit = chunkChars - (overlapChars > 0 ? overlapChars + 2 : 0);
  const drafts = draftsOf(blocksOf(input.text, input.headingPath ?? ""), bodyLimit);
  applyOverlap(drafts, overlapChars);
  const position = input.page === undefined ? undefined : String(input.page);
  return drafts.map((draft, index) => ({
    heading: draft.heading,
    body: draft.body,
    ord: index,
    ...(position === undefined ? {} : { position }),
  }));
}
