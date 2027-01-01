/**
 * jev 分类模型的 pi-ai 薄集成：只装配 provider 与模型，不承载 SAG 业务逻辑。
 */
import {
  type ClassifierApi,
  type ClassifierModel,
  createModels,
  createProvider,
  envApiKeyAuth,
  type Models,
  type MutableModels,
  type Provider,
} from "@earendil-works/pi-ai";
import { typesafeSystemOneApi } from "@earendil-works/pi-ai/api/typesafe-system-one.lazy";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";

/** jev 厂商种类。 */
export type JevProviderKind = "siliconflow" | "opencode" | "tiny";

/** 配置值 → 厂商种类：认 `opencode` 与 `tiny`，其余都按 `siliconflow`。 */
export function jevKindOf(value: string): JevProviderKind {
  const kind = value.trim().toLowerCase();
  if (kind === "opencode") {
    return "opencode";
  }

  return kind === "tiny" ? "tiny" : "siliconflow";
}

/** SiliconFlow provider：id `siliconflow`，classifier `Kev-4b` 走 System One 协议。 */
export function createSiliconflowJevProvider(): Provider {
  const providerId = "siliconflow";
  const modelId = "Kev-4b";
  // SiliconFlow 网关根：System One transport 会拼 `/systemone`。
  const baseUrl = "https://api.siliconflow.cn/v1";
  // SiliconFlow 分类模型的上下文窗口。
  const contextWindow = 32_000;
  const model: ClassifierModel<"typesafe-system-one"> = {
    type: "classifier",
    id: modelId,
    name: modelId,
    api: "typesafe-system-one",
    provider: providerId,
    baseUrl,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
  };

  return createProvider({
    id: providerId,
    name: "SiliconFlow",
    auth: { apiKey: envApiKeyAuth("SiliconFlow API key", ["SILICONFLOW_API_KEY"]) },
    models: [model],
    classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
  });
}

/** Tiny provider：id `tiny`，classifier `tiny-decision-1.1b` 走本机 System One 协议。 */
export function createTinyJevProvider(): Provider {
  const providerId = "tiny";
  const modelId = "tiny-decision-1.1b";
  // 本机 System One 根：System One transport 会拼 `/systemone`。
  const baseUrl = "http://127.0.0.1:5008/v1";
  // Tiny 分类模型的上下文窗口。
  const contextWindow = 32_768;
  const model: ClassifierModel<"typesafe-system-one"> = {
    type: "classifier",
    id: modelId,
    name: modelId,
    api: "typesafe-system-one",
    provider: providerId,
    baseUrl,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
  };

  return createProvider({
    id: providerId,
    name: "Tiny",
    // 本机服务不查 Authorization；JevClassifier 仍要求非空 apiKey，占位串即可。
    auth: { apiKey: envApiKeyAuth("Tiny API key", ["TINY_API_KEY"]) },
    models: [model],
    classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
  });
}

/** 构造装载了 OpenCode Go、SiliconFlow 与 Tiny 的 pi-ai Models 集合。 */
export function createJevModels(): MutableModels {
  const models = createModels();
  models.setProvider(opencodeGoProvider());
  models.setProvider(createSiliconflowJevProvider());
  models.setProvider(createTinyJevProvider());

  return models;
}

/** 按厂商种类取 jev classifier 模型。 */
export function jevModelOf(models: Models, kind: JevProviderKind): ClassifierModel<ClassifierApi> {
  const { providerId, modelId } = {
    opencode: { providerId: "opencode-go", modelId: "jev-1.16" },
    siliconflow: { providerId: "siliconflow", modelId: "Kev-4b" },
    tiny: { providerId: "tiny", modelId: "tiny-decision-1.1b" },
  }[kind];
  const model = models.getModelOfType("classifier", providerId, modelId);
  if (model === undefined) {
    throw new Error(`jev 模型不存在：${providerId}/${modelId}`);
  }

  return model;
}
