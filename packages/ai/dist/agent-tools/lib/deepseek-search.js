import { webx } from "@needle/got";
import { DEEPSEEK_KEY_ENV, DEEPSEEK_SEARCH_URL, DEFAULT_SEARCH_COUNT, FETCH_TIMEOUT_MS, MAX_SEARCH_COUNT, } from "./limits.js";
import { fail } from "./result.js";
import { truncate } from "./text.js";
export function clampCount(raw) {
    return raw === undefined
        ? DEFAULT_SEARCH_COUNT
        : Math.min(Math.max(1, Math.trunc(raw)), MAX_SEARCH_COUNT);
}
export function deepseekKey(env) {
    return (env[DEEPSEEK_KEY_ENV] ?? "").trim();
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function oneLine(value) {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}
function entryBody(item) {
    return [item.summary, item.snippet, item.content].map(oneLine).find((text) => text !== "") ?? "";
}
function toEntry(item) {
    const record = isRecord(item);
    const url = record ? oneLine(item.url) : "";
    const title = record ? oneLine(item.title) : "";
    return record && url !== ""
        ? { title: title === "" ? url : title, url, summary: entryBody(item), date: oneLine(item.date) }
        : null;
}
function searchEntries(payload) {
    if (!isRecord(payload)) {
        return fail("DeepSeek 返回的不是 JSON 对象");
    }
    const results = payload.results;
    if (!Array.isArray(results)) {
        return fail(results === undefined
            ? "DeepSeek 响应缺 results（接口形状变了，不猜）"
            : "DeepSeek 响应的 results 不是数组（接口形状变了，不猜）");
    }
    const entries = results.map(toEntry).filter((entry) => entry !== null);
    return { ok: true, entries };
}
function renderEntry(entry, index) {
    const extra = `${entry.summary === "" ? "" : `\n   摘要：${entry.summary}`}${entry.date === "" ? "" : `\n   时间：${entry.date}`}`;
    return `${index + 1}. ${entry.title}\n   ${entry.url}${extra}`;
}
function resultOf(entry) {
    return {
        title: entry.title,
        url: entry.url,
        snippet: entry.summary,
        ...(entry.date === "" ? {} : { publishedAt: entry.date }),
    };
}
/**
 * 把搜索响应裁成日志/工具可用的文本：返回结构化结果与拼接正文。
 * 不把响应正文拼进错误原因（可能是任意内容，也会把错误变噪声）。
 */
export function shapeSearch(payload, maxChars) {
    const parsed = searchEntries(payload);
    if (!parsed.ok) {
        return parsed;
    }
    const results = parsed.entries.map(resultOf);
    return parsed.entries.length === 0
        ? { ok: true, text: "无结果（DeepSeek 搜索没有返回条目）", results }
        : { ok: true, text: truncate(parsed.entries.map(renderEntry).join("\n"), maxChars), results };
}
export async function searchWeb(fetchImpl, key, query, count, maxChars, cancel) {
    // webx 在收到 signal 时不再挂自己的超时计时器：这里先合并取消与 15s 超时，两个都保留。
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const signal = cancel === undefined ? timeout : AbortSignal.any([cancel, timeout]);
    const result = await webx.post(DEEPSEEK_SEARCH_URL, {
        headers: { Authorization: `Bearer ${key}` },
        body: { query, count, need_content: true },
        retry: 0,
        timeout: FETCH_TIMEOUT_MS,
        fetch: fetchImpl,
        signal,
    });
    if (result.error !== null) {
        return fail(result.error.message);
    }
    const { data } = result.response;
    // webx 解析失败会退回原文字符串；沿用「返回的不是 JSON」这一句，不让它混成形状错误。
    if (typeof data === "string") {
        try {
            JSON.parse(data);
        }
        catch {
            return fail("DeepSeek 返回的不是 JSON");
        }
    }
    return shapeSearch(data, maxChars);
}
