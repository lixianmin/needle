/**
 * 通用检索与工具入口共用的错误：整轮检索不可用。
 *
 * `cause` 留着：上层对用户给固定文案，原始原因进日志与 trace。
 */
export class SearchUnavailableError extends Error {
  public readonly cause: unknown;

  public constructor(cause: unknown) {
    super("检索不可用，请稍后重试");
    this.name = "SearchUnavailableError";
    this.cause = cause;
  }
}
