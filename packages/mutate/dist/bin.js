#!/usr/bin/env bun
/**
 * `needle-mutate <mutate|kick> --host <文件>`：包的进程入口。
 *
 * 宿主文件默认导出一个 `Host`（或返回 `Host` 的函数）：KV / git / 台账三个口子由各仓自己装配，
 * 流程与判定都在包里，两个仓共用一份。
 */
import { cli, hostPathOf, loadHost } from "./cli.js";
const argv = process.argv.slice(2);
const hostPath = hostPathOf(argv);
if (hostPath === undefined) {
    process.stderr.write("✗ 缺 --host：指一个导出 Host 的模块（见 @needle/mutate 的 host.ts）\n");
    process.exit(1);
}
const filtered = argv.filter((item, index) => item !== "--host" && argv[index - 1] !== "--host");
const host = await loadHost(hostPath);
process.exit(await cli(host, filtered));
