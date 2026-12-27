/**
 * `@needle/ai` 浏览器安全入口：`web_search` / `web_fetch` 工具、通用辅助与 provider 类/常量。
 */
import { type Registry } from "@earendil-works/pi-durable";
import { type WebToolDeps } from "./agent-tools/deps.js";
export * from "./agent-tools/index.js";
export * from "./providers/index.js";
/** 注册两个联网工具：一个函数，免得调用方记两条注册顺序（先 web_search 后 web_fetch）。 */
export declare function registerWebTools(registry: Registry, deps?: WebToolDeps): void;
//# sourceMappingURL=index.d.ts.map