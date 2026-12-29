/**
 * `--format` 对照的新指标（spec 12-18T11-50 任务 1.2 / 1.3）：
 * - 单位时间有效知识密度：`supportedClaims / (totalMs / 1000)` 与 `supportedClaims / (计费 token / 1000)`；
 * - 首屏时刻：首包 + 真实浏览器渲染耗时（拿不到任一项就 null）；
 * - 记忆代理：`expectsHitRate`（机械子串命中）与 `immediateRecall`（两段 LLM 读者即时回忆）。
 *
 * 记忆代理不是人类长期记忆实验：真实记忆需要用户实验（本单不做）。
 */
import type { LlmClient, LlmMessage } from "../../core/llm/client.ts";
import { normalizeText } from "../../core/text/normalize.ts";
import type { ClaimCheck } from "./format-blind.ts";

/** 一重新指标：声明通过数、单位时间 / 单位 token 知识密度、首屏时刻。 */
export interface DensityFields {
  readonly supportedClaims: number;
  readonly knowledgePerSec: number | null;
  readonly knowledgePerKTok: number | null;
  readonly firstScreenMs: number | null;
}

export interface DensityInput {
  readonly claims: readonly ClaimCheck[];
  readonly totalMs: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly firstByteMs: number | null;
  readonly renderMs: number | null;
}

/** 通过的声明条数：口径沿用 `format-blind.ts` 的声明核验结果。 */
export function supportedClaimsOf(claims: readonly ClaimCheck[]): number {
  return claims.filter((claim) => claim.verdict === "supported").length;
}

/** 首屏时刻：首包 + 渲染耗时；任一项拿不到就是 null，不用 0 冒充。 */
export function firstScreenMsOf(
  firstByteMs: number | null,
  renderMs: number | null,
): number | null {
  if (firstByteMs === null || renderMs === null) {
    return null;
  }

  return firstByteMs + renderMs;
}

function ratioOrNull(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

/** 一条回答的密度指标：分母为 0 时比值记 null（不出现 Infinity / NaN）。 */
export function densityMetricsOf(input: DensityInput): DensityFields {
  const supportedClaims = supportedClaimsOf(input.claims);
  const seconds = input.totalMs / 1000;
  const kTok = (input.promptTokens + input.completionTokens) / 1000;

  return {
    supportedClaims,
    knowledgePerSec: ratioOrNull(supportedClaims, seconds),
    knowledgePerKTok: ratioOrNull(supportedClaims, kTok),
    firstScreenMs: firstScreenMsOf(input.firstByteMs, input.renderMs),
  };
}

/** 归一化子串匹配口径：空白 / 连字 / 大小写归一后再判 `includes`。 */
export function normalizeExpectText(text: string): string {
  return normalizeText(text).toLowerCase();
}

/** 机械命中题单 `expects` 的比例：空 expects 回 null；空要点不命中。 */
export function expectsHitRateOf(text: string, expects: readonly string[]): number | null {
  if (expects.length === 0) {
    return null;
  }

  const haystack = normalizeExpectText(text);
  const hits = expects.filter((expect) => {
    const needle = normalizeExpectText(expect);

    return needle !== "" && haystack.includes(needle);
  }).length;

  return hits / expects.length;
}

/** 两段即时回忆调用的结果：关键点、命中期望、命中率、用量与失败原因。 */
export interface RecallOutcome {
  readonly keyPoints: readonly string[];
  readonly hits: readonly string[];
  readonly total: number;
  readonly immediateRecall: number | null;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly error?: string;
}

const KEY_POINTS_LIMIT = 6;

const KEY_POINTS_SYSTEM = [
  "你是读者。只输出一个 JSON 对象，不要 markdown 代码围栏，不要额外解释。",
  "你会看到一段答案渲染后的可见文本与结构摘要（不是源码）。整理出这段内容传达的关键点。",
  `最多 ${String(KEY_POINTS_LIMIT)} 条，每条一句话，只写内容本身，不写排版评价。`,
  '输出 JSON：{"keyPoints":["…","…"]}',
].join("\n");

/** 第一段调用：只读渲染后的可见内容，整理关键点。 */
export function keyPointsMessagesOf(input: {
  readonly question: string;
  readonly visibleText: string;
  readonly structureSummary: string;
}): LlmMessage[] {
  const user = [
    `问题：${input.question}`,
    "",
    "【渲染后可见文本】",
    input.visibleText,
    "",
    "【渲染结构摘要】",
    input.structureSummary,
    "",
    "按 system 里的规则整理关键点，只输出 JSON。",
  ].join("\n");

  return [
    { role: "system", content: KEY_POINTS_SYSTEM },
    { role: "user", content: user },
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 解析关键点列表：缺失 / 非数组 / 空串抛；超过 6 条截到 6 条。 */
export function parseKeyPoints(raw: unknown): string[] {
  if (!isRecord(raw)) {
    throw new Error("关键点输出不是 JSON 对象");
  }

  const list = raw["keyPoints"];
  if (!Array.isArray(list)) {
    throw new Error("keyPoints 不是数组");
  }

  const points = list.map((item, index) => {
    if (typeof item !== "string" || item.trim() === "") {
      throw new Error(`keyPoints[${String(index)}] 缺失或为空`);
    }

    return item.trim();
  });

  return points.slice(0, KEY_POINTS_LIMIT);
}

const RECALL_SYSTEM = [
  "你是即时回忆评测员。只输出一个 JSON 对象，不要 markdown 代码围栏，不要额外解释。",
  "你只能看到原问题与读者复述的关键点，看不到答案原文。",
  "请判断这些关键点覆盖了「期望要点」列表里的哪些编号（1 起）。",
  '输出 JSON：{"hitIndices":[1,2]}；一个都没覆盖就输出 {"hitIndices":[]}。',
].join("\n");

/** 第二段调用：只看原问题与关键点，对照期望要点编号。 */
export function recallMessagesOf(input: {
  readonly question: string;
  readonly keyPoints: readonly string[];
  readonly expects: readonly string[];
}): LlmMessage[] {
  const expectLines = input.expects.map((expect, index) => `${String(index + 1)}. ${expect}`);
  const user = [
    `问题：${input.question}`,
    "",
    "【读者复述的关键点】",
    input.keyPoints.length === 0
      ? "（无）"
      : input.keyPoints.map((point) => `- ${point}`).join("\n"),
    "",
    "【期望要点】",
    expectLines.join("\n"),
    "",
    "按 system 里的规则判断命中编号，只输出 JSON。",
  ].join("\n");

  return [
    { role: "system", content: RECALL_SYSTEM },
    { role: "user", content: user },
  ];
}

/** 解析命中编号并映射回期望要点：非数组 / 越界 / 非整数抛，重复编号只算一次。 */
export function parseRecallHits(raw: unknown, expects: readonly string[]): string[] {
  if (!isRecord(raw)) {
    throw new Error("即时回忆输出不是 JSON 对象");
  }

  const list = raw["hitIndices"];
  if (!Array.isArray(list)) {
    throw new Error("hitIndices 不是数组");
  }

  const seen = new Set<number>();
  for (const item of list) {
    const index = item as number;
    if (!Number.isInteger(index) || index < 1 || index > expects.length) {
      throw new Error(`hitIndices 越界或非整数：${JSON.stringify(item)}`);
    }

    seen.add(index);
  }

  return [...seen].sort((left, right) => left - right).map((index) => expects[index - 1] as string);
}

/**
 * 两段 LLM 即时回忆：
 * ① 评委读渲染后的可见内容，整理 ≤6 条关键点；
 * ② 另一调用只看原问题与关键点，对照题单 `expects` 判命中。
 * 失败折成 `immediateRecall: null` + `error`，不中断整轮采集。
 */
export async function immediateRecallOf(
  llm: LlmClient,
  input: {
    readonly questionId: string;
    readonly format: string;
    readonly round: number;
    readonly question: string;
    readonly visibleText: string;
    readonly structureSummary: string;
    readonly expects: readonly string[];
  },
): Promise<RecallOutcome> {
  const baseRequestId = `format-recall-${input.questionId}-${input.format}-${String(input.round)}`;
  let promptTokens = 0;
  let completionTokens = 0;
  let keyPoints: string[];
  try {
    const result = await llm.complete({
      messages: keyPointsMessagesOf({
        question: input.question,
        visibleText: input.visibleText,
        structureSummary: input.structureSummary,
      }),
      json: true,
      requestId: `${baseRequestId}-keypoints`,
    });
    promptTokens += result.usage.prompt_tokens;
    completionTokens += result.usage.completion_tokens;
    keyPoints = parseKeyPoints(result.json);
  } catch (cause) {
    return {
      keyPoints: [],
      hits: [],
      total: input.expects.length,
      immediateRecall: null,
      promptTokens,
      completionTokens,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }

  if (input.expects.length === 0) {
    return {
      keyPoints,
      hits: [],
      total: 0,
      immediateRecall: null,
      promptTokens,
      completionTokens,
    };
  }

  try {
    const result = await llm.complete({
      messages: recallMessagesOf({
        question: input.question,
        keyPoints,
        expects: input.expects,
      }),
      json: true,
      requestId: `${baseRequestId}-hits`,
    });
    promptTokens += result.usage.prompt_tokens;
    completionTokens += result.usage.completion_tokens;
    const hits = parseRecallHits(result.json, input.expects);

    return {
      keyPoints,
      hits,
      total: input.expects.length,
      immediateRecall: hits.length / input.expects.length,
      promptTokens,
      completionTokens,
    };
  } catch (cause) {
    return {
      keyPoints,
      hits: [],
      total: input.expects.length,
      immediateRecall: null,
      promptTokens,
      completionTokens,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}
