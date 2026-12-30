/**
 * `web_fetch` 工具：判定层在 `lib/page.ts`，本文件只做参数夹取、日志与回执转发。
 */
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { bool, int, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { logo } from "@needle/logo";

import { envDeps, type WebToolDeps } from "./deps.js";
import { describeOutput } from "./lib/describe-output.js";
import { clampMaxChars, fetchPage } from "./lib/page.js";
import { redactUrl } from "./lib/url.js";
import { WEB_FETCH_TOOL_NAME } from "./names.js";

export { WEB_FETCH_TOOL_NAME };

const FETCH_PARAMS = obj(
  {
    url: str({ description: "要抓取的 http/https 地址" }),
    maxChars: opt(int({ description: "正文保留字符数（默认 20000，上限 100000）" })),
    raw: opt(
      bool({
        description:
          "true 时对 text/html 返回解码后的原始 HTML（保留 script/style，便于看页面调用的接口）；默认 false 转纯文本",
      }),
    ),
  },
  { open: true },
);

/** `web_fetch` 的入参。 */
type FetchParams = Static<typeof FETCH_PARAMS>;

const FETCH_STRUCTURED_OUTPUT_SCHEMA = obj({
  url: str({ description: "最终 URL" }),
  status: int({ description: "HTTP 状态码" }),
  contentType: str({ description: "响应 content-type" }),
  bytes: int({ description: "响应体字节数" }),
  text: str({ description: "首行元信息加正文（超 maxChars 带截断说明）" }),
  local: bool({ description: "是否本机 / 内网地址" }),
});

/** 一次抓取的回执：成功是「元信息 + 正文」，失败是一句可读原因（判定层不抛）。 */
export type FetchOutcome = Awaited<ReturnType<typeof fetchPage>>;

/** 抓一次，不抛也不打日志：参数夹取与判定都在 `lib/page.ts`，日志留给 {@link webFetchTool}。 */
export async function fetchOf(
  deps: WebToolDeps,
  params: FetchParams,
  signal?: AbortSignal,
): Promise<FetchOutcome> {
  return await fetchPage(
    deps.fetchImpl,
    params.url,
    clampMaxChars(params.maxChars),
    signal,
    params.raw,
  );
}

export function webFetchTool(
  deps: WebToolDeps = envDeps(),
): ToolRegistration<typeof FETCH_PARAMS> {
  return defineTool({
    name: WEB_FETCH_TOOL_NAME,
    description: `抓一个网页并转成纯文本（只发 GET、不带 cookie / 自定义头、只放 http/https）；raw=true 时对 text/html 返回解码后的原始 HTML（保留 script/style，便于看页面调用的接口），非 HTML 不受影响。返回首行元信息（最终 URL / 状态码 / content-type / 字节数）加正文；本机 / 内网地址不拒绝，但回执首行会标明来源。重定向由 fetch 自动跟跳（首跳校验 http/https 与凭据）；响应体流式读取最多 5 MiB，到上限停止并保留已读内容；图片 / PDF 等非文本类型直接报不支持；非 2xx 直接报失败。正文默认保留 20000 字符（maxChars 可调，上限 100000）。出参：${describeOutput(FETCH_STRUCTURED_OUTPUT_SCHEMA)}`,
    parameters: FETCH_PARAMS,
    structuredOutputSchema: FETCH_STRUCTURED_OUTPUT_SCHEMA,
    async execute(params: Static<typeof FETCH_PARAMS>, _api, context) {
      const startedAt = performance.now();
      const receipt = await fetchOf(deps, params, context.abortSignal);
      const durationMs = Math.round(performance.now() - startedAt);

      if (!receipt.ok) {
        // 入参可能带 userinfo：失败日志必须脱敏（判定层拒绝凭据，原因本身也写着「凭据不进日志」）。
        logo.warn("web_fetch 失败", {
          tool: "web_fetch",
          url: redactUrl(params.url),
          durationMs,
          reason: receipt.reason,
        });

        throw new Error(receipt.reason);
      }

      logo.info("web_fetch", {
        tool: "web_fetch",
        url: receipt.url,
        status: receipt.status,
        bytes: receipt.bytes,
        contentType: receipt.contentType,
        durationMs,
        local: receipt.local,
      });

      return {
        output: [{ type: "text" as const, text: receipt.text }],
        structuredOutput: {
          url: receipt.url,
          status: receipt.status,
          contentType: receipt.contentType,
          bytes: receipt.bytes,
          text: receipt.text,
          local: receipt.local,
        },
        details: {},
      };
    },
  });
}
