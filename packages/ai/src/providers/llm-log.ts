/**
 * 外置日志文件：`logs/llm/<requestId>/` 下的一次调用产物。
 *
 * 主日志只留字节数与前 16 位 sha256；要复现就按 requestId 找目录、按 sha 认文件。
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** 外置日志的根目录（工作目录下的 `logs/llm`）。 */
export const LLM_LOG_ROOT = "logs/llm";

/** 保留 7 天：与主日志 `keep_days` 同口径。 */
export const LLM_LOG_KEEP_DAYS = 7;

/** 摘要里保留的 sha256 位数：16 位十六进制 = 64 bit。 */
const SHA_DIGITS = 16;

/** 一份外置内容：字节数、sha256 前 {@link SHA_DIGITS} 位，以及文件到底写成了没有。 */
export interface StoredFile {
  readonly bytes: number;
  readonly sha256: string;
  readonly ok: boolean;
}

/** 把外置内容写进 `logs/llm/<requestId>/`。 */
export class LlmLogStore {
  private readonly _root: string;

  public constructor(root: string = LLM_LOG_ROOT) {
    this._root = root;
  }

  public write(requestId: string, name: string, text: string): StoredFile {
    const bytes = new TextEncoder().encode(text);
    const stored = { bytes: bytes.length, sha256: sha256Of(bytes) };
    try {
      const dir = join(this._root, requestId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), bytes);
    } catch {
      return { ...stored, ok: false };
    }

    return { ...stored, ok: true };
  }
}

function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, SHA_DIGITS);
}
