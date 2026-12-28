import { formatDuration, newLogger, toHuman } from "@needle/logo";
import { describe, expect, test } from "bun:test";

import { createBuiltinCommands, createHelpCommand } from "../src/builtins.js";
import { CommandError, findCommand } from "../src/commands.js";
import { Command, type CommandContext, type CommandOutput } from "../src/types.js";

const metrics = { read: async () => ({ runtime: "node", uptimeMs: 1234 }) };

function setup(basePath = "/shell") {
  const commands = createBuiltinCommands({
    metrics,
    auth: { login: async () => null, verify: async () => null },
    basePath,
    logFiles: {
      list: async () => [
        { name: "info.log", size: 2048, modified: 1_700_000_000_000, sample: "第一行\n第二行" },
        { name: "error.log", size: 512, modified: 1_700_000_100_000 },
      ],
      read: async () => "",
    },
  });
  const context = (args: string[]): CommandContext => ({
    args,
    user: "admin",
    log: newLogger({ flushIntervalMs: 0, batch: false }),
  });
  const run = async (name: string, args: string[] = []): Promise<CommandOutput> => {
    const command = findCommand(commands, name);
    if (command === undefined) {
      throw new Error(`没有命令 ${name}`);
    }

    return command.run(context(args));
  };

  return { commands, run };
}

describe("内置命令", () => {
  test("log.list 列出日志文件，文件名带链接", async () => {
    const { run } = setup();
    const output = await run("log.list");

    expect(output.kind).toBe("table");
    const table = output as {
      columns: string[];
      rows: Array<Array<{ text: string; href: string } | string | number>>;
    };
    expect(table.columns).toEqual(["file", "size", "modified"]);
    expect(table.rows).toHaveLength(2);

    const first = table.rows[0]?.[0] as { text: string; href: string; tip?: string };
    expect(first.text).toBe("info.log");
    expect(first.href).toBe("/shell/log/info.log");
    expect(first.tip).toBe("第一行\n第二行");
    // sample 缺省的 entry 不带 tip 键
    expect(table.rows[1]?.[0]).toEqual({ text: "error.log", href: "/shell/log/error.log" });
    // 大小是数字（排序用），不是字符串
    expect(table.rows[0]?.[1]).toBe(2048);
  });

  test("top 返回表格", async () => {
    const { run } = setup();
    const output = await run("top");
    expect(output.kind).toBe("table");
    expect((output as { rows: unknown[] }).rows.length).toBeGreaterThan(0);
  });

  test("auth 不接收密码，只提示走密码输入框", async () => {
    const { run } = setup();

    await expect(run("auth", ["xmli", "123456"])).rejects.toBeInstanceOf(CommandError);
    await expect(run("auth", ["xmli", "123456"])).rejects.toThrow(/密码不能走命令行/);
    await expect(run("auth", [])).rejects.toBeInstanceOf(CommandError);
  });

  test("sub/unsub 只为 help 登记，直接执行会提示去 Shell", async () => {
    const { run } = setup();
    await expect(run("sub", ["top"])).rejects.toBeInstanceOf(CommandError);
    await expect(run("unsub", [])).rejects.toBeInstanceOf(CommandError);
  });

  test("logout 不再是内置命令", () => {
    const { commands } = setup();
    expect(findCommand(commands, "logout")).toBeUndefined();
  });

  test("命令元数据：note / args / builtin", () => {
    const { commands } = setup();
    expect(findCommand(commands, "log.list")?.note).toBe("列出日志文件（点文件名看全文）");
    expect(findCommand(commands, "top")?.note).toBe("看一眼进程指标（要持续刷就 sub top）");
    expect(findCommand(commands, "auth")?.note).toBe("登录：输入用户名后，下一步会提示输入密码");
    expect(findCommand(commands, "auth")?.args).toBe("<user>");
    expect(findCommand(commands, "sub")?.note).toBe("订阅主题（如 sub top 2000）");
    expect(findCommand(commands, "sub")?.args).toBe("<topic> [interval-ms]");
    expect(findCommand(commands, "unsub")?.note).toBe("取消订阅（如 unsub top，留空取消全部）");
    expect(findCommand(commands, "unsub")?.args).toBe("[topic]");
  });

  test("auth 缺参数给用法错误；sub / unsub 给完整提示", async () => {
    const { run } = setup();
    await expect(run("auth", [])).rejects.toThrow("用法: auth <user>，密码会在下一步提示输入");
    await expect(run("sub", ["top"])).rejects.toThrow(
      "sub 在 Shell 里用：订阅属于浏览器那条流，/exec 拿不到它",
    );
    await expect(run("unsub", [])).rejects.toThrow(
      "unsub 在 Shell 里用：订阅属于浏览器那条流，/exec 拿不到它",
    );
  });

  test("log.list 没配 logFiles 时报 CommandError；空目录给固定文案", async () => {
    const commands = createBuiltinCommands({
      metrics,
      auth: { login: async () => null, verify: async () => null },
      basePath: "",
    });
    const logList = findCommand(commands, "log.list");
    if (logList === undefined) {
      throw new Error("缺 log.list");
    }

    const context: CommandContext = {
      args: [],
      user: "admin",
      log: newLogger({ flushIntervalMs: 0, batch: false }),
    };
    await expect(logList.run(context)).rejects.toThrow(
      "没有配置日志目录，log.list 不可用（Node 侧用 createLogFiles 传进来）",
    );

    const empty = createBuiltinCommands({
      metrics,
      auth: { login: async () => null, verify: async () => null },
      basePath: "",
      logFiles: { list: async () => [], read: async () => "" },
    });
    const emptyCmd = findCommand(empty, "log.list");
    expect(await emptyCmd?.run(context)).toStrictEqual({ kind: "text", text: "日志目录里还没有文件" });
  });

  test("log.list 的表格 formats 跟 schema 一致", async () => {
    const { run } = setup();
    const output = (await run("log.list")) as {
      kind: string;
      columns: string[];
      formats: string[];
      rows: unknown[][];
    };
    expect(output.formats).toStrictEqual(["auto", "bytes", "auto"]);
  });

  test("top 的指标格式化：字符串 / 数字 / rss / Ms / 非数字", async () => {
    const snapshot = {
      label: "hello",
      count: 7,
      rss: 2048,
      heapUsed: 1024,
      uptimeMs: 1234,
      obj: { a: 1 },
      flag: true,
      nothing: undefined,
    };
    const commands = createBuiltinCommands({
      metrics: { read: async () => snapshot },
      auth: { login: async () => null, verify: async () => null },
      basePath: "",
    });
    const top = findCommand(commands, "top");
    const context: CommandContext = {
      args: [],
      user: "admin",
      log: newLogger({ flushIntervalMs: 0, batch: false }),
    };
    const output = (await top?.run(context)) as {
      kind: string;
      columns: string[];
      rows: Array<[string, unknown]>;
    };
    expect(output.columns).toStrictEqual(["metric", "value"]);
    expect(output.rows).toStrictEqual([
      ["label", "hello"],
      ["count", 7],
      ["rss", toHuman(2048)],
      ["heapUsed", toHuman(1024)],
      ["uptimeMs", formatDuration(1234)],
      ["obj", '{"a":1}'],
      ["flag", "true"],
      ["nothing", ""],
    ]);
  });

  test("help 元数据与分组输出：匿名只列 auth/help，登录后按自定义/内置分段", async () => {
    const authCmd = new Command({
      name: "auth",
      note: "登录",
      args: "<user>",
      builtin: true,
      run: () => ({ kind: "text", text: "" }),
    });
    const anonymous = createHelpCommand(() => [authCmd]);
    expect(anonymous.name).toBe("help");
    expect(anonymous.note).toBe("列出所有命令");
    expect(anonymous.builtin).toBe(true);

    const custom = new Command({ name: "room", note: "看房间", run: () => ({ kind: "text", text: "" }) });
    const builtinCmd = new Command({
      name: "top",
      note: "指标",
      builtin: true,
      run: () => ({ kind: "text", text: "" }),
    });
    const help = createHelpCommand(() => [custom, builtinCmd]);
    const anonOut = (await anonymous.run({
      args: [],
      user: null,
      log: newLogger({ flushIntervalMs: 0, batch: false }),
    })) as { kind: string; text: string };
    expect(anonOut.kind).toBe("text");
    expect(anonOut.text.split("\n").some((line) => line.startsWith("auth"))).toBe(true);
    expect(anonOut.text).not.toContain("自定义命令");

    const full = (await help.run({
      args: [],
      user: "admin",
      log: newLogger({ flushIntervalMs: 0, batch: false }),
    })) as { text: string };
    const lines = full.text.split("\n");
    expect(lines).toStrictEqual([
      "自定义命令",
      `${`room`.padEnd("room".length + 8)}看房间`,
      "",
      "内置命令",
      `${`top`.padEnd("room".length + 8)}指标`,
    ]);
  });
});
