/**
 * shallow-2 的下一跳查询改写：首轮 top-10 证据 + 用户原问题 → 一条下一跳 query。
 *
 * 任何异常 / 非法输出 / 超长都回退原问题，绝不让改写阻塞检索。
 */
import pTimeout from "p-timeout";
/** 固定改写参数。 */
export const REWRITE_MAX_QUERY_CHARS = 200;
export const REWRITE_EVIDENCE_LIMIT = 10;
export const REWRITE_EVIDENCE_TEXT_CHARS = 512;
export const REWRITE_MAX_TOKENS = 256;
export const REWRITE_TIMEOUT_MS = 30_000;
export const REWRITE_PROMPT_VERSION = "shallow2-rewrite-v1";
/** 固定的系统提示词。 */
export const REWRITE_SYSTEM_PROMPT = "你是检索查询改写器。根据原始问题和第一轮检索到的证据片段，判断证据是否已经完整回答原始问题。" +
    '如果证据已经完整回答问题：输出 {"query": ""}。' +
    "如果证据不完整：做指代消解，并从证据的标题、小标题和正文里提取桥接实体或关键术语（可做同义或跨语言改写），" +
    "把原始问题改写成一条适合下一跳检索的查询。" +
    '只输出一个 JSON 对象，格式为 {"query": "..."}；query 不超过 200 个字符，不要输出多条，不要解释。';
export class RewriteLlm {
    _model;
    _complete;
    constructor(options) {
        this._model = options.model;
        this._complete = options.complete;
    }
    get model() {
        return this._model;
    }
    complete(request) {
        return this._complete(request);
    }
}
/** 与评测同口径的加权 token 估算：ASCII 记 1/4，非 ASCII 记 1。 */
export function weightedTokenCount(text) {
    let total = 0;
    for (const char of text) {
        const codePoint = char.codePointAt(0) ?? 0;
        total += codePoint <= 0x7f ? 0.25 : 1;
    }
    return Math.ceil(total);
}
/** 证据列表 → 改写提示词正文：score / title / heading / text（截断 512 字）。 */
export function rewriteUserMessageOf(question, evidence) {
    const lines = evidence.slice(0, REWRITE_EVIDENCE_LIMIT).map((candidate, index) => {
        const text = candidate.content.slice(0, REWRITE_EVIDENCE_TEXT_CHARS);
        return `[${String(index + 1)}] score=${candidate.score.toFixed(3)} title=${candidate.title} heading=${candidate.heading}\ntext: ${text}`;
    });
    const evidenceText = lines.length === 0 ? "（第一轮没有召回证据。）" : lines.join("\n\n");
    return `原始问题：\n${question}\n\n第一轮证据（按 judge 分数从高到低）：\n${evidenceText}`;
}
const QUOTE_PAIRS = [
    ['"', '"'],
    ["'", "'"],
    ["“", "”"],
    ["「", "」"],
    ["『", "』"],
];
function normalizeQuery(raw) {
    const singleLine = raw.replace(/\s+/gu, " ").trim();
    for (const [open, close] of QUOTE_PAIRS) {
        if (singleLine.length > open.length + close.length) {
            if (singleLine.startsWith(open) && singleLine.endsWith(close)) {
                return singleLine.slice(open.length, singleLine.length - close.length).trim();
            }
        }
    }
    return singleLine;
}
/** 固定解析口径：JSON 对象 {"query": string}；空串 / 超 200 字 / 形状不对都算非法。 */
export function parseRewriteQuery(json) {
    if (typeof json !== "object" || json === null || Array.isArray(json)) {
        return null;
    }
    const raw = json["query"];
    if (typeof raw !== "string") {
        return null;
    }
    const query = normalizeQuery(raw);
    if (query === "" || Array.from(query).length > REWRITE_MAX_QUERY_CHARS) {
        return null;
    }
    return query;
}
function messageOf(cause) {
    return cause instanceof Error ? cause.message : String(cause);
}
/**
 * 调聊天模型生成下一跳 query。缺 key / 超时 / 非法输出 / 抛错都回退原问题；
 * 不抛出，调用方拿到结果后继续第二轮检索。
 */
export async function rewriteQueryFromLlm(llm, question, evidence, options = {}) {
    const startedAt = performance.now();
    if (llm === null) {
        return {
            query: question,
            fallback: true,
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            durationMs: Math.round(performance.now() - startedAt),
            error: "没有配置改写 LLM",
        };
    }
    const user = rewriteUserMessageOf(question, evidence);
    const inputText = `${REWRITE_SYSTEM_PROMPT}\n${user}`;
    const timeoutMs = Math.max(1, options.timeoutMs ?? REWRITE_TIMEOUT_MS);
    try {
        const result = await pTimeout(llm.complete({
            messages: [
                { role: "system", content: REWRITE_SYSTEM_PROMPT },
                { role: "user", content: user },
            ],
            maxTokens: REWRITE_MAX_TOKENS,
            temperature: 0,
            thinking: "disabled",
            json: true,
            signal: AbortSignal.timeout(timeoutMs),
            ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
        }), { milliseconds: timeoutMs, message: new Error(`改写超时：${String(timeoutMs)}ms`) });
        const usage = result.usage;
        const estimated = usage.estimated === true || (usage.prompt_tokens === 0 && usage.completion_tokens === 0);
        const inputTokens = estimated ? weightedTokenCount(inputText) : usage.prompt_tokens;
        const outputTokens = estimated
            ? weightedTokenCount(JSON.stringify(result.json))
            : usage.completion_tokens;
        const durationMs = Math.round(performance.now() - startedAt);
        const query = parseRewriteQuery(result.json);
        if (query === null) {
            return {
                query: question,
                fallback: true,
                calls: 1,
                inputTokens,
                outputTokens,
                durationMs,
                error: "改写输出为空或非法",
            };
        }
        return {
            query,
            fallback: false,
            calls: 1,
            inputTokens,
            outputTokens,
            durationMs,
        };
    }
    catch (cause) {
        return {
            query: question,
            fallback: true,
            calls: 1,
            inputTokens: weightedTokenCount(inputText),
            outputTokens: 0,
            durationMs: Math.round(performance.now() - startedAt),
            error: messageOf(cause),
        };
    }
}
