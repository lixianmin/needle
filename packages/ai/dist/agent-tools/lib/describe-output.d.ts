import type { Schema } from "@earendil-works/pi-schema";
/** 最多展开到第 2 层字段：顶层字段算第 1 层，只再展开一层嵌套对象 / 数组元素。 */
export declare const DESCRIBE_OUTPUT_MAX_DEPTH = 2;
/** 把 JSON Schema 渲染成给模型看的出参字段清单：`字段名（类型，必选/可选）：description`。 */
export declare function describeOutput(schema: Schema): string;
//# sourceMappingURL=describe-output.d.ts.map