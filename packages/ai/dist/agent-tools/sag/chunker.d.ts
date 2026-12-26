import type { ChunkInput } from "./types.js";
/** 块字符数下限：低于它就没法同时装下正文与重叠前缀。 */
export declare const MIN_CHUNK_CHARS = 400;
export declare const MAX_CHUNK_CHARS = 12000;
export declare const DEFAULT_CHUNK_CHARS = 512;
export declare const DEFAULT_OVERLAP_CHARS = 80;
export type ChunkOfInput = {
    readonly text: string;
    readonly headingPath?: string;
    readonly page?: number;
    readonly chunkChars?: number;
    readonly overlapChars?: number;
};
export declare function overlapCharsOf(chunkChars: number, overlapChars: number): number;
export declare function chunkOf(input: ChunkOfInput): ChunkInput[];
//# sourceMappingURL=chunker.d.ts.map