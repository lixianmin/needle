import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import * as root from "../src/index.js";

/** 包根：test/ 的上一级就是 packages/ai。 */
const PKG = join(import.meta.dir, "..");

describe("@needle/ai 根入口的浏览器可用性", () => {
  test("浏览器目标打包成功，产物不引用 Node/Bun 内置模块与 jieba", async () => {
    const result = await Bun.build({
      entrypoints: [join(PKG, "src/index.ts")],
      target: "browser",
      format: "esm",
      metafile: true,
    });

    expect(result.success).toBe(true);
    expect(result.outputs.length).toBeGreaterThan(0);

    const text = await result.outputs[0]?.text();
    expect(text).toBeDefined();
    expect(text).not.toContain("bun:sqlite");
    expect(text).not.toContain("jieba");
    expect(text).not.toContain('from "node:');
    expect(text).not.toContain('import "node:');

    const inputs = Object.keys(result.metafile?.inputs ?? {});
    expect(inputs.some((input) => /(?:sag\/|sag-search\.ts|llm-log\.ts)/u.test(input))).toBe(
      false,
    );
  });

  test("根入口包含 web 工具与 providers，不含 SAG 导出", () => {
    expect(typeof root.webSearchTool).toBe("function");
    expect(typeof root.webFetchTool).toBe("function");
    expect(typeof root.registerWebTools).toBe("function");
    expect(typeof root.envDeps).toBe("function");
    expect(typeof root.createJevModels).toBe("function");
    expect(typeof root.createSiliconflowJevProvider).toBe("function");

    expect("createSagSearch" in root).toBe(false);
    expect("createSagTool" in root).toBe(false);
    expect("FtsStore" in root).toBe(false);
    expect("SAG_SEARCH_TOOL_NAME" in root).toBe(false);
    expect("LlmLogStore" in root).toBe(false);
  });
});
