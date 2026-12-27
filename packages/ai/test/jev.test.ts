import { describe, expect, test } from "bun:test";

import type { ClassifierContext } from "@earendil-works/pi-ai";

import {
  createJevModels,
  createSiliconflowJevProvider,
  jevKindOf,
  jevModelOf,
  OPENCODE_JEV_MODEL,
  OPENCODE_PROVIDER_ID,
  SILICONFLOW_JEV_MODEL,
  SILICONFLOW_PROVIDER_ID,
} from "../src/providers/index.js";

type Seen = {
  url: string;
  headers: Headers;
  body: { model?: string; state?: unknown; questions?: Record<string, unknown> };
};

function contextOf(): ClassifierContext {
  return {
    state: "state",
    questions: {
      p1: {
        type: "noul",
        instructions: { question: "q" },
        criteria: { true: "t", false: "f" },
      },
    },
  } as unknown as ClassifierContext;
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
  test("createJevModels + jevModelOf 能取到两类 classifier 模型", () => {
    const models = createJevModels();

    expect(jevModelOf(models, "siliconflow")).toMatchObject({
      type: "classifier",
      id: SILICONFLOW_JEV_MODEL,
      provider: SILICONFLOW_PROVIDER_ID,
      api: "typesafe-system-one",
      baseUrl: "https://api.siliconflow.cn/v1",
    });
    expect(jevModelOf(models, "opencode")).toMatchObject({
      type: "classifier",
      id: OPENCODE_JEV_MODEL,
      provider: OPENCODE_PROVIDER_ID,
      api: "typesafe-system-one",
      baseUrl: "https://opencode.ai/inference/go/systemone/v1",
    });
  });

  test("jevKindOf 只认 opencode，其余按 siliconflow", () => {
    expect(jevKindOf(" OpenCode ")).toBe("opencode");
    expect(jevKindOf("opencode")).toBe("opencode");
    expect(jevKindOf("siliconflow")).toBe("siliconflow");
    expect(jevKindOf("unknown")).toBe("siliconflow");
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
      state: "state",
      questions: {
        p1: { type: "noul", instructions: { question: "q" }, criteria: { true: "t", false: "f" } },
      },
    });
  });

  test("OpenCode 经内置 opencode-go：端点、x-opencode-session 与 jev-1.14", async () => {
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
    expect(seen[0]?.body.model).toBe(OPENCODE_JEV_MODEL);
  });

  test("createSiliconflowJevProvider 自带 auth 与 classifier 模型", () => {
    const provider = createSiliconflowJevProvider();

    expect(provider.id).toBe("siliconflow");
    expect(provider.auth.apiKey).toBeDefined();
    expect(provider.getAllModels?.().map((model) => model.id)).toContain(SILICONFLOW_JEV_MODEL);
  });
});
