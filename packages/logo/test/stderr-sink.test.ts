import { afterEach, describe, expect, test } from "bun:test";

import { stderrSink } from "../src/sinks/stderr.js";
import type { LogRecord } from "../src/types.js";

const record = (msg: string): LogRecord => ({ time: 1, level: "info", msg });

const originalProcess = globalThis.process;

afterEach(() => {
  globalThis.process = originalProcess;
});

describe("stderrSink", () => {
  // 进程跑在宿主 TUI 里时 stdout 是协议通道，诊断输出只能走 stderr。
  // 与 stdoutSink 同形态：整批拼一次 write，不是一条一次。
  test("有 stderr 时整批只用一次 write", () => {
    const writes: string[] = [];
    globalThis.process = {
      ...originalProcess,
      stderr: { write: (text: string) => writes.push(text) },
    } as unknown as NodeJS.Process;

    stderrSink([record("a"), record("b")]);

    expect(writes).toHaveLength(1);
    // 一行一条，前缀是东八区时间 + 级别；JSON 里不再重复 time/level
    expect(writes[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2} \[I\] \{"msg":"a"\}\n/);
    expect(writes[0]).toContain(' \[I\] {"msg":"b"}\n');
  });

  test("没有 stderr 时逐条 console.error", () => {
    const logged: string[] = [];
    const originalError = console.error;
    globalThis.process = { ...originalProcess, stderr: {} } as unknown as NodeJS.Process;
    console.error = (text: string) => logged.push(text);

    try {
      stderrSink([record("a"), record("b")]);
    } finally {
      console.error = originalError;
    }

    expect(logged).toHaveLength(2);
    expect(logged[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2} \[I\] \{"msg":"a"\}$/);
    expect(logged[1]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2} \[I\] \{"msg":"b"\}$/);
  });

  test("空批次什么都不做", () => {
    const writes: string[] = [];
    globalThis.process = {
      ...originalProcess,
      stderr: { write: (text: string) => writes.push(text) },
    } as unknown as NodeJS.Process;

    stderrSink([]);
    expect(writes).toHaveLength(0);
  });
});
