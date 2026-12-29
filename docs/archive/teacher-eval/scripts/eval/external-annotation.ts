/**
 * 答案溯源标注（spec 12-13T18-18 范围 3）：把一份答案的句子按依据来源分档，用来量化
 * 「外部资料采纳率」与「外部资料引入的噪声」。
 *
 * 为什么要单独一次模型调用：盲评三轴（factual / coverage / supported）只看「答案是否被它引用的
 * 段落撑住」，外部资料本来就不是引用段落，采不采纳、有没有跑题在那一套评分里看不出来。
 *
 * 口径（写进评委 prompt，报告里照抄）：
 * - 句子分三档：`book`（依据来自给出的书内段落）、`external`（依据来自书外资料）、
 *   `other`（既非书内段落也非明确外部资料，凭常识补的）；
 * - 外部资料采纳率 = `external / (book + external + other)`；
 * - 噪声 = `external` 里「与问题无关」或「与书内结论冲突」的句数，单列一个 `noise`。
 *
 * 只做纯函数与一次可注入的 `LlmClient` 调用：真跑在 `quality-ab.ts`，单测喂假客户端。
 */
import type { LlmClient, LlmMessage } from "../../core/llm/client.ts";
import type { CitationExcerpt } from "./quality-blind.ts";

/** 一次标注的三档句数与噪声。 */
export interface SentenceTally {
  /** 依据来自给出的书内段落正文的句数。 */
  readonly book: number;
  /** 依据来自书外资料（联网搜索 / 外部背景）的句数。 */
  readonly external: number;
  /** 既非书内段落也非明确外部资料的句数（凭常识补的）。 */
  readonly other: number;
  /** `external` 里跑题或与书内结论冲突的句数（`noise ≤ external`）。 */
  readonly noise: number;
}

/** 一次标注的结果：`tally` 为 null 表示这次标注判废（非法 JSON / 缺键 / 负数 / 噪声超过外部句数）。 */
export interface Annotation {
  readonly tally: SentenceTally | null;
  readonly error?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** 标注要的输入：问题、答案全文、答案引用到的段落正文（已截断）。 */
export interface AnnotationInput {
  readonly question: string;
  readonly answer: string;
  readonly citations: readonly CitationExcerpt[];
}

/** 标注 prompt 的 system 段：三档口径与 JSON 形状，明确「只输出 JSON」。 */
export const ANNOTATE_SYSTEM = [
  "你是严格的答案溯源标注员。只输出一个 JSON 对象，不要 markdown 代码围栏，不要额外解释。",
  "你会看到一个问题的答案，以及这份答案引用到的书内段落正文。",
  "把答案拆成陈述句（代码块、表格里的内容各算一句），逐句判定它的依据来源，数出每档的句数：",
  "- book：依据来自给出的书内段落正文；",
  "- external：依据来自书外资料（联网搜索结果、通用背景知识），书内段落没讲到；",
  "- other：既不是书内段落支撑，也不是明确的书外资料（凭常识补的）。",
  "再数一个 noise：external 里「与问题无关（跑题）」或「与书内段落正文的结论冲突」的句数。",
  '输出 JSON：{"book":0,"external":0,"other":0,"noise":0}',
  "四个键都是非负整数，noise 不超过 external；没有句子的一档写 0。",
].join("\n");

/** 引用段落块：没有引用时明说，别让评委以为漏了一段。 */
function citationsBlockOf(citations: readonly CitationExcerpt[]): string {
  if (citations.length === 0) {
    return "（这份答案没有引用任何书内段落）";
  }

  return citations.map((entry) => `- ${entry.unitId}：${entry.text}`).join("\n");
}

/** 标注 prompt：问题 + 答案全文 + 引用段落正文。 */
export function annotateMessagesOf(input: AnnotationInput): LlmMessage[] {
  const user = [
    `问题：${input.question}`,
    "",
    "【答案】",
    input.answer,
    "",
    "【答案引用的书内段落】",
    citationsBlockOf(input.citations),
    "",
    "按 system 里的口径数句子，只输出 JSON。",
  ].join("\n");

  return [
    { role: "system", content: ANNOTATE_SYSTEM },
    { role: "user", content: user },
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 一个计数字段：必须是非负整数，否则抛（判这一轮标注失败）。 */
function countOf(raw: Record<string, unknown>, key: keyof SentenceTally): number {
  const value = raw[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${key} 缺失或不是非负整数：${JSON.stringify(value)}`);
  }

  return value;
}

/**
 * 评委的 JSON → 句数分档。任何不合约定都抛：缺键、非整数、负数、`noise > external`
 * 都会让「采纳率 / 噪声率」失真，宁可把这一轮标成判废。
 */
export function parseTally(raw: unknown): SentenceTally {
  if (!isRecord(raw)) {
    throw new Error("标注输出不是 JSON 对象");
  }

  const book = countOf(raw, "book");
  const external = countOf(raw, "external");
  const other = countOf(raw, "other");
  const noise = countOf(raw, "noise");
  if (noise > external) {
    throw new Error(`noise（${String(noise)}）不能超过 external（${String(external)}）`);
  }

  return { book, external, other, noise };
}

/**
 * 标注一轮答案：调用标注模型（JSON 模式），把失败折成 `tally: null`。
 *
 * 失败不抛：调用方要继续跑后面的轮次，只在汇总里记一次判废。
 */
export async function annotateOf(
  llm: LlmClient,
  input: AnnotationInput,
  requestId: string,
): Promise<Annotation> {
  try {
    const result = await llm.complete({
      messages: annotateMessagesOf(input),
      json: true,
      requestId,
    });

    return {
      tally: parseTally(result.json),
      promptTokens: result.usage.prompt_tokens,
      completionTokens: result.usage.completion_tokens,
    };
  } catch (cause) {
    return {
      tally: null,
      error: cause instanceof Error ? cause.message : String(cause),
      promptTokens: 0,
      completionTokens: 0,
    };
  }
}

/** 一句话的依据来源分档句数之和：采纳率的分母。 */
export function labeledOf(tally: SentenceTally): number {
  return tally.book + tally.external + tally.other;
}

/** 一架的采纳率：外部句数 / 有分档的句数；分母 0 时回 null（表格里打 `-`）。 */
export function adoptionOf(tally: SentenceTally): number | null {
  const labeled = labeledOf(tally);

  return labeled === 0 ? null : tally.external / labeled;
}

/** 一架的噪声率：噪声句数 / 外部句数；没有外部句时为 null。 */
export function noiseRateOf(tally: SentenceTally): number | null {
  return tally.external === 0 ? null : tally.noise / tally.external;
}
