import type { Logger } from "@needle/logo";

/** 鉴权配置。库不读环境变量：Workers 上的 process 语义不可靠，secret 必须由宿主传入。 */
export interface AuthOptions {
  users: Record<string, string>;
  /** 不传就随机生成，重启后所有 token 失效。 */
  secret?: string;
  /** token 有效期，默认 12 小时。 */
  ttlMs?: number;
}

/**
 * 命令的输出只有三种形态。
 *
 * 固定形态的理由：前端要渲染、测试要断言、自定义命令要能无损表达。
 * 允许任意结构就得让前端猜，猜错就渲染成 [object Object]。
 */
/**
 * 表格某一列的显示语义。缺省 `auto`：整数且 ≥1024 才按 K/M 缩。
 * - `bytes`：字节，永远走 toHuman（512 → 512B）
 * - `duration`：毫秒数，走 formatDuration（57720 → 57.7s）
 * - `number`：计数，原样显示（不缩写成 K）
 */
export type ColumnFormat = "auto" | "bytes" | "duration" | "number";


/** 表格里可以带链接的单元格，点开新窗口（用于看日志全文）。 */
export interface LinkedCell {
  text: string;
  href: string;
  /** hover 提示：文件末尾几行的样本，纯文本（\n 换行）。缺省不渲染 tips。 */
  tip?: string;
}

export type Cell = string | number | null | LinkedCell;

export type CommandOutput =
  | { kind: "text"; text: string }
  | {
      kind: "table";
      columns: string[];
      rows: Cell[][];
      /** 与 columns 等长；省略则全部按 auto 处理。 */
      formats?: ColumnFormat[];
    }
  | { kind: "json"; value: unknown };

export interface CommandContext {
  /** 已按空白切分，不做引号解析。 */
  args: string[];
  user: string | null;
  log: Logger;
}

export class Command {
  private readonly _name: string;
  private readonly _note: string;
  private readonly _builtin: boolean | undefined;
  private readonly _args: string | undefined;
  private readonly _run: (ctx: CommandContext) => Promise<CommandOutput> | CommandOutput;

  public constructor(options: {
    readonly name: string;
    readonly note: string;
    /** 由库提供（help 里单独分组）；宿主注册的命令不带这个标记。 */
    readonly builtin?: boolean;
    /** 帮助里显示的参数说明，如 "[n]"。 */
    readonly args?: string;
    readonly run: (ctx: CommandContext) => Promise<CommandOutput> | CommandOutput;
  }) {
    this._name = options.name;
    this._note = options.note;
    this._builtin = options.builtin;
    this._args = options.args;
    this._run = options.run;
  }

  public get name(): string {
    return this._name;
  }

  public get note(): string {
    return this._note;
  }

  public get builtin(): boolean | undefined {
    return this._builtin;
  }

  public get args(): string | undefined {
    return this._args;
  }

  public run(ctx: CommandContext): Promise<CommandOutput> | CommandOutput {
    return this._run(ctx);
  }
}

/** 服务端周期性推送的数据源。 */
export class Topic {
  private readonly _name: string;
  private readonly _note: string;
  private readonly _intervalMs: number;
  private readonly _read: () => Record<string, unknown> | Promise<Record<string, unknown>>;

  public constructor(options: {
    readonly name: string;
    readonly note: string;
    readonly intervalMs: number;
    readonly read: () => Record<string, unknown> | Promise<Record<string, unknown>>;
  }) {
    this._name = options.name;
    this._note = options.note;
    this._intervalMs = options.intervalMs;
    this._read = options.read;
  }

  public get name(): string {
    return this._name;
  }

  public get note(): string {
    return this._note;
  }

  public get intervalMs(): number {
    return this._intervalMs;
  }

  public read(): Record<string, unknown> | Promise<Record<string, unknown>> {
    return this._read();
  }
}
