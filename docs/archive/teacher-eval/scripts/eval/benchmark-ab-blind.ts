/**
 * 三臂对照的盲评纯模块（spec 12-23T10-34-benchmark-ab-3arm）：
 * 甲乙丙匿名顺序由 seed 定、评委 prompt、输出校验与一次可注入的 `LlmClient` 调用。
 *
 * 材料只给「甲 / 乙 / 丙」，不含臂名；评委模型不得等于被测模型（装配层检查）。
 */
import type { LlmClient, LlmMessage } from "../../core/llm/client.ts";
import { seededRandom } from "./format-stats.ts";
import type { CitationExcerpt } from "./quality-blind.ts";

/** 对照的三臂：顺序也是表格与缺省臂序。 */
export const AB_ARMS = ["SAG-1", "shallow-2", "bitter-3"] as const;

export type AbArm = (typeof AB_ARMS)[number];

/** `--arms` 接受的旧名别名（大小写、连字符不敏感）。 */
const ARM_ALIASES: ReadonlyMap<string, AbArm> = new Map([
  ["sag1", "SAG-1"],
  ["deep1", "SAG-1"],
  ["shallow2", "shallow-2"],
  ["bitter3", "bitter-3"],
  ["raw1", "bitter-3"],
]);

function armOf(raw: string): AbArm | null {
  // Stryker disable next-line MethodExpression: parseArms 已在入 map 前 trim 过 part，这里的 trim 是防御冗余，去不去等价
  const key = raw.trim().toLowerCase().replaceAll("-", "");
  return ARM_ALIASES.get(key) ?? null;
}

/** 匿名槽位：三臂时按甲 / 乙 / 丙，两臂时只用甲 / 乙。 */
export const BLIND_SLOTS = ["jia", "yi", "bing"] as const;

export type BlindSlot = (typeof BLIND_SLOTS)[number];

export const SLOT_LABELS: Readonly<Record<BlindSlot, string>> = {
  jia: "甲",
  yi: "乙",
  bing: "丙",
};

export const JUDGE_AXES = ["factual", "coverage", "supported", "readability"] as const;

export type JudgeAxis = (typeof JUDGE_AXES)[number];

export const JUDGE_PROMPT_VERSION = "benchmark-ab-blind-v1";

export const SCORE_MIN = 1;
export const SCORE_MAX = 5;

/** 一次盲评可用的匿名槽位数量上限（三臂）。 */
const MAX_BLIND_ARMS = BLIND_SLOTS.length;

/** 解析 `--arms`：逗号分隔、去重、只认三臂；缺省至少两臂才有对照意义，benchmark-ab 单臂验证可传 1。 */
export function parseArms(raw: string, minArms = 2): AbArm[] {
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length < minArms) {
    const count = minArms === 1 ? "一" : "两";
    throw new Error(`--arms 至少要${count}臂（${AB_ARMS.join(",")}），收到 ${JSON.stringify(raw)}`);
  }

  if (parts.length > MAX_BLIND_ARMS) {
    throw new Error(`--arms 最多 ${String(MAX_BLIND_ARMS)} 臂，收到 ${JSON.stringify(raw)}`);
  }

  const seen = new Set<AbArm>();
  const arms: AbArm[] = [];
  for (const part of parts) {
    const arm = armOf(part);
    if (arm === null) {
      throw new Error(`--arms 只认 ${AB_ARMS.join(" / ")}，收到 ${JSON.stringify(part)}`);
    }

    if (seen.has(arm)) {
      throw new Error(`--arms 有重复臂：${arm}`);
    }

    seen.add(arm);
    arms.push(arm);
  }

  return arms;
}

/** 一条引用段落：id 与截断后的正文。 */
export interface BlindSide {
  readonly answer: string;
  readonly citations: readonly CitationExcerpt[];
}

/** 匿名顺序：槽位集合与每个槽位对应的臂。 */
export interface BlindOrder {
  readonly slots: readonly BlindSlot[];
  readonly armBySlot: Readonly<Record<string, AbArm>>;
}

/** 一份三臂盲评材料：只有匿名槽位，不含臂名。 */
export interface BlindBundle {
  readonly questionId: string;
  readonly round: number;
  readonly question: string;
  readonly slots: readonly BlindSlot[];
  readonly sides: Readonly<Record<string, BlindSide>>;
}

export interface JudgeSideScore {
  readonly factual: number;
  readonly coverage: number;
  readonly supported: number;
  readonly readability: number;
  readonly note: string;
}

export interface BlindVerdict {
  readonly sides: Readonly<Record<string, JudgeSideScore>>;
  readonly winner: BlindSlot | "tie";
  readonly why: string;
}

export interface BlindJudgement {
  readonly verdict: BlindVerdict | null;
  readonly error?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
}

function hashOf(text: string): number {
  let hash = 2_166_136_261;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }

  return hash >>> 0;
}

/** 同一 `(seed, 题号, 轮次, 臂集合)` 永远给出同一个匿名顺序。 */
export function blindOrderOf(
  seed: number,
  questionId: string,
  round: number,
  arms: readonly AbArm[],
): BlindOrder {
  const list = [...arms];
  const random = seededRandom(hashOf(`${String(seed)}:${questionId}:${String(round)}`));
  for (let index = list.length - 1; index >= 1; index -= 1) {
    const pick = Math.floor(random() * (index + 1));
    const left = list[index] as AbArm;
    list[index] = list[pick] as AbArm;
    list[pick] = left;
  }

  const slots = BLIND_SLOTS.slice(0, list.length);
  const armBySlot: Record<string, AbArm> = {};
  slots.forEach((slot, index) => {
    armBySlot[slot] = list[index] as AbArm;
  });

  return { slots, armBySlot };
}

/** 按匿名顺序把每臂答案编成盲评材料。 */
export function blindBundleOf(input: {
  readonly questionId: string;
  readonly round: number;
  readonly question: string;
  readonly order: BlindOrder;
  readonly sidesByArm: Readonly<Record<string, BlindSide>>;
}): BlindBundle {
  const sides: Record<string, BlindSide> = {};
  for (const slot of input.order.slots) {
    const arm = input.order.armBySlot[slot] as AbArm;
    sides[slot] = input.sidesByArm[arm] as BlindSide;
  }

  return {
    questionId: input.questionId,
    round: input.round,
    question: input.question,
    slots: input.order.slots,
    sides,
  };
}

function judgeSystemOf(slots: readonly BlindSlot[]): string {
  const labels = slots.map((slot) => `「答案${SLOT_LABELS[slot]}」`).join("");
  const exampleSide = `{"factual":1,"coverage":1,"supported":1,"readability":1,"note":"…"}`;
  const schemaParts = slots.map((slot) => `"${slot}":${exampleSide}`);
  const winners = [...slots.map((slot) => `"${slot}"`), '"tie"'].join(" / ");

  return [
    "你是严格的答案评审。只输出一个 JSON 对象，不要 markdown 代码围栏，不要额外解释。",
    `你会看到同一个问题的${String(slots.length)}份答案，标为${labels}，你不知道它们出自哪个系统。`,
    "请分别按四个轴各打 1–5 的整数分：",
    "- factual：答案里的断言能否被它引用的段落正文支持；引用撑不住的断言越多，分越低。",
    "- coverage：是否回答了问题的全部要点；只答一半最多 3 分。",
    "- supported：每条引用是否真的支撑它所在的那一句；按「对得上的引用 / 全部引用」的比例给分。",
    "- readability：读完是否愿意继续读下去；结构清楚、重点醒目、不堆成长段，1 = 很难读，5 = 很愿意读完。",
    "5 = 完全站得住 / 要点齐全 / 引用全对得上 / 很愿意读；3 = 一半；1 = 基本没有。没有引用的答案 supported 记 1。",
    `输出 JSON：{${schemaParts.join(",")},"winner":"…","why":"…"}`,
    `其中 winner 只能是 ${winners} 之一；note 与 why 写简短中文理由。`,
  ].join("\n");
}

function citationBlockOf(side: BlindSide): string {
  if (side.citations.length === 0) {
    return "（无引用）";
  }

  return side.citations.map((entry) => `- ${entry.unitId}：${entry.text}`).join("\n");
}

/** 评委 prompt：问题 + 匿名答案 + 各自引用正文；不含臂名。 */
export function blindPromptMessagesOf(bundle: BlindBundle): LlmMessage[] {
  const lines: string[] = [`问题：${bundle.question}`];
  for (const slot of bundle.slots) {
    const side = bundle.sides[slot] as BlindSide;
    lines.push(
      "",
      `【答案${SLOT_LABELS[slot]}】`,
      side.answer,
      "",
      `【答案${SLOT_LABELS[slot]}引用的段落】`,
      citationBlockOf(side),
    );
  }

  lines.push("", "按 system 里的四个轴给这些答案打分，只输出 JSON。");

  return [
    { role: "system", content: judgeSystemOf(bundle.slots) },
    { role: "user", content: lines.join("\n") },
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sideScoreOf(value: unknown, slot: BlindSlot): JudgeSideScore {
  if (!isRecord(value)) {
    throw new Error(`${slot} 不是对象`);
  }

  const scores: Record<string, number> = {};
  for (const axis of JUDGE_AXES) {
    const score = value[axis];
    if (
      !Number.isInteger(score as number) ||
      (score as number) < SCORE_MIN ||
      (score as number) > SCORE_MAX
    ) {
      throw new Error(`${slot}.${axis} 缺失或不在 1–5：${JSON.stringify(score)}`);
    }

    scores[axis] = score as number;
  }

  const note = value["note"];

  return {
    factual: scores["factual"] as number,
    coverage: scores["coverage"] as number,
    supported: scores["supported"] as number,
    readability: scores["readability"] as number,
    note: typeof note === "string" ? note : "",
  };
}

/** 评委 JSON → 结论；缺轴、越界、winner 认不出都抛。 */
export function parseBlindVerdict(raw: unknown, slots: readonly BlindSlot[]): BlindVerdict {
  if (!isRecord(raw)) {
    throw new Error("评委输出不是 JSON 对象");
  }

  const sides: Record<string, JudgeSideScore> = {};
  for (const slot of slots) {
    sides[slot] = sideScoreOf(raw[slot], slot);
  }

  const winner = raw["winner"];
  const allowed = [...slots, "tie"];
  if (!allowed.includes(winner as BlindSlot | "tie")) {
    throw new Error(`winner 只能是 ${allowed.join(" / ")}：${JSON.stringify(winner)}`);
  }

  const why = raw["why"];

  return {
    sides,
    winner: winner as BlindSlot | "tie",
    why: typeof why === "string" ? why : "",
  };
}

/** 盲评一轮：失败折成 `verdict: null`，不中断后续题。 */
export async function judgeBlindOf(llm: LlmClient, bundle: BlindBundle): Promise<BlindJudgement> {
  let promptTokens = 0;
  let completionTokens = 0;
  let reasoningTokens = 0;
  try {
    const result = await llm.complete({
      messages: blindPromptMessagesOf(bundle),
      json: true,
      requestId: `benchmark-ab-blind-${bundle.questionId}-${String(bundle.round)}`,
    });
    const usage = result.usage;
    promptTokens = usage.prompt_tokens;
    completionTokens = usage.completion_tokens;
    reasoningTokens = usage.reasoning_tokens;

    return {
      verdict: parseBlindVerdict(result.json, bundle.slots),
      promptTokens,
      completionTokens,
      reasoningTokens,
    };
  } catch (cause) {
    return {
      verdict: null,
      error: cause instanceof Error ? cause.message : String(cause),
      promptTokens,
      completionTokens,
      reasoningTokens,
    };
  }
}
