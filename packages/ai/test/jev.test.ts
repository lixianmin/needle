import type { ClassifierContext } from "@earendil-works/pi-ai";
import { describe, expect, test } from "bun:test";

import {
  createJevModels,
  createSiliconflowJevProvider,
  createTinyJevProvider,
  jevKindOf,
  jevModelOf,
} from "../src/providers/index.js";

type Seen = {
  url: string;
  headers: Headers;
  body: { model?: string; state?: unknown; questions?: Record<string, unknown> };
};

function contextOf(): ClassifierContext {
  return {
    state: { note: "state" },
    questions: {
      p1: {
        type: "bool",
        instructions: JSON.stringify({ question: "q" }),
        criteria: { true: "t", false: "f" },
      },
    },
  };
}

function recordingFetch(seen: Seen[], truth = 0.75): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Seen["body"];
    seen.push({ url: String(input), headers: new Headers(init?.headers), body });
    const answers = Object.fromEntries(
      Object.keys(body.questions ?? {}).map((key) => [key, { type: "noul", noul: truth }]),
    );

    return new Response(JSON.stringify({ answers }), { status: 200 });
  }) as unknown as typeof fetch;
}

describe("pi-ai jev provider 薄集成", () => {
  test("createJevModels + jevModelOf 能取到三类 classifier 模型", () => {
    const models = createJevModels();

    expect(jevModelOf(models, "siliconflow")).toMatchObject({
      type: "classifier",
      id: "Kev-4b",
      provider: "siliconflow",
      api: "typesafe-system-one",
      baseUrl: "https://api.siliconflow.cn/v1",
    });
    expect(jevModelOf(models, "opencode")).toMatchObject({
      type: "classifier",
      id: "jev-1.16",
      provider: "opencode-go",
      api: "typesafe-system-one",
      baseUrl: "https://opencode.ai/inference/go/systemone/v1",
    });
    expect(jevModelOf(models, "tiny")).toMatchObject({
      type: "classifier",
      id: "tiny-decision-1.1b",
      provider: "tiny",
      api: "typesafe-system-one",
      baseUrl: "http://127.0.0.1:5008/v1",
      input: ["text"],
      contextWindow: 32_768,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
  });

  test("jevKindOf 认 opencode 与 tiny，其余按 siliconflow", () => {
    expect(jevKindOf(" OpenCode ")).toBe("opencode");
    expect(jevKindOf("opencode")).toBe("opencode");
    expect(jevKindOf("tiny")).toBe("tiny");
    expect(jevKindOf(" Tiny ")).toBe("tiny");
    expect(jevKindOf("siliconflow")).toBe("siliconflow");
    expect(jevKindOf("unknown")).toBe("siliconflow");
    expect(jevKindOf("")).toBe("siliconflow");
  });

  test("SiliconFlow 自定义 provider：端点 /v1/systemone、Kev-4b、Bearer、响应解析", async () => {
    const models = createJevModels();
    const seen: Seen[] = [];
    const result = await models.classify(jevModelOf(models, "siliconflow"), contextOf(), {
      apiKey: "key",
      fetch: recordingFetch(seen),
      maxRetries: 0,
    });

    expect(result.stopReason).toBe("stop");
    expect(result.answers).toStrictEqual({ p1: { type: "bool", probability: 0.75 } });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://api.siliconflow.cn/v1/systemone");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer key");
    expect(seen[0]?.headers.get("x-opencode-session")).toBeNull();
    expect(seen[0]?.body).toStrictEqual({
      model: "Kev-4b",
      state: { note: "state" },
      questions: {
        p1: {
          type: "noul",
          instructions: JSON.stringify({ question: "q" }),
          criteria: { true: "t", false: "f" },
        },
      },
    });
  });

  test("OpenCode 经内置 opencode-go：端点、x-opencode-session 与 jev-1.16", async () => {
    const models = createJevModels();
    const seen: Seen[] = [];
    const result = await models.classify(jevModelOf(models, "opencode"), contextOf(), {
      apiKey: "key",
      sessionId: "sid-1",
      fetch: recordingFetch(seen, 0.6),
      maxRetries: 0,
    });

    expect(result.answers).toStrictEqual({ p1: { type: "bool", probability: 0.6 } });
    expect(seen[0]?.url).toBe("https://opencode.ai/inference/go/systemone/v1/systemone");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer key");
    expect(seen[0]?.headers.get("x-opencode-session")).toBe("sid-1");
    expect(seen[0]?.body.model).toBe("jev-1.16");
  });

  test("createSiliconflowJevProvider 自带 auth 与 classifier 模型", () => {
    const provider = createSiliconflowJevProvider();

    expect(provider.id).toBe("siliconflow");
    expect(provider.auth.apiKey).toBeDefined();
    expect(provider.getAllModels?.().map((model) => model.id)).toContain("Kev-4b");
  });

  test("createTinyJevProvider 自带 auth 与 classifier 模型", () => {
    const provider = createTinyJevProvider();

    expect(provider.id).toBe("tiny");
    expect(provider.auth.apiKey).toBeDefined();
    expect(provider.getAllModels?.().map((model) => model.id)).toContain("tiny-decision-1.1b");
  });
});
