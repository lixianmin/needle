import { type ShellSource, type ShellSourceOptions } from "./source.js";
import { type ShellView } from "./ui/view.js";
export interface ServerShellOptions extends ShellSourceOptions {
    /** 挂载前缀，如 "/shell"。默认挂在根路径。 */
    basePath?: string;
    /** 页面默认订阅的主题，如 "top:5000"。 */
    topicSpec?: string;
}
export declare class ServerShell {
    private readonly _source;
    private readonly _handler;
    private readonly _dispose;
    constructor(options: {
        readonly source: ShellSource;
        readonly handler: (req: Request) => Promise<Response>;
        readonly dispose: () => void;
    });
    get source(): ShellSource;
    /** 以函数属性暴露：调用方常把它直接交给 serve / Hono，不能依赖 this。 */
    get handler(): (req: Request) => Promise<Response>;
    dispose(): void;
}
/** 浏览器页面 / 扩展里的面板：挂到哪个 DOM 节点上。 */
export interface BrowserShellOptions extends ShellSourceOptions {
    /** 面板挂载的 DOM 节点。 */
    element: HTMLElement;
}
export declare class BrowserShell {
    private readonly _source;
    private readonly _view;
    private readonly _dispose;
    constructor(options: {
        readonly source: ShellSource;
        readonly view: ShellView;
        readonly dispose: () => void;
    });
    get source(): ShellSource;
    get view(): ShellView;
    dispose(): void;
}
/**
 * 服务端的 Shell：一个 `(Request) => Response`。
 *
 * 只做三件事：剥掉 basePath、按路径分派、把 token 换成用户身份。命令怎么执行、
 * 日志怎么推，全在 source 里——同一段逻辑浏览器里也在用。
 */
export declare function createServerShell(options: ServerShellOptions): ServerShell;
/**
 * 浏览器页面 / 扩展里的 Shell：把面板挂到一个 DOM 节点上。
 *
 * 与 createServerShell 用同一个 source，区别只是没有 HTTP：命令直调，
 * 日志通过 broadcast 直接流到面板。
 */
export declare function createBrowserShell(options: BrowserShellOptions): BrowserShell;
export { createShellSource } from "./source.js";
export type { Column, TableOutput } from "./table.js";
export { table } from "./table.js";
export type { ExecResult, ShellSource, ShellSourceOptions } from "./source.js";
export type { AuthOptions, CommandContext, CommandOutput } from "./types.js";
export { Command, Topic } from "./types.js";
export type { AuthResult, HandshakeInfo, ShellAdapter, ShellEvent } from "./ui/adapter.js";
export { createFetchAdapter } from "./ui/fetch-adapter.js";
export { createLocalAdapter } from "./ui/local.js";
export { mountShell } from "./ui/view.js";
export { ResponseX } from "./web/responsex.js";
//# sourceMappingURL=index.d.ts.map