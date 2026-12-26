/**
 * OpenCode 的 System One 实现：协议与 SiliconFlow 相同，差在端点拼法、会话头与型号。
 */
import { SystemOneClient, type SystemOneClientOptions } from "./system-one.js";

/** 网关根：配置给根时由 `requestUrlOf` 补 systemone 路径。 */
export const OPENCODE_ENDPOINTS: readonly string[] = ["https://opencode.ai"];

/** systemone 在网关上的路径。 */
export const OPENCODE_SYSTEMONE_PATH = "/inference/go/systemone/v1/systemone";

/** 网关要求的会话头：不带它就回 400 MissingSessionID。 */
export const OPENCODE_SESSION_HEADER = "x-opencode-session";

/** 缺省型号。 */
export const OPENCODE_MODEL = "jev-1.14";

/** 构造参数：抽象类那一份加会话 id。 */
export type OpenCodeClientOptions = SystemOneClientOptions & {
  readonly session: string;
};

/** OpenCode 的实现：拼 systemone 路径、带会话头。 */
export class OpenCodeClient extends SystemOneClient {
  private readonly _session: string;

  public constructor(options: OpenCodeClientOptions) {
    const session = options.session.trim();
    if (session === "") {
      throw new Error("缺少 opencode 会话 id：x-opencode-session 由装配层传入");
    }

    super({
      ...options,
      endpoints: options.endpoints ?? OPENCODE_ENDPOINTS,
      model: options.model ?? OPENCODE_MODEL,
    });
    this._session = session;
  }

  protected requestUrlOf(endpoint: string): string {
    const base = endpoint.endsWith("/") ? endpoint.slice(0, -1) : endpoint;

    return base.endsWith(OPENCODE_SYSTEMONE_PATH) ? base : `${base}${OPENCODE_SYSTEMONE_PATH}`;
  }

  protected headersOf(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      [OPENCODE_SESSION_HEADER]: this._session,
    };
  }
}
