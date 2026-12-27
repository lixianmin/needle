/**
 * jev 分类模型的 pi-ai 薄集成：只装配 provider 与模型，不承载 SAG 业务逻辑。
 */
import {
  createModels,
  createProvider,
  envApiKeyAuth,
  type ClassifierApi,
  type ClassifierModel,
  type Models,
  type MutableModels,
  type Provider,
} from "@earendil-works/pi-ai";
import { typesafeSystemOneApi } from "@earendil-works/pi-ai/api/typesafe-system-one.lazy";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";

/** OpenCode Go 在 pi-ai 里的 provider id。 */
export const OPENCODE_PROVIDER_ID = "opencode-go";

/** SiliconFlow 自定义 provider 的 id。 */
export const SILICONFLOW_PROVIDER_ID = "siliconflow";

/** OpenCode Go 的缺省 jev 分类型号。 */
export const OPENCODE_JEV_MODEL = "jev-1.14";

/** SiliconFlow 的缺省 jev 分类型号。 */
export const SILICONFLOW_JEV_MODEL = "Kev-4b";

/** SiliconFlow 网关根：System One transport 会拼 `/systemone`。 */
const SILICONFLOW_BASE_URL = "https://api.siliconflow.cn/v1";

/** SiliconFlow 分类模型的上下文窗口。 */
const SILICONFLOW_CONTEXT_WINDOW = 32_000;

/** jev 厂商种类。 */
export type JevProviderKind = "siliconflow" | "opencode";

/** 配置值 → 厂商种类：只认 `opencode`，其余都按 `siliconflow`。 */
export function jevKindOf(value: string): JevProviderKind {
  return value.trim().toLowerCase() === "opencode" ? "opencode" : "siliconflow";
}

/** SiliconFlow provider：id `siliconflow`，classifier `Kev-4b` 走 System One 协议。 */
export function createSiliconflowJevProvider(): Provider {
  const model: ClassifierModel<"typesafe-system-one"> = {
    type: "classifier",
    id: SILICONFLOW_JEV_MODEL,
    name: SILICONFLOW_JEV_MODEL,
    api: "typesafe-system-one",
    provider: SILICONFLOW_PROVIDER_ID,
    baseUrl: SILICONFLOW_BASE_URL,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: SILICONFLOW_CONTEXT_WINDOW,
  };

  return createProvider({
    id: SILICONFLOW_PROVIDER_ID,
    name: "SiliconFlow",
    auth: { apiKey: envApiKeyAuth("SiliconFlow API key", ["SILICONFLOW_API_KEY"]) },
    models: [model],
    classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
  });
}

/** 构造装载了 OpenCode Go 与 SiliconFlow 的 pi-ai Models 集合。 */
export function createJevModels(): MutableModels {
  const models = createModels();
  models.setProvider(opencodeGoProvider());
  models.setProvider(createSiliconflowJevProvider());

  return models;
}

/** 按厂商种类取 jev classifier 模型。 */
export function jevModelOf(models: Models, kind: JevProviderKind): ClassifierModel<ClassifierApi> {
  const providerId = kind === "opencode" ? OPENCODE_PROVIDER_ID : SILICONFLOW_PROVIDER_ID;
  const modelId = kind === "opencode" ? OPENCODE_JEV_MODEL : SILICONFLOW_JEV_MODEL;
  const model = models.getModelOfType("classifier", providerId, modelId);
  if (model === undefined) {
    throw new Error(`jev 模型不存在：${providerId}/${modelId}`);
  }

  return model;
}
