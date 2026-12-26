/**
 * SiliconFlow 的 System One 实现：端点就是配置里那一串完整地址，请求头只有 Bearer。
 */
import { SystemOneClient, type SystemOneClientOptions } from "./system-one.js";
export { type ChoiceAnswer, DEFAULT_CONTEXT_TOKENS, DEFAULT_MODEL, DEFAULT_RETRIES, DEFAULT_TIMEOUT_MS, type NoulAnswer, type ScoreAnswer, type SystemOneQuestion, type SystemOneQuestions, type SystemOneRequestOptions, } from "./system-one.js";
/** 内置端点数组：首个是 SiliconFlow systemone。 */
export declare const SYSTEMONE_ENDPOINTS: readonly string[];
export type SiliconflowClientOptions = SystemOneClientOptions;
/** SiliconFlow 的实现：端点原样用，不额外带头。 */
export declare class SiliconflowClient extends SystemOneClient {
    constructor(options: SiliconflowClientOptions);
    protected requestUrlOf(endpoint: string): string;
    protected headersOf(): Record<string, string>;
}
//# sourceMappingURL=siliconflow.d.ts.map