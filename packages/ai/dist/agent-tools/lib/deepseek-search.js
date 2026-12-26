import { readBodyCapped, requestOnce } from "./http.js";
import { DEEPSEEK_KEY_ENV, DEEPSEEK_SEARCH_URL, DEFAULT_SEARCH_COUNT, MAX_SEARCH_COUNT, } from "./limits.js";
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
/** DeepSeek 搜索接口的请求：POST JSON，带 Bearer key 与 need_content。 */
export function searchRequest(key, query, count) {
    return {
        url: DEEPSEEK_SEARCH_URL,
        init: {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
            body: JSON.stringify({ query, count, need_content: true }),
        },
    };
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function oneLine(value) {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}
function errorMessage(payload) {
    const message = isRecord(payload) && isRecord(payload.error) ? oneLine(payload.error.message) : "";
    return message === "" ? "（无说明）" : message;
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
    // 读失败就放手：不 cancel 的话重试期间旧响应的 reader 一直占着这条流。
    const request = searchRequest(key, query, count);
    const fetched = await requestOnce(fetchImpl, request.url, request.init, cancel);
    if (!fetched.ok) {
        return fetched;
    }
    const capped = await readBodyCapped(fetched.response);
    if (!capped.ok) {
        return capped;
    }
    let payload;
    try {
        payload = JSON.parse(new TextDecoder().decode(capped.bytes));
    }
    catch {
        return fetched.response.ok
            ? fail("DeepSeek 返回的不是 JSON")
            : fail(`DeepSeek 搜索返回 HTTP ${String(fetched.response.status)}（响应不是 JSON）`);
    }
    if (!fetched.response.ok) {
        return fail(`DeepSeek 搜索返回 HTTP ${String(fetched.response.status)}：${errorMessage(payload)}`);
    }
    return shapeSearch(payload, maxChars);
}
