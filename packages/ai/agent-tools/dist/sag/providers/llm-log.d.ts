/** 外置日志的根目录（工作目录下的 `logs/llm`）。 */
export declare const LLM_LOG_ROOT = "logs/llm";
/** 保留 7 天：与主日志 `keep_days` 同口径。 */
export declare const LLM_LOG_KEEP_DAYS = 7;
/** 一份外置内容：字节数、sha256 前 {@link SHA_DIGITS} 位，以及文件到底写成了没有。 */
export interface StoredFile {
    readonly bytes: number;
    readonly sha256: string;
    readonly ok: boolean;
}
/** 把外置内容写进 `logs/llm/<requestId>/`。 */
export declare class LlmLogStore {
    private readonly _root;
    constructor(root?: string);
    write(requestId: string, name: string, text: string): StoredFile;
}
//# sourceMappingURL=llm-log.d.ts.map