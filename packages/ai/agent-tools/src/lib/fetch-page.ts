import { type FetchShape, contentKind, htmlToText, shapeFetch } from "./fetch-html.js";
import {
  DEFAULT_MAX_CHARS,
  FETCH_TIMEOUT_MS,
  type Failure,
  MAX_MAX_CHARS,
  MAX_RESPONSE_BYTES,
  fail,
  nextHop,
  sourceMark,
  urlCheck,
} from "./fetch-url.js";
export type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;
export type FetchReceipt =
  | {
      readonly ok: true;
      readonly text: string;
      readonly url: string;
      readonly status: number;
      readonly bytes: number;
      readonly local: boolean;
    }
  | Failure;
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requestSignal(cancel: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  return cancel === undefined ? timeout : AbortSignal.any([cancel, timeout]);
}

export async function requestOnce(
  fetchImpl: FetchImpl,
  url: string,
  init: RequestInit,
  cancel: AbortSignal | undefined,
): Promise<{ readonly ok: true; readonly response: Response } | Failure> {
  try {
    const response = await fetchImpl(url, {
      ...init,
      redirect: "manual",
      signal: requestSignal(cancel),
    });
    return { ok: true, response };
  } catch (error) {
    return fail(`请求失败：${describeError(error)}`);
  }
}

/** 读响应体：超过 MAX_RESPONSE_BYTES 立即取消并拒整份读取；3xx 的 body 不读也要显式 cancel。 */
export async function readBodyCapped(
  response: Response,
): Promise<{ readonly ok: true; readonly bytes: Uint8Array } | Failure> {
  if (response.body === null) {
    return { ok: true, bytes: new Uint8Array(0) };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      total += value.length;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        return fail(`响应超过 ${MAX_RESPONSE_BYTES} 字节上限（已读 ${total} 字节），拒绝整份读取`);
      }

      chunks.push(value);
    }
  } catch (error) {
    return fail(`读取响应失败：${describeError(error)}`);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }

  return { ok: true, bytes };
}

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
