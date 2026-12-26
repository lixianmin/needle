/**
 * OpenCode 的 System One 实现：协议与 SiliconFlow 相同，差在端点拼法、会话头与型号。
 */
import { SystemOneClient, type SystemOneClientOptions } from "./system-one.js";
/** 网关根：配置给根时由 `requestUrlOf` 补 systemone 路径。 */
export declare const OPENCODE_ENDPOINTS: readonly string[];
/** systemone 在网关上的路径。 */
export declare const OPENCODE_SYSTEMONE_PATH = "/inference/go/systemone/v1/systemone";
/** 网关要求的会话头：不带它就回 400 MissingSessionID。 */
export declare const OPENCODE_SESSION_HEADER = "x-opencode-session";
/** 缺省型号。 */
export declare const OPENCODE_MODEL = "jev-1.14";
/** 构造参数：抽象类那一份加会话 id。 */
export type OpenCodeClientOptions = SystemOneClientOptions & {
    readonly session: string;
};
/** OpenCode 的实现：拼 systemone 路径、带会话头。 */
export declare class OpenCodeClient extends SystemOneClient {
    private readonly _session;
    constructor(options: OpenCodeClientOptions);
    protected requestUrlOf(endpoint: string): string;
    protected headersOf(): Record<string, string>;
}
//# sourceMappingURL=opencode.d.ts.map