import type { Command } from "./types.js";

/**
 * 命令执行失败。source 的 `runCommand` 统一把它转成 `{ ok: false, error }`，所以命令实现
 * 里写 `throw new CommandError("...")` 就够了，不用每层判断 ok。
 */
export class CommandError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "CommandError";
  }
}

/**
 * 切参数。
 *
 * 不做引号解析是刻意的：Shell 命令是手敲的短句，支持引号意味着要处理
 * 转义、引号不闭合、空参数……换来的表达能力在这些内置命令上一点也用不到。
 * 需要复杂参数就写多个命令。
 */
export function splitArgs(line: string): string[] {
  // Stryker disable next-line MethodExpression: split(/\s+/) 对首尾空白产生空串，filter 已滤掉，trim 不可观测（等价）
  return line.trim().split(
    // Stryker disable next-line Regex: 连续空白产生的空串会被 filter 掉，单字符与 + 切分结果相同（等价）
    /\s+/,
  ).filter((part) => part !== "");
}

export function findCommand(commands: readonly Command[], name: string): Command | undefined {
  return commands.find((command) => command.name === name);
}
