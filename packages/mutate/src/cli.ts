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

/** 去掉 `--host <文件>` 这两个词：子命令的解析器不认它。 */
function withoutHostFlag(argv: readonly string[]): string[] {
  return argv.filter((item, index) => item !== "--host" && argv[index - 1] !== "--host");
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
 * 变异体留了一条真发通知、真写 spec 的路。**生产装配只有两处，装的必须是同一份**：`main`（`bin.ts`
 * 走它）与 `scripts/mutate-kick.ts` 的壳（脱钩后的副本走它）；两处装的都是 `{ ticket: ticketPorts(host) }`，
 * 要改就一起改。
 */
export function kickDepsOf(host: Host): KickDeps {
  return { ticket: ticketPorts(host) };
}

/**
 * 进程入口：`bin.ts` 只读 argv、装宿主，然后调它。`scripts/mutate-kick.ts` 的壳绕开它直接调 `cli`
 * 并内联 `{ ticket: ticketPorts(host) }`（与这里的 `kickDepsOf` 装的是同一个对象形状）：壳 import 的
 * `main` 要从包的 dist 里取，而 worktree 的 `node_modules` 是共享软链（指向哪个 worktree 取决最后谁跑了
 * `bun install`），壳不能把门禁赌在解析面上。
 *
 * 生产开单口子在这里装，且调用方覆盖不了（`deps` 只给用例换锁与心跳）：`cli` 的缺省 `deps` 是空对象，
 * 用例从 `cli` 跑 `kick` 走的是 log-only。这一行装配自己也有用例钉着——删掉它，生产会静默退化成
 * 「不开单、不通知」，而其余用例照样绿。
 */
export async function main(
  host: Host,
  argv: readonly string[],
  deps: KickDeps = {},
): Promise<number> {
  // `...kickDepsOf(host)` 在后：开单口子以这里装的为准，`deps` 传什么都不顶掉它。
  return cli(host, withoutHostFlag(argv), { ...deps, ...kickDepsOf(host) });
}

/**
 * 跑一条子命令。
 *
 * `argv[0]` 是子命令（`mutate` / `kick`），其余按各自的解析器走（`mutate` 认 `--only` / `--diff`）。
 * `deps` 原样透传 `kickMain`：**这里不装配生产开单口子**（用 `kickDepsOf`，只由 `main` 调用）——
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
