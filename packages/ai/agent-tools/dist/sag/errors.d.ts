/**
 * 通用检索与工具入口共用的错误：整轮检索不可用。
 *
 * `cause` 留着：上层对用户给固定文案，原始原因进日志与 trace。
 */
export declare class SearchUnavailableError extends Error {
    readonly cause: unknown;
    constructor(cause: unknown);
}
//# sourceMappingURL=errors.d.ts.map