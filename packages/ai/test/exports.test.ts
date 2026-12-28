import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createRegistry } from "@earendil-works/pi-durable";
import { describe, expect, test } from "bun:test";

import { envDeps, registerWebTools } from "../src/index.js";
import { depsOf } from "./test-doubles.js";

/** 包根：test/ 的上一级就是 packages/ai。 */
const PKG = join(import.meta.dir, "..");

describe("@needle/ai 的导出映射", () => {
  test("exports 指向真实存在的 dist 文件", () => {
    const pkg = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")) as {
      name: string;
      exports: Record<string, { types: string; default: string }>;
    };

    expect(pkg.name).toBe("@needle/ai");
    expect(Object.keys(pkg.exports)).toEqual([".", "./node"]);

    for (const entry of Object.values(pkg.exports)) {
      expect(entry.default.startsWith("./dist/")).toBe(true);
      expect(entry.types.startsWith("./dist/")).toBe(true);
      readFileSync(join(PKG, entry.default));
      readFileSync(join(PKG, entry.types));
    }
  });

  test("根入口按包名导出 web 工具与 providers，不含 SAG", async () => {
    const agentTools = await import("@needle/ai");

    expect(typeof agentTools.webFetchTool).toBe("function");
    expect(typeof agentTools.webSearchTool).toBe("function");
    expect(typeof agentTools.registerWebTools).toBe("function");
    expect(typeof agentTools.createJevModels).toBe("function");
    expect(typeof agentTools.createSiliconflowJevProvider).toBe("function");
    expect(typeof agentTools.jevModelOf).toBe("function");
    expect(typeof agentTools.jevKindOf).toBe("function");
    const models = agentTools.createJevModels();
    expect(agentTools.jevModelOf(models, "opencode")).toMatchObject({
      provider: "opencode-go",
      id: "jev-1.14",
    });
    expect(agentTools.jevModelOf(models, "siliconflow")).toMatchObject({
      provider: "siliconflow",
      id: "Kev-4b",
    });
    expect(agentTools.WEB_SEARCH_TOOL_NAME).toBe("web_search");
    expect(agentTools.WEB_FETCH_TOOL_NAME).toBe("web_fetch");
    expect("createSagSearch" in agentTools).toBe(false);
    expect("createSagTool" in agentTools).toBe(false);
    expect("FtsStore" in agentTools).toBe(false);
    expect("SAG_SEARCH_TOOL_NAME" in agentTools).toBe(false);
    expect("SiliconflowClient" in agentTools).toBe(false);
    expect("OpenCodeClient" in agentTools).toBe(false);
    expect("SystemOneClient" in agentTools).toBe(false);
  });

  test("node 入口包含根入口全部导出与 SAG 导出", async () => {
    const root = await import("@needle/ai");
    const agentTools = await import("@needle/ai/node");

    for (const key of Object.keys(root)) {
      expect(key in agentTools).toBe(true);
    }

    expect(typeof agentTools.createSagTool).toBe("function");
    expect(typeof agentTools.createSagSearch).toBe("function");
    expect(typeof agentTools.searchSag).toBe("function");
    expect(typeof agentTools.createSagSearchTool).toBe("function");
    expect(typeof agentTools.FtsStore).toBe("function");
    expect(typeof agentTools.chunkOf).toBe("function");
    expect(typeof agentTools.EvidenceJudge).toBe("function");
    expect(typeof agentTools.LlmLogStore).toBe("function");
    expect(typeof agentTools.retrieve).toBe("function");
    expect(typeof agentTools.retrieveShallow2).toBe("function");
    expect(typeof agentTools.SearchUnavailableError).toBe("function");
    expect(agentTools.SAG_SEARCH_TOOL_NAME).toBe("sag_search");
    expect(typeof agentTools.registerWebTools).toBe("function");
    expect(typeof agentTools.createJevModels).toBe("function");
  });
});

describe("registerWebTools", () => {
  test("注册 web_search 与 web_fetch，顺序同 teacher", () => {
    const registry = createRegistry();

    registerWebTools(registry, depsOf(() => new Response("x")).deps);

    const names = registry
      .snapshot()
      .tools()
      .map(({ tool }) => tool.name);
    expect(names).toStrictEqual(["web_search", "web_fetch"]);
  });
});

describe("envDeps", () => {
  test("key 读 DEEPSEEK_API_KEY，去掉首尾空白；未配置为空串", async () => {
    expect(envDeps({ DEEPSEEK_API_KEY: "  sk-env  " }).keyOf()).toBe("sk-env");
    expect(envDeps({}).keyOf()).toBe("");
    expect(envDeps().keyOf()).toBe((process.env.DEEPSEEK_API_KEY ?? "").trim());

    const response = await envDeps().fetchImpl("data:text/plain,hi", {});
    expect(await response.text()).toBe("hi");
  });
});
