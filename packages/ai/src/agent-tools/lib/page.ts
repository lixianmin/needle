import { webx } from "@needle/got";

import { contentKind, type FetchShape, htmlToText, shapeFetch } from "./html.js";
import {
  DEFAULT_MAX_CHARS,
  FETCH_TIMEOUT_MS,
  MAX_MAX_CHARS,
  MAX_RESPONSE_BYTES,
} from "./limits.js";
import { fail, type Failure } from "./result.js";
import { sourceMark, urlCheck } from "./url.js";

export type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;
export type FetchReceipt =
  | {
      readonly ok: true;
      readonly text: string;
      readonly url: string;
      readonly status: number;
      readonly bytes: number;
      readonly contentType: string;
      readonly local: boolean;
    }
  | Failure;

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 按流读 body：最多保留 MAX_RESPONSE_BYTES 字节，到上限立即取消剩余流并保留已读部分。
 * 不整份拒读；`capped` 标记是否触到上限（回执首行据此注明后续未读）。
 */
async function readBody(
  body: ReadableStream<Uint8Array> | null,
): Promise<{ readonly ok: true; readonly bytes: Uint8Array; readonly capped: boolean } | Failure> {
  if (body === null) {
    return { ok: true, bytes: new Uint8Array(0), capped: false };
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let capped = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      const remaining = MAX_RESPONSE_BYTES - total;
      if (value.length >= remaining) {
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }

        capped = true;
        await reader.cancel();
        break;
      }

      chunks.push(value);
      total += value.length;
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

  return { ok: true, bytes, capped };
}

/**
 * 抓一个 URL：首跳过 `urlCheck`，重定向交给 fetch 自动跟跳，返回文本回执。
 * 来源标记与最终 URL 取 `response.url`；响应体流式读取最多 5 MiB。
 */
export async function fetchPage(
  fetchImpl: FetchImpl,
  rawUrl: string,
  maxChars: number,
  cancel?: AbortSignal,
  raw?: boolean,
): Promise<FetchReceipt> {
  const start = urlCheck(rawUrl);
  if (!start.ok) {
    return start;
  }

  // webx 在收到 signal 时不再挂自己的超时计时器：这里先合并取消与 15s 超时，两个都保留。
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const signal = cancel === undefined ? timeout : AbortSignal.any([cancel, timeout]);

  const result = await webx.stream(start.url, {
    method: "GET",
    retry: 0,
    fetch: fetchImpl as typeof fetch,
    signal,
  });
  if (result.error !== null) {
    return fail(result.error.message);
  }

  const response = result.response;
  const url = response.url;
  const mark = sourceMark(new URL(url).hostname);
  const contentType = response.headers.get("content-type") ?? "";
  const kind = contentKind(contentType);
  if (kind === "unsupported") {
    await response.body?.cancel();
    return fail(
      `不支持的内容类型：${contentType === "" ? "（响应没带 content-type）" : contentType}`,
    );
  }

  const read = await readBody(response.body);
  if (!read.ok) {
    return read;
  }

  const decoded = new TextDecoder().decode(read.bytes);
  const body = kind === "html" && raw !== true ? htmlToText(decoded) : decoded;
  const shape: FetchShape = {
    url,
    status: response.status,
    contentType,
    bytes: read.bytes.length,
    body,
    maxChars,
    sourceMark: mark,
    capped: read.capped,
  };
  return {
    ok: true,
    text: shapeFetch(shape),
    url,
    status: response.status,
    bytes: read.bytes.length,
    contentType,
    local: mark !== "",
  };
}

/** 入参的 maxChars 夹在 [1, MAX_MAX_CHARS]；未给用 DEFAULT_MAX_CHARS。 */
export function clampMaxChars(raw: number | undefined): number {
  return raw === undefined
    ? DEFAULT_MAX_CHARS
    : Math.min(Math.max(1, Math.trunc(raw)), MAX_MAX_CHARS);
}
