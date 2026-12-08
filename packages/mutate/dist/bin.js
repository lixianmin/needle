#!/usr/bin/env bun
/**
 * `needle-mutate <mutate|kick> --host <文件>`：包的进程入口。
 *
 * 宿主文件默认导出一个 `Host`（或返回 `Host` 的函数）：KV / git / 台账三个口子由各仓自己装配，
 * 流程与判定都在包里，两个仓共用一份。
 *
 * 生产开单口子（`ticketPorts`：真发 `paseo send`、真写 spec）只在进程入口装：装配在 `cli.ts` 的
 * `main`（它调 `kickDepsOf`），不放在 `cli` 的缺省值上——用例从 `cli` 跑 `kick`，口子放那一层就等于
 * 给变异体留一条真发通知的路。入口那一行装配自己有用例钉着。
 */
import { hostPathOf, loadHost, main } from "./cli.js";
const argv = process.argv.slice(2);
const hostPath = hostPathOf(argv);
if (hostPath === undefined) {
    process.stderr.write("✗ 缺 --host：指一个导出 Host 的模块（见 @needle/mutate 的 host.ts）\n");
    process.exit(1);
}
const host = await loadHost(hostPath);
process.exit(await main(host, argv));
