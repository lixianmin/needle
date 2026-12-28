/**
 * `core/ai/tools` 单测共用的假件：假的 fetch 装配（`depsOf`）、把 `ToolRegistration.execute`
 * 收窄成只关心 params / signal 的 `runnerOf`，以及抓错误文案与抓日志的两个小工具。
 *
 * 文件名不带 `.test`，避免被测试收集器当成用例文件；fetch 一律是假的，测试不碰网络。
 */
import { type ToolRegistration } from "@earendil-works/pi-durable";
import { logo, type LogRecord } from "@needle/logo";

import type { WebToolDeps } from "../src/index.js";

/** 一次假 fetch 的调用记录：断言请求次数与发给接口的 body / 头。 */
export interface FetchCall {
  readonly url: string;
  readonly init: RequestInit;
}

export interface FakeDeps {
  readonly deps: WebToolDeps;
  readonly calls: FetchCall[];
}

export function depsOf(
  handler: (call: FetchCall) => Response | Promise<Response>,
  key = "sk-test",
): FakeDeps {
  const calls: FetchCall[] = [];
  const deps: WebToolDeps = {
    keyOf: () => key,
    fetchImpl: async (url, init) => {
      const call = { url, init };
      calls.push(call);

      const response = await handler(call);
      if (response.url === "") {
        Object.defineProperty(response, "url", { value: url });
      }

      return response;
    },
  };

  return { deps, calls };
}

export interface RunResult {
  readonly content: readonly { readonly type: string; readonly text?: string }[];
  /** 给调用程序的结构化出参，由 `structuredOutputSchema` 校验。 */
  readonly structuredOutput?: unknown;
  /** 工具向宿主报的结构化信息：`web_search` 的 `{count, results}` 就在这里。 */
  readonly details?: unknown;
}

/** 把 `ToolRegistration.execute` 收成只关心 params / signal 的形状（api / context 测试不用）。 */
export function runnerOf(tool: ToolRegistration): {
  execute(params: Record<string, unknown>, signal?: AbortSignal): Promise<RunResult>;
} {
  return {
    async execute(params, signal) {
      const result = await tool.execute(
        params as never,
        {} as never,
        { abortSignal: signal } as never,
      );

      return {
        content: result.output ?? [],
        structuredOutput: result.structuredOutput,
        details: result.details,
      };
    },
  };
}

/** 期望抛错，返回错误文案；没抛就算失败。 */
export async function rejectionOf(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }

  throw new Error("期望抛错，实际成功");
}

/** 抓 `action` 期间写出的日志；info 默认攒批，所以前后各 flush 一次。 */
export async function logsOf(action: () => Promise<unknown>): Promise<LogRecord[]> {
  const records: LogRecord[] = [];
  const sink = (batch: readonly LogRecord[]): void => {
    records.push(...batch);
  };

  logo.flush();
  logo.addSink(sink);
  try {
    await action();
    logo.flush();
  } finally {
    logo.removeSink(sink);
  }

  return records;
}

export function textOf(result: RunResult): string {
  return result.content[0]?.text ?? "";
}
