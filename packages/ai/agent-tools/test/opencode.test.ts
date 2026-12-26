import { describe, expect, test } from "bun:test";

import {
  OPENCODE_MODEL,
  OPENCODE_SYSTEMONE_PATH,
  OpenCodeClient,
} from "../src/sag/providers/opencode.js";
import { SiliconflowClient } from "../src/sag/providers/siliconflow.js";

type Seen = { url: string; headers: Headers; body: { model?: string } };

/** 记录 URL、请求头与请求体，回一条 `noul` 答案（真端点同形状）。 */
function recordingFetch(seen: Seen[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as { model?: string },
    });

    return new Response(JSON.stringify({ answers: { p1: { type: "noul", noul: 0.75 } } }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
}

describe("OpenCodeClient", () => {
  test("网关根补 systemone 路径，带会话头", async () => {
    const seen: Seen[] = [];
    const client = new OpenCodeClient({
      apiKey: "key",
      session: "sid-1",
      fetchImpl: recordingFetch(seen),
    });

    expect(await client.noul({ p1: { type: "noul" } }, "state")).toStrictEqual([
      { key: "p1", truth: 0.75 },
    ]);
    expect(seen.map((call) => call.url)).toStrictEqual([
      `https://opencode.ai${OPENCODE_SYSTEMONE_PATH}`,
    ]);
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer key");
    expect(seen[0]?.headers.get("x-opencode-session")).toBe("sid-1");
    // 未传 model 时不能沿用硅基流动的 Kev-4b，必须是 OpenCode 缺省型号
    expect(seen[0]?.body.model).toBe(OPENCODE_MODEL);
  });

  test("显式 model 覆盖缺省型号", async () => {
    const seen: Seen[] = [];
    const client = new OpenCodeClient({
      apiKey: "key",
      session: "sid-1",
      model: "custom-opencode-model",
      fetchImpl: recordingFetch(seen),
    });

    await client.noul({ p1: { type: "noul" } }, "state");

    expect(seen[0]?.body.model).toBe("custom-opencode-model");
  });

  test("已经给完整 systemone 地址时不再拼第二遍，末尾斜杠也剥掉", async () => {
    const seen: Seen[] = [];
    const client = new OpenCodeClient({
      apiKey: "key",
      session: "sid-1",
      endpoints: [`https://opencode.ai${OPENCODE_SYSTEMONE_PATH}/`],
      fetchImpl: recordingFetch(seen),
    });

    await client.noul({ p1: { type: "noul" } }, "state");

    expect(seen.map((call) => call.url)).toStrictEqual([
      `https://opencode.ai${OPENCODE_SYSTEMONE_PATH}`,
    ]);
  });

  test("缺会话 id 直接报错：网关要求这个头，拿空串发出去只会换回 400", () => {
    expect(() => new OpenCodeClient({ apiKey: "key", session: " " })).toThrow(
      /x-opencode-session/u,
    );
  });
});

describe("SiliconflowClient 的厂商差异", () => {
  test("端点原样用，只发 Authorization，不带会话头", async () => {
    const seen: Seen[] = [];
    const client = new SiliconflowClient({
      apiKey: "key",
      endpoints: ["https://example.test/systemone"],
      fetchImpl: recordingFetch(seen),
    });

    await client.noul({ p1: { type: "noul" } }, "state");

    expect(seen.map((call) => call.url)).toStrictEqual(["https://example.test/systemone"]);
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer key");
    expect(seen[0]?.headers.get("x-opencode-session")).toBeNull();
  });
});
