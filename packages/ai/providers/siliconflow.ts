/**
 * SiliconFlow 的 System One 实现：端点就是配置里那一串完整地址，请求头只有 Bearer。
 */
import { SystemOneClient, type SystemOneClientOptions } from "./system-one.js";

export {
  type ChoiceAnswer,
  DEFAULT_CONTEXT_TOKENS,
  DEFAULT_MODEL,
  DEFAULT_RETRIES,
  DEFAULT_TIMEOUT_MS,
  type NoulAnswer,
  type ScoreAnswer,
  type SystemOneQuestion,
  type SystemOneQuestions,
  type SystemOneRequestOptions,
} from "./system-one.js";

/** 内置端点数组：首个是 SiliconFlow systemone。 */
export const SYSTEMONE_ENDPOINTS: readonly string[] = ["https://api.siliconflow.cn/v1/systemone"];

export type SiliconflowClientOptions = SystemOneClientOptions;

/** SiliconFlow 的实现：端点原样用，不额外带头。 */
export class SiliconflowClient extends SystemOneClient {
  public constructor(options: SiliconflowClientOptions) {
    super({ ...options, endpoints: options.endpoints ?? SYSTEMONE_ENDPOINTS });
  }

  protected requestUrlOf(endpoint: string): string {
    return endpoint;
  }

  protected headersOf(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiKey}` };
  }
}
