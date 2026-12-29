/**
 * System One 提示词语言 A/B 的 rewrite 自包含判定样本与两侧 criteria。
 *
 * 只读实验的一部分：不改 `core/chat/rewrite.ts` 的提示词或默认判据。50 条样本按类别等量
 * 构造（各 10 条），gold 由类别决定：自包含 / 空历史 / 长输入边界为 true，时间指代 / 指代消解为 false。
 * 长输入类别同时覆盖 `LONG_INPUT_CHARS` 的两侧（≤120 与 >120）。
 */
import type { SystemOneQuestions } from "../../core/ai/providers/system-one.ts";
import { LONG_INPUT_CHARS } from "../../core/chat/rewrite.ts";

export type RewriteCategory =
  "self-contained" | "temporal" | "coreference" | "empty-history" | "long-input";

/** 两侧只改 criteria 文字：`zh` 是 `core/chat/rewrite.ts` 的中文原版，`en` 是英文直译版。 */
export type RewriteArm = "zh" | "en";

export interface ChatTurn {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface RewriteCriteria {
  readonly true: string;
  readonly false: string;
}

export interface RewriteSample {
  readonly id: string;
  readonly category: RewriteCategory;
  readonly history: readonly ChatTurn[];
  readonly question: string;
  /** 与 `core/chat/rewrite.ts::stateOf` 同形的 state 字符串。 */
  readonly state: string;
  readonly gold: boolean;
  readonly reason: string;
}

export const REWRITE_KEY = "self_contained";

/** `core/chat/rewrite.ts` 的中文 `TRUE_CRITERION` / `FALSE_CRITERION` 原文（那里未导出，这里抄一份）。 */
export const REWRITE_CRITERIA: Record<RewriteArm, RewriteCriteria> = {
  zh: {
    true:
      "这句话里没有要靠对话历史才能确定的对象，也没有「刚刚」「之前」这类时间指代，" +
      "脱离对话历史也能独立成为一个可检索的问题",
    false:
      "这句话属于下面两类之一，脱离对话历史就说不清问的是谁、问的是哪件事：" +
      "① 时间指代——用「刚刚」「刚才」「之前」「上一轮」「前面那轮」指向之前几轮说过的话；" +
      "② 指代消解——用「它」「它们」「那些」「上述」「前面提到的」「这里面」「那个说法」" +
      "指向上文出现过的人或事",
  },
  en: {
    true:
      "This sentence has no object that can only be determined from the conversation history, " +
      'and no temporal references such as "just now" or "previously"; it can stand alone as a ' +
      "searchable question even without the conversation history",
    false:
      "This sentence belongs to one of the following two categories, and without the conversation " +
      "history it is unclear who or what is being asked about: (1) temporal reference—it uses " +
      '"just now", "a moment ago", "previously", "last round", or "the previous round" to point ' +
      'to what was said in earlier rounds; (2) coreference resolution—it uses "it", "they", ' +
      '"those", "the above", "the one mentioned earlier", "in here", or "that statement" to point ' +
      "to a person or thing that appeared in the preceding context",
  },
};

const NO_HISTORY = "（没有历史。）";

/** 历史 → 提示词里的几行对话：与生产同一份中文标签。 */
function renderHistory(history: readonly ChatTurn[]): string {
  if (history.length === 0) {
    return NO_HISTORY;
  }

  return history
    .map((turn) => `${turn.role === "user" ? "用户" : "助手"}：${turn.text}`)
    .join("\n");
}

export function rewriteStateOf(history: readonly ChatTurn[]): string {
  return `对话历史（从早到晚）：\n${renderHistory(history)}`;
}

export function rewriteQuestionOf(question: string, criteria: RewriteCriteria): SystemOneQuestions {
  return {
    [REWRITE_KEY]: {
      type: "noul",
      instructions: { question },
      criteria: { true: criteria.true, false: criteria.false },
    },
  };
}

function charCount(text: string): number {
  return Array.from(text).length;
}

/** 把一句话补到指定码点长度（末尾保留句号），用来精确覆盖 120 字边界两侧。 */
export function fitLength(base: string, target: number): string {
  const body = base.endsWith("。") ? base.slice(0, -1) : base;
  const clause = "，并说明原理、适用场景、实现步骤、性能影响、边界条件和常见问题";
  let text = body;
  while (charCount(text) + 1 < target) {
    text += clause;
  }

  if (charCount(text) + 1 === target) {
    return `${text}。`;
  }

  const cut = Array.from(text)
    .slice(0, target - 1)
    .join("");
  return cut.endsWith("，") ? `${cut.slice(0, -1)}。` : `${cut}。`;
}

function turnOf(user: string, assistant: string): readonly ChatTurn[] {
  return [
    { role: "user", text: user },
    { role: "assistant", text: assistant },
  ];
}

type ShortRow = readonly [string, string, string, string];

function shortSamples(
  prefix: string,
  category: RewriteCategory,
  gold: boolean,
  reason: string,
  rows: readonly ShortRow[],
): RewriteSample[] {
  return rows.map(([question, user, assistant, extra], index) => {
    const history = category === "empty-history" ? [] : turnOf(user, assistant);
    const fullReason = extra === "" ? reason : `${reason}（${extra}）`;

    return {
      // Stryker disable next-line StringLiteral, ArithmeticOperator: id 随后在 buildRewriteSamples 末尾按全局下标统一重写，这里的 id 不可观测
      id: `${prefix}-${String(index + 1).padStart(2, "0")}`,
      category,
      history,
      question,
      state: rewriteStateOf(history),
      gold,
      reason: fullReason,
    };
  });
}

const SELF_CONTAINED_ROWS: readonly ShortRow[] = [
  ["FTS5 的 bm25 排序是怎么计算的？", "上下文窗口是什么", "窗口限制一次能放多少内容。", ""],
  ["Rust 里所有权和借用有什么区别？", "提示词怎么管", "把提示词当代码版本管理。", ""],
  ["SQLite 的 WAL 模式需要改哪些 PRAGMA？", "检索为什么要重排", "召回的候选多，排序决定前后。", ""],
  [
    "怎样把一篇 Markdown 文章切成适合检索的片段？",
    "分块大小怎么定",
    "按语义边界切，别切碎句子。",
    "",
  ],
  ["为什么向量检索要配合关键词检索？", "混合检索是什么", "同时走词面与语义两路。", ""],
  [
    "TypeScript 的 discriminated union 怎么收窄类型？",
    "类型守卫怎么写",
    "用 typeof 或 in 做窄化。",
    "",
  ],
  ["HTTP 的 ETag 和 Last-Modified 有什么不同？", "缓存头有哪些", "常见的还有 Cache-Control。", ""],
  ["怎么估算一段中文文本的 token 数量？", "上下文预算多大", "按 32000 token 估算。", ""],
  ["SQLite 全文索引的 trigram 分词适合什么语言？", "中文怎么分词", "可以用 jieba 或 trigram。", ""],
  ["数据库迁移时怎么保证旧数据能回填？", "迁移怎么做", "每版只往前加列并写清回填。", ""],
];

const TEMPORAL_ROWS: readonly ShortRow[] = [
  [
    "刚刚提到的那些方法，它们各自适合什么场景？",
    "FTS 召回和向量召回各有什么问题？",
    "FTS 怕同义词，向量怕精确型号。",
    "生产实测反例：带「刚刚提到的那些方法」",
  ],
  [
    "刚才说的那个参数，默认值是多少？",
    "systemone 超时参数怎么配？",
    "retrieval.systemone.timeout_ms 默认 5000。",
    "",
  ],
  ["之前我们讨论过哪些重试策略？", "失败后怎么重试？", "只有超时才重试，退避翻倍。", ""],
  [
    "上一轮提到的两个端点有什么区别？",
    "siliconflow 和 opencode 怎么选？",
    "一个直连厂商，一个走网关。",
    "",
  ],
  ["前面那轮说的超时阈值是多少？", "判定和重写各留多少时间？", "判定 3 秒，重写 25 秒。", ""],
  [
    "照刚才那样配，还需要改哪些文件？",
    "怎么切到 opencode？",
    "改 common.yml 的 client 并填 api_key。",
    "",
  ],
  ["之前那版实现为什么回退了？", "trigram 分词试过吗？", "试过，索引变大且查询变慢，回退了。", ""],
  [
    "刚刚那个报错是怎么解决的？",
    "缺 x-opencode-session 会报什么？",
    "网关回 400 MissingSessionID。",
    "",
  ],
  [
    "上一轮对比的两种分词器哪个更快？",
    "unicode61 和 trigram 谁快？",
    "unicode61 更快，但中文支持弱。",
    "",
  ],
  ["前面说过的回退路径现在还在用吗？", "重写失败怎么处理？", "返回原句并标 degraded。", ""],
];

const COREFERENCE_ROWS: readonly ShortRow[] = [
  [
    "咱们这里面，哪个参数最影响延迟？",
    "检索配置里参数不少。",
    "超时和候选条数都会影响。",
    "生产实测反例：带「咱们这里面」",
  ],
  ["它的默认超时时间是多少？", "SystemOneClient 有超时参数。", "缺省每请求 30 秒。", ""],
  [
    "它们两个的差别主要在哪里？",
    "FTS5 有 unicode61 和 trigram。",
    "一个按 token，一个按三字窗口。",
    "",
  ],
  ["那些候选片段是怎么排序的？", "FTS 召回了一批候选。", "按 bm25 原分排序后再评判。", ""],
  ["上述方案还有哪些风险？", "可以用本地词面兜底。", "本地兜底只能凑答案，不可靠。", ""],
  [
    "前面提到的那个接口需要鉴权吗？",
    "systemone 地址在 common.yml。",
    "请求要带 Authorization 头。",
    "",
  ],
  ["那个说法有没有数据支持？", "长输入判定只会判自包含。", "实测那段话 0.7 秒判完放过。", ""],
  ["它和缓存什么关系？", "evidence_score_note 会进 state。", "只在上一轮有分数时出现。", ""],
  ["前面提到的那个配置项要改吗？", "max_candidates 默认多少？", "默认 24，夹在 1 到 50。", ""],
  ["它们为什么没有被写进提交说明？", "评审提了两条 nit。", "都是措辞问题，没改代码。", ""],
];

const EMPTY_HISTORY_ROWS: readonly ShortRow[] = [
  ["什么是 BM25？", "", "", ""],
  ["怎么在 SQLite 里开启 WAL？", "", "", ""],
  ["Python 的 GIL 是什么？", "", "", ""],
  ["如何判断一段文本是中文还是英文？", "", "", ""],
  ["HTTP 状态码 404 和 410 有什么区别？", "", "", ""],
  ["Bun 和 Node.js 的兼容性怎么样？", "", "", ""],
  ["JSON Schema 怎么表达联合类型？", "", "", ""],
  ["git rebase 和 merge 有什么差异？", "", "", ""],
  ["编译器和解释器的主要区别是什么？", "", "", ""],
  ["如何设计一个只读的基准测试脚本？", "", "", ""],
];

const LONG_INPUT_ROWS: readonly [string, number][] = [
  ["请说明 SQLite FTS5 全文检索的索引结构与查询流程", 116],
  ["请比较 unicode61 与 trigram 两种分词器在中文检索中的表现", 118],
  ["请解释 BM25 打分公式里词频和文档长度各自起什么作用", 120],
  ["请说明 WAL 模式如何同时支持读写并发以及检查点何时触发", 121],
  ["请描述 System One 的 noul 原语如何把概率映射成证据分", 122],
  ["请解释查询改写为何要先判自包含再决定是否拆成子问题", 123],
  ["请说明证据评判的 state 为什么只放原问题与上一轮证据", 124],
  ["请对比 SQLite 与常见内存缓存在持久化和并发上的取舍", 125],
  ["请说明上下文预算不足时 System One 客户端如何切批与跳过", 119],
  ["请解释长输入为什么直接跳过自包含判定进入拆问流程", 117],
];

/** 构造全部 50 条 rewrite 样本。 */
export function buildRewriteSamples(): RewriteSample[] {
  const longSamples: RewriteSample[] = LONG_INPUT_ROWS.map(([base, target], index) => {
    const question = fitLength(base, target);
    const history = turnOf("检索配置怎么调？", "先看 timeout 和候选条数。");
    const side = charCount(question) > LONG_INPUT_CHARS ? ">120" : "≤120";

    return {
      // Stryker disable next-line StringLiteral, ArithmeticOperator: id 随后在 buildRewriteSamples 末尾按全局下标统一重写，这里的 id 不可观测
      id: `rw-${String(index + 41).padStart(2, "0")}`,
      category: "long-input",
      history,
      question,
      state: rewriteStateOf(history),
      gold: true,
      reason: `长输入边界：${String(charCount(question))} 字（${side}，LONG_INPUT_CHARS=120）`,
    };
  });

  return [
    ...shortSamples(
      // Stryker disable next-line StringLiteral: shortSamples 的 id 随后被全局下标重写，前缀不可观测
      "rw",
      "self-contained",
      true,
      "独立问句，历史不参与语义",
      SELF_CONTAINED_ROWS,
    ),
    ...shortSamples(
      // Stryker disable next-line StringLiteral: shortSamples 的 id 随后被全局下标重写，前缀不可观测
      "rw",
      "temporal",
      false,
      "时间指代，需靠历史确定所指",
      TEMPORAL_ROWS,
    ),
    ...shortSamples(
      // Stryker disable next-line StringLiteral: shortSamples 的 id 随后被全局下标重写，前缀不可观测
      "rw",
      "coreference",
      false,
      "指代消解，需靠历史确定对象",
      COREFERENCE_ROWS,
    ),
    ...shortSamples(
      // Stryker disable next-line StringLiteral: shortSamples 的 id 随后被全局下标重写，前缀不可观测
      "rw",
      "empty-history",
      true,
      "空历史，无可解的指代",
      EMPTY_HISTORY_ROWS,
    ),
    ...longSamples,
  ].map((sample, index) => ({ ...sample, id: `rw-${String(index + 1).padStart(2, "0")}` }));
}

/** 校验样本数量、gold 与类别约束；返回错误清单（空数组表示通过）。 */
export function validateRewriteSamples(samples: readonly RewriteSample[]): string[] {
  const errors: string[] = [];
  const counts = new Map<RewriteCategory, number>();
  const ids = new Set<string>();
  for (const sample of samples) {
    if (ids.has(sample.id)) {
      errors.push(`重复 id：${sample.id}`);
    }

    ids.add(sample.id);
    counts.set(sample.category, (counts.get(sample.category) ?? 0) + 1);
    const expectGold = sample.category !== "temporal" && sample.category !== "coreference";
    if (sample.gold !== expectGold) {
      errors.push(`${sample.id} 的 gold 与类别 ${sample.category} 不符`);
    }

    if (sample.question.trim() === "" || sample.reason.trim() === "") {
      errors.push(`${sample.id} 缺问题或构造理由`);
    }

    if (sample.state !== rewriteStateOf(sample.history)) {
      errors.push(`${sample.id} 的 state 与 history 不一致`);
    }

    if (sample.category === "empty-history" && sample.history.length !== 0) {
      errors.push(`${sample.id} 标为空历史但 history 非空`);
    }

    if (sample.category !== "empty-history" && sample.history.length === 0) {
      errors.push(`${sample.id} 缺历史`);
    }
  }

  if (samples.length !== 50) {
    errors.push(`rewrite 样本应为 50 条，实际 ${String(samples.length)}`);
  }

  for (const category of [
    "self-contained",
    "temporal",
    "coreference",
    "empty-history",
    "long-input",
  ] as const) {
    if (counts.get(category) !== 10) {
      errors.push(`rewrite 类别 ${category} 应为 10 条，实际 ${String(counts.get(category) ?? 0)}`);
    }
  }

  const questions = samples.map((sample) => sample.question).join("\n");
  for (const phrase of ["刚刚提到的那些方法", "咱们这里面"]) {
    if (!questions.includes(phrase)) {
      errors.push(`样本未覆盖生产反例：${phrase}`);
    }
  }

  const lengths = samples
    .filter((sample) => sample.category === "long-input")
    .map((sample) => charCount(sample.question));
  if (!lengths.some((length) => length <= LONG_INPUT_CHARS)) {
    errors.push("长输入边界未覆盖 ≤120 字一侧");
  }

  if (!lengths.some((length) => length > LONG_INPUT_CHARS)) {
    errors.push("长输入边界未覆盖 >120 字一侧");
  }

  return errors;
}
