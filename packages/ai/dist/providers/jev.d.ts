/**
 * jev 分类模型的 pi-ai 薄集成：只装配 provider 与模型，不承载 SAG 业务逻辑。
 */
import { type ClassifierApi, type ClassifierModel, type Models, type MutableModels, type Provider } from "@earendil-works/pi-ai";
/** OpenCode Go 在 pi-ai 里的 provider id。 */
export declare const OPENCODE_PROVIDER_ID = "opencode-go";
/** SiliconFlow 自定义 provider 的 id。 */
export declare const SILICONFLOW_PROVIDER_ID = "siliconflow";
/** OpenCode Go 的缺省 jev 分类型号。 */
export declare const OPENCODE_JEV_MODEL = "jev-1.14";
/** SiliconFlow 的缺省 jev 分类型号。 */
export declare const SILICONFLOW_JEV_MODEL = "Kev-4b";
/** jev 厂商种类。 */
export type JevProviderKind = "siliconflow" | "opencode";
/** 配置值 → 厂商种类：只认 `opencode`，其余都按 `siliconflow`。 */
export declare function jevKindOf(value: string): JevProviderKind;
/** SiliconFlow provider：id `siliconflow`，classifier `Kev-4b` 走 System One 协议。 */
export declare function createSiliconflowJevProvider(): Provider;
/** 构造装载了 OpenCode Go 与 SiliconFlow 的 pi-ai Models 集合。 */
export declare function createJevModels(): MutableModels;
/** 按厂商种类取 jev classifier 模型。 */
export declare function jevModelOf(models: Models, kind: JevProviderKind): ClassifierModel<ClassifierApi>;
//# sourceMappingURL=jev.d.ts.map