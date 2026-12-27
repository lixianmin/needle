/**
 * jev 分类模型的 pi-ai 薄集成：只装配 provider 与模型，不承载 SAG 业务逻辑。
 */
import { type ClassifierApi, type ClassifierModel, type Models, type MutableModels, type Provider } from "@earendil-works/pi-ai";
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