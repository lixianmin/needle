/**
 * `--format` 轴的盲评扩展（spec 12-16T11-45 任务 1.4）：
 * - 盲评在原有三轴（factual / coverage / supported）之外加两轴 `readability`（愿意读下去）
 *   与 `richness`（内容丰富 / 好玩）；
 * - 原子声明核验：抽取答案里的原子事实句，对照引用段落判 supported / unsupported / contradicted；
 *   图表声明单独一列 `diagram`，无图返回 null（不混进均值）。
 *
 * 只有纯逻辑与可注入的 `LlmClient`；调用与落盘在 `quality-ab.ts` / `format-ab.ts`。
 */
import type { LlmClient, LlmMessage } from "../../core/llm/client.ts";
import { type RenderStructure, structureSummaryTextOf } from "./format-render.ts";
import type { BlindSide, CitationExcerpt } from "./quality-blind.ts";

/** 格式对照盲评的五轴，顺序即落盘与表格顺序。 */
export const FORMAT_JUDGE_AXES = [
  "factual",
  "coverage",
  "supported",
  "readability",
  "richness",
] as const;

export type FormatJudgeAxis = (typeof FORMAT_JUDGE_AXES)[number];

/** 评委对一侧的五轴评分。 */
export interface FormatVerdictSide {
  readonly factual: number;
  readonly coverage: number;
  readonly supported: number;
  readonly readability: number;
  readonly richness: number;
  readonly note: string;
}

/** 格式对照的盲评结论。 */
export interface FormatJudgeVerdict {
  readonly jia: FormatVerdictSide;
  readonly yi: FormatVerdictSide;
  readonly winner: BlindSide | "tie";
  readonly why: string;
}

/** 一次格式盲评的结果：`verdict` 为 null 表示这一轮判废。 */
export interface FormatPairJudgement {
  readonly verdict: FormatJudgeVerdict | null;
  readonly error?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** 盲评材料的一侧：渲染后的可见文本、结构摘要、引用段落，截图可选。 */
export interface RenderedBlindSide {
  readonly visibleText: string;
  readonly structure: RenderStructure;
  readonly citations: readonly CitationExcerpt[];
  /** 内存里给评委的 PNG data base64；写盘时剥掉（同目录另存 png 文件）。 */
  readonly screenshotPngBase64?: string;
  /** 同目录截图文件名（不含臂名，只有 jia / yi）。 */
  readonly screenshotFile?: string;
}

/** 排版对照的盲评材料：只有「甲」「乙」，不含臂名，也不含 HTML 源码。 */
export interface FormatBlindBundle {
  readonly questionId: string;
  readonly round: number;
  readonly question: string;
  readonly jia: RenderedBlindSide;
  readonly yi: RenderedBlindSide;
}

/** 盲评走哪条输入路径：视觉模型可用时传截图，否则只传可见文本 + 结构摘要。 */
export type BlindInputMode = "vision" | "visible-text";

const FORMAT_JUDGE_SYSTEM = [
  "你是严格的答案评审。只输出一个 JSON 对象，不要 markdown 代码围栏，不要额外解释。",
  "你会看到同一个问题的两份答案渲染后的结果，标为「答案甲」「答案乙」，你不知道它们出自哪个系统，也不知道各自用了什么排版格式。",
  "你拿到的是浏览器渲染后的可见文本与结构摘要（以及可选的渲染截图），不是 HTML 源码。",
  "请分别按五个轴各打 1–5 的整数分：",
  "- factual：答案里的断言能否被它引用的段落正文支持；引用撑不住的断言越多，分越低。",
  "- coverage：是否回答了问题的全部要点；只答一半最多 3 分。",
  "- supported：每条引用是否真的支撑它所在的那一句；按「对得上的引用 / 全部引用」的比例给分。",
  "- readability：读完是否愿意继续读下去：结构清楚、重点醒目、不堆成长段。1 = 硬着头皮读，5 = 很愿意一路读完。",
  "- richness：内容丰富且好读：图表 / 例子 / 类比用得恰当、信息密度够又不花哨。1 = 干瘪或堆砌，5 = 丰富有趣。",
  "5 = 完全站得住 / 要点齐全 / 引用全对得上 / 很愿意读 / 很丰富；3 = 一半；1 = 基本没有。没有引用的答案 supported 记 1。",
  '输出 JSON：{"jia":{"factual":1,"coverage":1,"supported":1,"readability":1,"richness":1,"note":"…"},"yi":{"factual":1,"coverage":1,"supported":1,"readability":1,"richness":1,"note":"…"},"winner":"jia","why":"…"}',
  '其中 winner 只能是 "jia" / "yi" / "tie"；note 与 why 写简短中文理由。',
].join("\n");

function citationBlockOf(citations: readonly CitationExcerpt[]): string {
  if (citations.length === 0) {
    return "（无引用）";
  }

  return citations.map((entry) => `- ${entry.unitId}：${entry.text}`).join("\n");
}

/** 五轴盲评 prompt：材料只写甲 / 乙，不含臂名，也不喂 HTML 源码。 */
export function formatJudgeMessagesOf(
  bundle: FormatBlindBundle,
  options: { readonly includeImages?: boolean } = {},
): LlmMessage[] {
  const text = [
    `问题：${bundle.question}`,
    "",
    "【答案甲（渲染后可见文本）】",
    bundle.jia.visibleText,
    "",
    "【答案甲结构摘要】",
    structureSummaryTextOf(bundle.jia.structure),
    "",
    "【答案甲引用的段落】",
    citationBlockOf(bundle.jia.citations),
    "",
    "【答案乙（渲染后可见文本）】",
    bundle.yi.visibleText,
    "",
    "【答案乙结构摘要】",
    structureSummaryTextOf(bundle.yi.structure),
    "",
    "【答案乙引用的段落】",
    citationBlockOf(bundle.yi.citations),
    "",
    "按 system 里的五轴给两份答案打分，只输出 JSON。",
  ].join("\n");

  const images =
    options.includeImages === true
      ? [
          { label: "【答案甲渲染截图】", png: bundle.jia.screenshotPngBase64 },
          { label: "【答案乙渲染截图】", png: bundle.yi.screenshotPngBase64 },
        ].filter(
          (entry): entry is { label: string; png: string } =>
            typeof entry.png === "string" && entry.png !== "",
        )
      : [];
  const user: LlmMessage["content"] =
    images.length === 0
      ? text
      : [
          { type: "text", text },
          ...images.flatMap((entry) => [
            { type: "text" as const, text: entry.label },
            {
              type: "image_url" as const,
              image_url: { url: `data:image/png;base64,${entry.png}` },
            },
          ]),
        ];

  return [
    { role: "system", content: FORMAT_JUDGE_SYSTEM },
    { role: "user", content: user },
  ];
}

/** 写盘用的盲评材料：剥掉截图 base64（截图另存同目录 PNG），仍不含臂名。 */
export function compactBundleOf(bundle: FormatBlindBundle): FormatBlindBundle {
  const compactSide = (side: RenderedBlindSide): RenderedBlindSide => ({
    visibleText: side.visibleText,
    structure: side.structure,
    citations: side.citations,
    ...(side.screenshotFile === undefined ? {} : { screenshotFile: side.screenshotFile }),
  });

  return {
    questionId: bundle.questionId,
    round: bundle.round,
    question: bundle.question,
    jia: compactSide(bundle.jia),
    yi: compactSide(bundle.yi),
  };
}

/** 1x1 透明 PNG：只用来实测端点是否接受 `image_url` 内容块。 */
const VISION_PROBE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

/** 实测一次端点是否支持图片输入：能带 `image_url` 正常返回即支持，异常就回 false。 */
export async function probeVisionSupportOf(llm: LlmClient): Promise<boolean> {
  try {
    await llm.complete({
      messages: [
        { role: "system", content: "只输出一个 JSON 对象，不要额外解释。" },
        {
          role: "user",
          content: [
            { type: "text", text: '这是图片输入探测。只输出 JSON：{"ok":true}' },
            { type: "image_url", image_url: { url: `data:image/png;base64,${VISION_PROBE_PNG}` } },
          ],
        },
      ],
      json: true,
      requestId: "format-vision-probe",
    });

    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scoreOf(value: unknown, where: string): number {
  const score = value as number;
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    throw new Error(`${where} 缺失或不在 1–5：${JSON.stringify(value)}`);
  }

  return score;
}

function verdictSideOf(value: unknown, side: BlindSide): FormatVerdictSide {
  if (!isRecord(value)) {
    throw new Error(`${side} 不是对象`);
  }

  const scores: Record<string, number> = {};
  for (const axis of FORMAT_JUDGE_AXES) {
    scores[axis] = scoreOf(value[axis], `${side}.${axis}`);
  }

  return {
    factual: scores["factual"] as number,
    coverage: scores["coverage"] as number,
    supported: scores["supported"] as number,
    readability: scores["readability"] as number,
    richness: scores["richness"] as number,
    note: typeof value["note"] === "string" ? value["note"] : "",
  };
}

/** 五轴评委 JSON → 结论；缺轴 / 越界 / winner 认不出就抛。 */
export function parseFormatVerdict(raw: unknown): FormatJudgeVerdict {
  if (!isRecord(raw)) {
    throw new Error("评委输出不是 JSON 对象");
  }

  const winner = raw["winner"];
  if (winner !== "jia" && winner !== "yi" && winner !== "tie") {
    throw new Error(`winner 只能是 jia / yi / tie：${JSON.stringify(winner)}`);
  }

  return {
    jia: verdictSideOf(raw["jia"], "jia"),
    yi: verdictSideOf(raw["yi"], "yi"),
    winner,
    why: typeof raw["why"] === "string" ? raw["why"] : "",
  };
}

/** 盲评一次（五轴，JSON 模式）：失败折成 `verdict: null`，不中断整轮采集。 */
export async function judgeFormatPairOf(
  llm: LlmClient,
  bundle: FormatBlindBundle,
  options: { readonly includeImages?: boolean } = {},
): Promise<FormatPairJudgement> {
  try {
    const result = await llm.complete({
      messages: formatJudgeMessagesOf(bundle, options),
      json: true,
      requestId: `format-blind-${bundle.questionId}-${String(bundle.round)}`,
    });

    return {
      verdict: parseFormatVerdict(result.json),
      promptTokens: result.usage.prompt_tokens,
      completionTokens: result.usage.completion_tokens,
    };
  } catch (cause) {
    return {
      verdict: null,
      error: cause instanceof Error ? cause.message : String(cause),
      promptTokens: 0,
      completionTokens: 0,
    };
  }
}

/** 一条原子声明的核验结果：supported / unsupported / contradicted。 */
export type ClaimVerdict = "supported" | "unsupported" | "contradicted";

export interface ClaimCheck {
  readonly text: string;
  readonly unitId?: string;
  readonly verdict: ClaimVerdict;
  /** 人工复核抽样的标注（Cohen's κ 用）；没复核就没有这个键。 */
  readonly humanVerdict?: ClaimVerdict;
}

/** 一次声明核验的产出：正文声明 + 图表声明（无图时 `diagram` 为 null）。 */
export interface ClaimVerification {
  readonly claims: readonly ClaimCheck[];
  readonly diagram: readonly ClaimCheck[] | null;
}

/** 一次声明核验调用的结果（含用量与失败原因）。 */
export interface ClaimOutcome {
  readonly verification: ClaimVerification | null;
  readonly error?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

const CLAIM_SYSTEM = [
  "你是严格的引用核验员。只输出一个 JSON 对象，不要 markdown 代码围栏，不要额外解释。",
  "任务：从给出的答案里抽取原子事实声明，并逐条判断它是否被引用的段落正文支持。",
  "- 每条声明只含一个事实，用一句话写；不要抽非事实的过渡句。",
  "- verdict 只能是 supported（被引用段落支持）/ unsupported（引用段落没提或撑不住）/ contradicted（与引用段落相反）。",
  "- 声明句里写了 [unitId] 就把该 id 填进 unitId；没有引用就填 null。",
  "- 答案里的图表（容器或 HTML 的视觉块：figure / table / svg / 卡片 / 统计块等）中的每个节点或数值声明单独放进 diagram 列表，规则同上；答案没有图表时 diagram 写 null。",
  '输出 JSON：{"claims":[{"text":"…","unitId":"…或null","verdict":"supported"}],"diagram":[{"text":"…","unitId":"…或null","verdict":"supported"}]}',
].join("\n");

/** 原子声明核验 prompt：答案全文 + 引用到的段落正文。 */
export function claimMessagesOf(
  answer: string,
  citations: readonly CitationExcerpt[],
): LlmMessage[] {
  const user = [
    "【答案】",
    answer,
    "",
    "【答案引用的段落】",
    citationBlockOf(citations),
    "",
    "按 system 里的规则抽取并核验，只输出 JSON。",
  ].join("\n");

  return [
    { role: "system", content: CLAIM_SYSTEM },
    { role: "user", content: user },
  ];
}

const CLAIM_VERDICTS: readonly ClaimVerdict[] = ["supported", "unsupported", "contradicted"];

function claimListOf(value: unknown, where: string): ClaimCheck[] {
  if (!Array.isArray(value)) {
    throw new Error(`${where} 不是数组`);
  }

  return value.map((item, index) => {
    if (!isRecord(item)) {
      throw new Error(`${where}[${String(index)}] 不是对象`);
    }

    const text = item["text"];
    if (typeof text !== "string" || text.trim() === "") {
      throw new Error(`${where}[${String(index)}].text 缺失`);
    }

    const verdict = item["verdict"];
    if (!CLAIM_VERDICTS.includes(verdict as ClaimVerdict)) {
      throw new Error(`${where}[${String(index)}].verdict 非法：${JSON.stringify(verdict)}`);
    }

    const unitId = item["unitId"];
    return {
      text,
      verdict: verdict as ClaimVerdict,
      ...(typeof unitId === "string" && unitId !== "" ? { unitId } : {}),
    };
  });
}

/** 声明核验 JSON → 结构；claims 必填，diagram 缺省按 null，非法就抛。 */
export function parseClaimVerification(raw: unknown): ClaimVerification {
  if (!isRecord(raw)) {
    throw new Error("声明核验输出不是 JSON 对象");
  }

  const claims = claimListOf(raw["claims"], "claims");
  const diagramRaw = raw["diagram"];
  const diagram =
    diagramRaw === null || diagramRaw === undefined ? null : claimListOf(diagramRaw, "diagram");

  return { claims, diagram };
}

/** 声明核验：一次 JSON 调用，失败折成 `verification: null`（不抛，留给汇总）。 */
export async function verifyClaimsOf(
  llm: LlmClient,
  input: {
    readonly answer: string;
    readonly citations: readonly CitationExcerpt[];
    readonly requestId: string;
  },
): Promise<ClaimOutcome> {
  try {
    const result = await llm.complete({
      messages: claimMessagesOf(input.answer, input.citations),
      json: true,
      requestId: input.requestId,
    });

    return {
      verification: parseClaimVerification(result.json),
      promptTokens: result.usage.prompt_tokens,
      completionTokens: result.usage.completion_tokens,
    };
  } catch (cause) {
    return {
      verification: null,
      error: cause instanceof Error ? cause.message : String(cause),
      promptTokens: 0,
      completionTokens: 0,
    };
  }
}

/** `supported / 全部声明`；没有声明时无定义回 null。 */
export function claimAccuracyOf(claims: readonly ClaimCheck[]): number | null {
  if (claims.length === 0) {
    return null;
  }

  return claims.filter((claim) => claim.verdict === "supported").length / claims.length;
}

/** 图表声明准确率；无图（null）或空列表回 null（记 n/a，不混进均值）。 */
export function diagramAccuracyOf(diagram: readonly ClaimCheck[] | null): number | null {
  if (diagram === null || diagram.length === 0) {
    return null;
  }

  return diagram.filter((claim) => claim.verdict === "supported").length / diagram.length;
}
