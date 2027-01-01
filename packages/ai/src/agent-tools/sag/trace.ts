/**
 * SAG 检索内核的 trace → 通用对外形状：不依赖 teacher 的 chat trace 或业务配置。
 */
import type { JevProviderKind } from "../../providers/index.js";
import type { SearchTrace } from "./search-trace.js";
import type { Candidate, HopTrace } from "./types.js";

/** 候选摘要的字数上限。 */
export const EXCERPT_CHARS = 80;

/** 段落 → 摘要：去首尾空白，按码点超 `EXCERPT_CHARS` 截断并补省略号。 */
export function excerptOf(text: string): string {
  const flat = text.trim();
  const chars = Array.from(flat);
  return chars.length > EXCERPT_CHARS ? `${chars.slice(0, EXCERPT_CHARS).join("")}…` : flat;
}

export type RetrievalCandidateTrace = {
  readonly unitId: string;
  readonly page: number;
  readonly bm25: number;
  readonly score: number | null;
  readonly excerpt?: string;
};

export type RetrievalRoundFailure = "deadline" | "timeout" | "error";

export type RetrievalRoundTrace = {
  readonly round: 1 | 2;
  readonly queryTokens: readonly string[];
  readonly seeds: readonly string[];
  readonly candidates: readonly RetrievalCandidateTrace[];
  readonly evidenceUnitIds: readonly string[];
  readonly skipped?: readonly string[];
  readonly durationMs: number;
  readonly reason?: RetrievalRoundFailure;
  readonly attempts?: number;
  readonly degraded?: boolean;
};

export type RetrievalTrace = {
  readonly scorer: "systemone" | "local";
  readonly degraded: boolean;
  readonly truncated: boolean;
  readonly queries: readonly string[];
  readonly rounds: readonly RetrievalRoundTrace[];
  readonly durationMs: number;
};

/** 证据门槛：`noul` 概率，≥ 门槛算证据。 */
export const EVIDENCE_THRESHOLDS: Record<JevProviderKind, number> = {
  siliconflow: 0.5,
  opencode: 0.16,
  tiny: 0.5,
};

export function evidenceThresholdOf(
  clientKind: JevProviderKind = "siliconflow",
  explicit?: string | number,
): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0 && explicit <= 1) {
    return explicit;
  }

  if (typeof explicit === "string" && explicit.trim() !== "") {
    const value = Number(explicit.trim());
    if (Number.isFinite(value) && value > 0 && value <= 1) {
      return value;
    }
  }

  return EVIDENCE_THRESHOLDS[clientKind];
}

export function pageOf(position: string | undefined): number {
  const page = Number.parseInt(position ?? "", 10);

  return Number.isFinite(page) ? page : 0;
}

function unitIdOf(candidate: Candidate): string {
  return candidate.documentId;
}

function candidateOf(candidate: Candidate): RetrievalCandidateTrace {
  return {
    unitId: unitIdOf(candidate),
    page: pageOf(candidate.position),
    bm25: -candidate.bm25,
    score: candidate.score,
    excerpt: excerptOf(candidate.content),
  };
}

function byScore(left: RetrievalCandidateTrace, right: RetrievalCandidateTrace): number {
  return (right.score ?? 0) - (left.score ?? 0) || right.bm25 - left.bm25;
}

function roundOf(
  hop: HopTrace,
  queryTerms: readonly string[],
  threshold: number,
): RetrievalRoundTrace {
  const seeds = hop.terms.map((term) => term.term);

  return {
    round: hop.hop === 0 ? 1 : 2,
    queryTokens: hop.hop === 0 ? [...queryTerms] : [...queryTerms, ...seeds],
    seeds,
    candidates: hop.details.map(candidateOf).sort(byScore),
    evidenceUnitIds: hop.details
      .filter((candidate) => candidate.score >= threshold)
      .map(unitIdOf),
    durationMs: hop.durationMs,
    ...(hop.skipped.length === 0 ? {} : { skipped: [...hop.skipped] }),
    ...(hop.reason === undefined ? {} : { reason: hop.reason }),
    ...(hop.attempts === undefined ? {} : { attempts: hop.attempts }),
  };
}

/** 一次检索的 trace → 通用形状的纯映射：不读配置，门槛由调用方传。 */
export function retrievalTraceOf(
  trace: SearchTrace,
  scorer: "systemone" | "local",
  threshold: number,
  truncated: boolean,
): RetrievalTrace {
  return {
    scorer,
    degraded: false,
    truncated,
    queries: [...trace.queries],
    rounds: trace.hops.map((hop) => roundOf(hop, trace.queryTerms, threshold)),
    durationMs: trace.durationMs,
  };
}
