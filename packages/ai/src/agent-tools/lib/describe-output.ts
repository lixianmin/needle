import type { Schema } from "@earendil-works/pi-schema";

/** 最多展开到第 2 层字段：顶层字段算第 1 层，只再展开一层嵌套对象 / 数组元素。 */
export const DESCRIBE_OUTPUT_MAX_DEPTH = 2;

function isSchema(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function constType(value: unknown): string {
  if (value === null) {
    return "null";
  }

  if (typeof value === "number") {
    return Number.isInteger(value) ? "integer" : "number";
  }

  return typeof value;
}

function typeOf(schema: Schema): string {
  if (typeof schema.type === "string") {
    return schema.type;
  }

  if (Array.isArray(schema.type)) {
    return schema.type.filter((item): item is string => typeof item === "string").join(" | ");
  }

  if (Array.isArray(schema.anyOf)) {
    const types = [...new Set(schema.anyOf.filter(isSchema).map(typeOf))];
    return types.length === 0 ? "unknown" : types.join(" | ");
  }

  return "const" in schema ? constType(schema.const) : "unknown";
}

function renderFields(
  schema: Schema,
  prefix: string,
  level: number,
  lines: string[],
): void {
  const properties = schema.properties;
  if (!isSchema(properties)) {
    return;
  }

  const required = Array.isArray(schema.required) ? schema.required : [];

  for (const [name, raw] of Object.entries(properties)) {
    if (!isSchema(raw)) {
      continue;
    }

    const path = `${prefix}${name}`;
    const mark = required.includes(name) ? "必选" : "可选";
    const items = raw.items;
    const scalarItems = raw.type === "array" && isSchema(items) && !isSchema(items.properties);
    const type = scalarItems ? `${typeOf(items)}[]` : typeOf(raw);
    const fallbackDescription =
      scalarItems && typeof items.description === "string" ? items.description : "";
    const ownDescription =
      typeof raw.description === "string" && raw.description !== ""
        ? raw.description
        : fallbackDescription;
    const description = ownDescription === "" ? "" : `：${ownDescription}`;
    lines.push(`${path}（${type}，${mark}）${description}`);

    if (level >= DESCRIBE_OUTPUT_MAX_DEPTH) {
      continue;
    }

    if (isSchema(raw.items)) {
      renderFields(raw.items, `${path}[].`, level + 1, lines);
    }

    renderFields(raw, `${path}.`, level + 1, lines);
  }
}

/** 把 JSON Schema 渲染成给模型看的出参字段清单：`字段名（类型，必选/可选）：description`。 */
export function describeOutput(schema: Schema): string {
  const lines: string[] = [];
  renderFields(schema, "", 1, lines);
  return lines.join("；");
}
