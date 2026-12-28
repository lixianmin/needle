import { nextId } from "@needle/got";
import type { Logger } from "@needle/logo";
import type { Hono, MiddlewareHandler } from "hono";

import { ACCESS_MSG } from "./access.js";
import { type AuthOptions, createAuthGuard } from "./auth.js";
import { isRequestError } from "./request.js";
import type { HonoxEnv, PublicEntry } from "./types.js";

/** 入站请求可以自带 rid：`x-rid` 优先，其次是网关常见的 `x-request-id`。 */
const RID_HEADERS = ["x-rid", "x-request-id"] as const;

/**
 * 接受外部 rid 的形状：只放行不会破坏日志行的字符。
 * 不加这道限制，请求头里塞换行就能伪造日志行（log injection）。
 */
const RID_PATTERN = /^[0-9A-Za-z._-]{1,64}$/;

/**
 * 慢请求阈值默认值。1000ms 是「人肉等待仍可接受」的上界，也覆盖了慢数据库
 * 往返的典型量级；更小的值会把正常请求也刷成 warn。
 */
export const DEFAULT_SLOW_MS = 1000;

function resolveRid(header: (name: string) => string | undefined): string {
  for (const name of RID_HEADERS) {
    const value = header(name);
    if (value !== undefined && RID_PATTERN.test(value)) {
      return value;
    }
  }

  // 自己生成时是 26 位可排序 id：时间在前、74 位随机段在后，同一毫秒内也严格递增。
  // 不用 Snowflake：rid 不需要机器号，多实例也不必互相协调。
  return nextId();
}

/** 保留 1 位小数：毫秒精度够定位慢请求，也不会让日志字段变成浮点长尾。 */
function elapsedMs(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

/** 路由注册时记下的模块身份（没包 createApi / apiRoute 就没有）。 */
function moduleOf(ctx: Parameters<MiddlewareHandler<HonoxEnv>>[0]): { module?: string } {
  const where = ctx.get("api");
  return where === undefined ? {} : { module: where.module };
}

/**
 * 只兜业务补不了的三种：未捕获异常（含非 Error 抛出）、未 finalize、慢请求。
 * 其余请求一律不记——打什么由业务用 `traceOf(ctx)` 自己决定（health 这类接口
 * 本来就该是零日志）。
 *
 * 500 的日志放在这里而不是 `onError`：业务可以自己 `app.onError`（单槽替换），
 * 替换掉之后库里的日志就没了；而 `ctx.error` 是 compose 写的，与谁处理无关。
 *
 * 非 Error 抛出不会进 `onError`（compose 只认 `instanceof Error`），会穿到这里，
 * 所以 catch 那一路也必须记一条，然后原样 rethrow。
 */
function createFallbackLog(logger: Logger, slowMs: number): MiddlewareHandler<HonoxEnv> {
  return async function fallbackLog(ctx, next) {
    const started = performance.now();
    const base = () => ({
      rid: ctx.get("rid"),
      path: ctx.req.path,
      ...moduleOf(ctx),
    });

    try {
      await next();
    } catch (error) {
      // compose 只把 Error 交给 onError；非 Error 抛出会穿到这里，所以这一路也得记。
      logger.error(
        ACCESS_MSG,
        { ...base(), status: 500, durationMs: elapsedMs(started), uid: ctx.get("uid") },
        error,
      );
      throw error;
    }

    const durationMs = elapsedMs(started);
    const uid = ctx.get("uid");
    // 没 finalize 时读 ctx.res 会惰性造一个 200，那会把失败记成成功。
    // 另外 `ctx.res` 运行时可能被塞进一个 Context（中间件 `return next()` 时的老写法），
    // 所以还要判 instance Response，否则 status 会是 undefined。
    const response = ctx.finalized ? ctx.res : undefined;
    const responded = response instanceof Response;
    const status = responded ? response.status : 500;

    if (ctx.error !== undefined) {
      // 客户端传错参数不是服务端故障：onError 已经把它映射成 4xx。但
      // `new RequestError(503, …)` 这类 5xx 是服务端故障，必须留一行。
      // 不带 error 参数：客户端输入问题不需要栈。
      if (isRequestError(ctx.error) && ctx.error.status < 500) {
        // 只有「带 ctx.error 的 4xx」才进得来：门禁 401 与 notFound / shell 的 404 直接
        // 返回响应、不写 ctx.error，本来就到不了这里；业务自己 `throw new RequestError(401/404)`
        // 则一定带 error。所以这里无条件记一条即可，按状态码近似判断反而会把后者一起吞掉。
        logger.warn(ACCESS_MSG, { ...base(), status, durationMs, uid });

        return;
      }

      // HTTPException 这类自带 4xx 的错误同样不是服务端故障，记 warn 就够。
      const line = { ...base(), status, durationMs, uid };
      if (status >= 500) {
        logger.error(ACCESS_MSG, line, ctx.error);
      } else {
        logger.warn(ACCESS_MSG, line, ctx.error);
      }

      return;
    }

    if (!responded) {
      // handler 既没返回 Response 也没 await next()：Hono 到更外层才抛这个错，
      // 中间件这层看不到异常，只能自己判——否则这次请求一条日志都没有。
      logger.error(
        ACCESS_MSG,
        { ...base(), status: 500, durationMs, uid },
        new Error("请求没有 finalize：handler 既没返回 Response，也没 await next()"),
      );
      return;
    }

    // 走到这里说明没有 ctx.error：带 error 的几条分支已经各自记过一行并 return。
    // 不带 error 的 401 / 404 由门禁 / notFound / shell 自己各记一条；业务直接 `ctx.json(…, 404)`
    // 这类不会自动记（业务该用 `traceOf(ctx)` 自己写），所以慢请求补的是「库没记过、业务也没记」的情形。
    if (slowMs > 0 && durationMs >= slowMs && status !== 401 && status !== 404) {
      logger.warn(ACCESS_MSG, { ...base(), status, durationMs, uid });
    }
  };
}

export interface MiddlewareOptions {
  logger: Logger;
  /** 解 token 的密钥、claim、token 来源。 */
  auth: AuthOptions;
  /** 已合并 Shell 路径的白名单；数组引用共享，后续 append 的条目即生效。 */
  public: readonly PublicEntry[];
  /** 超过这个毫秒数记一条慢请求日志；0 关闭。默认 {@link DEFAULT_SLOW_MS}。 */
  slowMs?: number;
}

/**
 * 依次装上 rid → 兜底日志 → JWT → 门禁，顺序由库固定。
 *
 * 顺序不能交给业务：日志排在门禁前面，401 才有日志；JWT 排在门禁前面，
 * 门禁才看得到 uid。这两个顺序错一个，症状都很隐蔽。
 */
export function installMiddleware(app: Hono<HonoxEnv>, options: MiddlewareOptions): void {
  app.use("*", async (ctx, next) => {
    // 调用方带了就用它的（网关/上游的链路 id 才能串起来），没带才自己生成。
    const rid = resolveRid((name) => ctx.req.header(name));
    ctx.set("rid", rid);
    ctx.set("logger", options.logger);
    await next();
    ctx.header("x-rid", rid);
  });

  app.use("*", createFallbackLog(options.logger, options.slowMs ?? DEFAULT_SLOW_MS));
  app.use("*", createAuthGuard(options.auth, options.public, options.logger));
}
