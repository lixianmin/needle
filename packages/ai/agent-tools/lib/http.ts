import { FETCH_TIMEOUT_MS, MAX_RESPONSE_BYTES } from "./limits.js";
import { type Failure, fail } from "./result.js";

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
