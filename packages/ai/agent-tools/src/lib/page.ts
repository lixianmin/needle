import { type FetchShape, contentKind, htmlToText, shapeFetch } from "./html.js";
import { type FetchImpl, type FetchReceipt, readBodyCapped, requestOnce } from "./http.js";
import { DEFAULT_MAX_CHARS, MAX_MAX_CHARS } from "./limits.js";
import { fail } from "./result.js";
import { nextHop, sourceMark, urlCheck } from "./url.js";

async function readReceipt(
  response: Response,
  url: string,
  maxChars: number,
  mark: string,
): Promise<FetchReceipt> {
  const contentType = response.headers.get("content-type") ?? "";
  const kind = contentKind(contentType);
  if (kind === "unsupported") {
    return fail(
      `不支持的内容类型：${contentType === "" ? "（响应没带 content-type）" : contentType}`,
    );
  }

  const capped = await readBodyCapped(response);
  if (!capped.ok) {
    return capped;
  }

  const decoded = new TextDecoder().decode(capped.bytes);
  const body = kind === "html" ? htmlToText(decoded) : decoded;
  const shape: FetchShape = {
    url,
    status: response.status,
    contentType,
    bytes: capped.bytes.length,
    body,
    maxChars,
    sourceMark: mark,
  };
  return {
    ok: true,
    text: shapeFetch(shape),
    url,
    status: response.status,
    bytes: capped.bytes.length,
    local: mark !== "",
  };
}

function hopMark(url: string): string {
  return sourceMark(new URL(url).hostname);
}

/**
 * 抓一个 URL：手动跟跳（每跳校验），返回文本回执。
 * 来源标记取任一跳命中即标记（保守口径）；3xx 不读正文但流必须取消。
 */
export async function fetchPage(
  fetchImpl: FetchImpl,
  rawUrl: string,
  maxChars: number,
  cancel?: AbortSignal,
): Promise<FetchReceipt> {
  const start = urlCheck(rawUrl);
  if (!start.ok) {
    return start;
  }

  let current = start.url;
  let mark = hopMark(current);
  for (let followed = 0; ; followed += 1) {
    const requested = await requestOnce(fetchImpl, current, {}, cancel);
    if (!requested.ok) {
      return requested;
    }

    const hop = nextHop(
      current,
      requested.response.status,
      requested.response.headers.get("location"),
      followed,
    );
    if (hop.kind === "fail") {
      return fail(hop.reason);
    }

    if (hop.kind === "final") {
      return await readReceipt(requested.response, current, maxChars, mark);
    }

    await requested.response.body?.cancel();
    current = hop.url;
    mark = mark === "" ? hopMark(current) : mark;
  }
}

/** 入参的 maxChars 夹在 [1, MAX_MAX_CHARS]；未给用 DEFAULT_MAX_CHARS。 */
export function clampMaxChars(raw: number | undefined): number {
  return raw === undefined
    ? DEFAULT_MAX_CHARS
    : Math.min(Math.max(1, Math.trunc(raw)), MAX_MAX_CHARS);
}
