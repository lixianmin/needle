import { type Level, type Sink } from "./types.js";
interface Frame {
    file: string;
}
/**
 * 从一行栈帧里取出文件路径。
 *
 * 导出是为了能拿合成帧做测试：真栈的格式由运行时决定，凑不出「无函数名」「Windows
 * 反斜杠」这些边角，而它们恰恰是这里的分支。
 */
export declare function parseFrame(line: string): Frame | undefined;
/**
 * 剪掉与 `originFile` 同目录的所有帧。
 *
 * 同样导出给测试：拿合成帧就能覆盖「同一目录」「子目录」「反斜杠」这几条路径。
 */
export declare function pruneInternalFrames(frames: readonly string[], originFile: string): string[];
export interface LoggerOptions {
    /** 低于这个级别不记录。默认 "info"。 */
    level?: Level;
    /** logger 的名字，写进每条记录的 name 字段。默认不出现。 */
    name?: string;
    /** 初始 sink 列表。默认空——`@needle/logo` 根入口的 `logo` 实例才挂了 stdout。 */
    sinks?: Sink[];
    /** 注入时间，测试用。 */
    now?: () => number;
    /** 攒批窗口（毫秒）。默认 100；客户端想按帧刷可设成 16~33。 */
    flushIntervalMs?: number;
    /** 缓冲上限（条）。默认 10000；写满立刻 flush，不丢记录。 */
    maxBuffer?: number;
    /**
     * 从哪个级别开始采集**完整**调用栈。默认 "error"；设 "off" 关闭全栈。
     *
     * 调用点（`site`/`fn`）不再逐条抓：打包后栈里报的是 bundle 坐标，付了代价
     * 拿不到结果。要定位就手写 `module`（`logo.child({ module })`）或 `traceOf(ctx)`。
     */
    stackLevel?: Level | "off";
    /** 是否启用定时批量。默认取决于能否同步写 stdout。 */
    batch?: boolean;
    /** 内部用：child 携带的固定字段。 */
    fields?: Record<string, unknown>;
}
export interface ChildOptions {
    /**
     * 显式给出时**替换**继承的 sink 列表；不给则沿用父级快照。
     *
     * 可以直接传 `logger.sinks`（只想要父列表时就等于显式快照）。
     * 叠加不是这里的职责：需要「父的 sink + 自己的」时用 `logger.sinks` 自己拼。
     */
    sinks?: readonly Sink[];
}
export declare class Logger {
    private readonly _debug;
    private readonly _info;
    private readonly _warn;
    private readonly _error;
    private readonly _child;
    private readonly _getSinks;
    private readonly _addSink;
    private readonly _removeSink;
    private readonly _setLevel;
    private readonly _flush;
    private readonly _dispose;
    constructor(options: {
        readonly debug: (...args: unknown[]) => void;
        readonly info: (...args: unknown[]) => void;
        readonly warn: (...args: unknown[]) => void;
        readonly error: (...args: unknown[]) => void;
        readonly child: (fields: Record<string, unknown> & {
            name?: string;
        }, options?: ChildOptions) => Logger;
        readonly getSinks: () => readonly Sink[];
        readonly addSink: (sink: Sink) => void;
        readonly removeSink: (sink: Sink) => void;
        readonly setLevel: (level: Level) => void;
        readonly flush: () => void;
        readonly dispose: () => void;
    });
    /** 记一条 debug。参数规则见 {@link Logger.info}。 */
    debug(...args: unknown[]): void;
    /**
     * 记一条 info。四个级别方法的参数规则一样：
     *
     *   - **纯对象**（原型是 `Object.prototype` 或 `null`）→ 自有字段铺在记录顶层
     *   - **`Error`** → 展开成 `message` + `stack` 两个字段
     *   - **其余**（字符串、数字、数组、`Date`、类实例……）→ 序列化后拼进 `msg`
     *
     * `time` / `level` / `msg` / `name` 是保留字段：业务对象里的同名键会被丢弃，
     * 信封值永远赢。`name` 只能由 `child({ name })` 设置。
     */
    info(...args: unknown[]): void;
    /** 记一条 warn。和 info 一样攒批，但会立即写出，并把积压一起带出去。 */
    warn(...args: unknown[]): void;
    /** 记一条 error。立即写出，并把积压一起带出去。只有它默认带调用栈。 */
    error(...args: unknown[]): void;
    /**
     * 派生一个 logger：`fields` 里的固定字段带进它的每条记录，`name` 单独写进
     * 记录的 name 字段。
     *
     * 不给 `options.sinks` 时**快照**父级的 sink 列表——之后给父级 `addSink`，子 logger
     * 收不到。给了就替换继承的列表：子只落这些 sink，父完全不受影响。
     */
    child(fields: Record<string, unknown> & {
        name?: string;
    }, options?: ChildOptions): Logger;
    /** 本实例当前 sink 列表的副本。给 `child` 拼叠加列表用，改它不影响内部列表。 */
    get sinks(): readonly Sink[];
    /** 挂一个 sink。sink 一次收到一批记录，不是一条一条。 */
    addSink(sink: Sink): void;
    /** 摘掉一个 sink。 */
    removeSink(sink: Sink): void;
    /** 改级别。低于新级别的记录直接丢弃。 */
    setLevel(level: Level): void;
    /**
     * 立刻把缓冲区写出去。
     *
     * info 默认攒批 100ms 才写——测试里断言 sink 收到的记录之前，必须先 flush 一次。
     */
    flush(): void;
    /**
     * 冲掉缓冲 + 关掉定时器 + 调用 sink 的 close（如果有）。
     *
     * 关的是**整个家族**的 sink：子实例独占的 sink（`child({}, { sinks: [...] })`）也一起关，
     * 同一个 sink 只关一次。调用之后（含子 logger，因为父子共用状态）日志静默丢弃。
     * 进程退出前调一次。
     */
    dispose(): void;
}
export declare function newLogger(options?: LoggerOptions): Logger;
export {};
//# sourceMappingURL=logo.d.ts.map