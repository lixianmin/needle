/**
 * CLI 入口：`needle-mutate <mutate|kick> [参数]`。
 *
 * 宿主用 `--host <文件>` 指一个模块：默认导出一个 `makeHost(): Promise<Host>` 或 `Host`。
 * 不传就用 cwd 作仓库根、内置的 HTTP KV / git / 台账适配（读 `.pi/orch.json`）。
 */
import { pathToFileURL } from "node:url";

import type { Host } from "./host.js";
import { type KickDeps, kickMain } from "./kick.js";
import { mutateMain } from "./run.js";
import { ticketPorts } from "./tickets.js";

/** 参数里取出 `--host` 的值；没有返回 `undefined`。 */
function hostPathOf(argv: readonly string[]): string | undefined {
  const index = argv.indexOf("--host");
  const value = index < 0 ? undefined : argv[index + 1];

  return value === undefined || value.startsWith("--") ? undefined : value;
}

/** 动态加载宿主模块：`default` 可以是 `Host` 或返回 `Host` 的函数。 */
async function loadHost(path: string): Promise<Host> {
  const module = (await import(pathToFileURL(path).href)) as { default: unknown };
  const factory = module.default;
  const host =
    typeof factory === "function" ? await (factory as () => Promise<Host> | Host)() : factory;

  return host as Host;
}

/**
 * 生产装配：`kick` 的依赖（开单口子 `ticketPorts`）。
 *
 * 单独提成函数，是为了让用例能直接钉住「生产口子真的装上了」：装配挂在 `cli` 的缺省值上，就等于给
 * 变异体留了一条真发通知、真写 spec 的路。**只给进程入口 `bin.ts` 用**。
 */
export function kickDepsOf(host: Host): KickDeps {
  return { ticket: ticketPorts(host) };
}

/**
 * 跑一条子命令。
 *
 * `argv[0]` 是子命令（`mutate` / `kick`），其余按各自的解析器走（`mutate` 认 `--only` / `--diff`）。
 * `deps` 原样透传 `kickMain`：**这里不装配生产开单口子**（用 `kickDepsOf`，只由 `bin.ts` 调用）——
 * 用例正是从 `cli` 进 `kick`，注入点放在这一层等于给变异体留了一条真发通知、真写 spec 的路。
 */
export async function cli(
  host: Host,
  argv: readonly string[],
  deps: KickDeps = {},
): Promise<number> {
  const [command, ...rest] = argv;

  if (command === "kick") {
    return kickMain(host, deps);
  }

  if (command === "mutate" || command === undefined) {
    return mutateMain(host, { argv: rest });
  }

  process.stderr.write(`✗ 不认识的子命令：${command}（只有 mutate / kick）\n`);

  return 1;
}

export { hostPathOf, loadHost };
