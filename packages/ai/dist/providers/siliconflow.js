/**
 * SiliconFlow 的 System One 实现：端点就是配置里那一串完整地址，请求头只有 Bearer。
 */
import { SystemOneClient } from "./system-one.js";
export { DEFAULT_CONTEXT_TOKENS, DEFAULT_MODEL, DEFAULT_RETRIES, DEFAULT_TIMEOUT_MS, } from "./system-one.js";
/** 内置端点数组：首个是 SiliconFlow systemone。 */
export const SYSTEMONE_ENDPOINTS = ["https://api.siliconflow.cn/v1/systemone"];
/** SiliconFlow 的实现：端点原样用，不额外带头。 */
export class SiliconflowClient extends SystemOneClient {
    constructor(options) {
        super({ ...options, endpoints: options.endpoints ?? SYSTEMONE_ENDPOINTS });
    }
    requestUrlOf(endpoint) {
        return endpoint;
    }
    headersOf() {
        return { Authorization: `Bearer ${this.apiKey}` };
    }
}
