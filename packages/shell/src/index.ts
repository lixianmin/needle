import { createAuthRoute } from "./authenticate.js";
import { createExecHandler } from "./exec.js";
import { renderPage } from "./page.js";
import { createRouter, normalizeBasePath, type Route, type RouteContext } from "./router.js";
import { createShellSource, type ShellSource, type ShellSourceOptions } from "./source.js";
import { createSseResponse } from "./sse.js";
import { createLocalAdapter } from "./ui/local.js";
import { mountShell, type ShellView } from "./ui/view.js";
import { ResponseX } from "./web/responsex.js";

export interface ServerShellOptions extends ShellSourceOptions {
  /** 挂载前缀，如 "/shell"。默认挂在根路径。 */
  basePath?: string;
  /** 页面默认订阅的主题，如 "top:5000"。 */
  topicSpec?: string;
}

export class ServerShell {
  private readonly _source: ShellSource;
  private readonly _handler: (req: Request) => Promise<Response>;
  private readonly _dispose: () => void;

  public constructor(options: {
    readonly source: ShellSource;
    readonly handler: (req: Request) => Promise<Response>;
    readonly dispose: () => void;
  }) {
    this._source = options.source;
    this._handler = options.handler;
    this._dispose = options.dispose;
  }

  public get source(): ShellSource {
    return this._source;
  }

  /** 以函数属性暴露：调用方常把它直接交给 serve / Hono，不能依赖 this。 */
  public get handler(): (req: Request) => Promise<Response> {
    return this._handler;
  }

  public dispose(): void {
    this._dispose();
  }
}

/** 浏览器页面 / 扩展里的面板：挂到哪个 DOM 节点上。 */
export interface BrowserShellOptions extends ShellSourceOptions {
  /** 面板挂载的 DOM 节点。 */
  element: HTMLElement;
}

export class BrowserShell {
  private readonly _source: ShellSource;
  private readonly _view: ShellView;
  private readonly _dispose: () => void;

  public constructor(options: {
    readonly source: ShellSource;
    readonly view: ShellView;
    readonly dispose: () => void;
  }) {
    this._source = options.source;
    this._view = options.view;
    this._dispose = options.dispose;
  }

  public get source(): ShellSource {
    return this._source;
  }

  public get view(): ShellView {
    return this._view;
  }

  public dispose(): void {
    this._dispose();
  }
}


function bearer(header: string | null): string | null {
  if (header === null) {
    return null;
  }

  // Stryker disable next-line MethodExpression: HTTP Headers 已按规范裁掉首尾 OWS，header.trim() 在此入口不可观测（等价）
  const match = /^bearer\s+(\S.*)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * 服务端的 Shell：一个 `(Request) => Response`。
 *
 * 只做三件事：剥掉 basePath、按路径分派、把 token 换成用户身份。命令怎么执行、
 * 日志怎么推，全在 source 里——同一段逻辑浏览器里也在用。
 */
export function createServerShell(options: ServerShellOptions): ServerShell {
  const source = createShellSource(options);
  const basePath = normalizeBasePath(options.basePath ?? "");
  const exec = createExecHandler({ source });
  const authenticate = createAuthRoute({ source });

  const page = renderPage({
    basePath,
    title: source.title,
    version: source.version,
    ...(options.topicSpec === undefined ? {} : { topicSpec: options.topicSpec }),
  });

  let disposed = false;

  function pageRoute(): Response {
    return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
  }

  /**
   * 本地模式（配了 user）直接用配置的身份；服务端模式校验 Bearer token，
   * 没有有效 token 返回 null。`/log/:name` 与 `/events` 共用这一处口径。
   */
  async function resolveUser(req: Request): Promise<string | null> {
    if (source.user !== null) {
      return source.user;
    }

    const verified = await source.auth.verify(bearer(req.headers.get("authorization")));
    return verified === null ? null : verified.sub;
  }

  async function logRoute({ req, params }: RouteContext): Promise<Response> {
    const user = await resolveUser(req);
    if (user === null) {
      return ResponseX.unauthorized("未登录或 token 无效");
    }

    // Stryker disable next-line StringLiteral: 路由 `:name` 段必为非空字符串，`?? ""` 兜底不可达（等价）
    const body = await source.logFiles?.read(params.name ?? "");
    if (body === null || body === undefined) {
      return ResponseX.notFound("日志文件不存在");
    }

    return new Response(body, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  async function eventsRoute({ req, url }: RouteContext): Promise<Response> {
    // 事件流必须鉴权：日志里什么都有，匿名不该看到。本地模式是唯一的例外，理由同 /log/。
    const user = await resolveUser(req);
    if (user === null) {
      return ResponseX.unauthorized("未登录或 token 无效");
    }

    return createSseResponse({
      user,
      title: source.title,
      version: source.version,
      commands: source.commands,
      topics: source.topics,
      topicSpec: url.searchParams.get("topics"),
      broadcast: source.broadcast,
    });
  }

  const routes: Route[] = [
    { method: "GET", pattern: "/", handler: pageRoute },
    { method: "GET", pattern: "/index.html", handler: pageRoute },
    { method: "GET", pattern: "/health", handler: () => Response.json({ ok: true }) },
    { method: "GET", pattern: "/events", handler: eventsRoute },
    { method: "GET", pattern: "/log/:name", handler: logRoute },
    { method: "POST", pattern: "/exec", handler: ({ req }) => exec(req) },
    { method: "POST", pattern: "/auth", handler: ({ req }) => authenticate(req) },
  ];

  const router = createRouter({
    basePath,
    routes,
  });

  return new ServerShell({
    source,

    async handler(req): Promise<Response> {
      if (disposed) {
        return ResponseX.unavailable("shell disposed");
      }

      const found = router.match(req);
      // 消息里必须带方法与路径：只回 "not found" 等于没回，调用方无法判断是路径写错还是方法不对
      if (found === null) {
        return ResponseX.notFound(`未匹配的路由：${req.method} ${new URL(req.url).pathname}`);
      }

      // RouteHandler 可以同步返回 Response（页面、/health），也可以返回 Promise<Response>（要鉴权、
      // 要读日志的那些）。这里写成 async 就是归一化点：async 函数把普通返回值装进 Promise、把返回的
      // Promise 摊平，到出口一律是 Promise<Response>。Response 没丢，只是被装箱，调用方 await 即可；
      // 换来的是 serve/attach 只认一种形状。
      return found.handler({ req, url: found.url, params: found.params });
    },

    dispose(): void {
      disposed = true;
      source.dispose();
    },
  });
}

/**
 * 浏览器页面 / 扩展里的 Shell：把面板挂到一个 DOM 节点上。
 *
 * 与 createServerShell 用同一个 source，区别只是没有 HTTP：命令直调，
 * 日志通过 broadcast 直接流到面板。
 */
export function createBrowserShell(options: BrowserShellOptions): BrowserShell {
  const { element, ...rest } = options;
  const source = createShellSource(rest);
  const view = mountShell(element, createLocalAdapter(source));

  return new BrowserShell({
    source,
    view,
    dispose() {
      view.dispose();
      source.dispose();
    },
  });
}

export { createShellSource } from "./source.js";
export type { Column, TableOutput } from "./table.js";
export { table } from "./table.js";
// 宿主应用可复用同一套错误契约（spec §8.2），不用自己再拼一份 {code, message}
export type { ExecResult, ShellSource, ShellSourceOptions } from "./source.js";
export type { AuthOptions, CommandContext, CommandOutput } from "./types.js";
export { Command, Topic } from "./types.js";
export type { AuthResult, HandshakeInfo, ShellAdapter, ShellEvent } from "./ui/adapter.js";
export { createFetchAdapter } from "./ui/fetch-adapter.js";
export { createLocalAdapter } from "./ui/local.js";
export { mountShell } from "./ui/view.js";
export { ResponseX } from "./web/responsex.js";
