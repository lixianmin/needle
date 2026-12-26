export type Failure = { readonly ok: false; readonly reason: string };
export type UrlCheck = { readonly ok: true; readonly url: string } | Failure;
export type HopDecision =
  | { readonly kind: "final" }
  | { readonly kind: "redirect"; readonly url: string }
  | { readonly kind: "fail"; readonly reason: string };
export const fail = (reason: string): Failure => ({ ok: false, reason });

export const MAX_REDIRECTS = 5;
export const FETCH_TIMEOUT_MS = 15_000;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_CHARS = 20_000;
export const MAX_MAX_CHARS = 100_000;
export const DEFAULT_SEARCH_COUNT = 5;
export const MAX_SEARCH_COUNT = 10;
export const DEEPSEEK_SEARCH_URL = "https://api.deepseek.com/v1/tools/search";
export const DEEPSEEK_KEY_ENV = "DEEPSEEK_API_KEY";
export const MISSING_KEY_REASON =
  "未配置 DEEPSEEK_API_KEY（web_search 只走 DeepSeek 搜索，不回落到别的搜索源）";
const PRIVATE_V4_PREFIXES: readonly string[] = ["127.", "10.", "192.168.", "169.254."];
const PRIVATE_172 = /^172\.(1[6-9]|2\d|3[01])\./;
const IPV6_LINK_LOCAL = /^fe[89ab]/;
const IPV4_QUAD = /^\d+\.\d+\.\d+\.\d+$/;
const UNPARSABLE_URL = "<无法解析的 URL（内容已隐去）>";
const REDIRECT_STATUS: readonly number[] = [301, 302, 303, 307, 308];
function normalizeHost(host: string): string {
  const bare = host.startsWith("[") ? host.slice(1, -1) : host;
  let end = bare.length;
  while (bare.charAt(end - 1) === ".") {
    end -= 1;
  }

  return bare.slice(0, end).toLowerCase();
}

function mappedV4(bare: string): string {
  // IPv4 映射段（`::ffff:7f00:1`）还原成 IPv4 后再走同一条判定：换个写法不是换个地址。
  if (!bare.startsWith("::ffff:")) {
    return "";
  }

  const hex = bare
    .slice(7)
    .split(":")
    .map((group) => group.padStart(4, "0"))
    .join("");
  const value = Number.parseInt(hex, 16);
  return [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
    .map(String)
    .join(".");
}

function isLocalV4(bare: string): boolean {
  if (bare === "0.0.0.0") {
    return true;
  }

  if (!IPV4_QUAD.test(bare)) {
    return false;
  }

  return PRIVATE_V4_PREFIXES.some((prefix) => bare.startsWith(prefix)) || PRIVATE_172.test(bare);
}

function isLocalHost(host: string): boolean {
  // 前缀比较只对点分四段数字成立：域名撞上前缀会把公网主机误标成本机/内网地址。
  const bare = normalizeHost(host);
  if (
    bare === "localhost" ||
    bare.endsWith(".localhost") ||
    isLocalV4(bare) ||
    bare === "::1" ||
    bare === "::"
  ) {
    return true;
  }

  if (isLocalV4(mappedV4(bare))) {
    return true;
  }

  // IPv6 只在含冒号时才算：否则 `fd-example.com` 这类主机名会被误判。
  return bare.includes(":") && (bare.startsWith("fd") || IPV6_LINK_LOCAL.test(bare));
}

export function sourceMark(host: string): string {
  return isLocalHost(host)
    ? `来源：本机/内网地址（${host}；web_fetch 只发 GET、不携带 cookie/自定义头）`
    : "";
}

/** 不回显原始串：它可能带 userinfo，而这个原因会被宿主原样打进日志。 */
export function redactUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return "";
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return UNPARSABLE_URL;
  }

  parsed.username = "";
  parsed.password = "";
  return parsed.toString();
}

/** 只允许 http/https 且不带凭据（user:pass@）：凭据不进日志。 */
export function urlCheck(raw: string): UrlCheck {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return fail("URL 为空");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return fail("不是合法的 URL（已隐去内容）");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return fail(`只允许 http/https，拒绝 ${parsed.protocol}`);
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return fail("拒绝带凭据的 URL（user:pass@）：凭据不进日志、也不该由编排者携带");
  }

  return { ok: true, url: parsed.toString() };
}

/**
 * 下一跳决策：3xx 才看 Location；每一跳目标都重新过 `urlCheck`。
 * 首跳合法不代表第二跳合法（可能 302 到 file:// 或带凭据的地址）。
 */
export function nextHop(
  current: string,
  status: number,
  location: string | null,
  followed: number,
): HopDecision {
  if (!REDIRECT_STATUS.includes(status)) {
    return { kind: "final" };
  }

  if (location === null || location.trim() === "") {
    return { kind: "fail", reason: `重定向缺少 Location（status ${status}）` };
  }

  if (followed >= MAX_REDIRECTS) {
    return { kind: "fail", reason: `重定向超过 ${MAX_REDIRECTS} 跳，放弃（可能是跳转环）` };
  }

  let target: string;
  try {
    target = new URL(location, current).toString();
  } catch {
    return { kind: "fail", reason: `重定向的 Location 不合法：${redactUrl(location)}` };
  }

  const checked = urlCheck(target);
  return checked.ok
    ? { kind: "redirect", url: checked.url }
    : { kind: "fail", reason: `重定向目标不合法：${checked.reason}` };
}
