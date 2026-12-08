<!-- change-id: 12-08T21-39-mutate-concurrency-cap created: 2026-12-08T21:39:00.000+08:00 -->

# 变异并发降到内存阈值内

## 现象

2026-12-08 13:27 那轮全量 kick（版本 0.3.104）跑 9 分钟后判「没跑成」，只有 honox 与 logo 产出报告：

| 配置 | 结果 | 证据 |
|---|---|---|
| honox | 通过（增量复用，秒级） | `stryker.log` 正常结束 |
| logo | 93.24%，过 | `stryker.logo.log` 正常结束 |
| got | **被杀** | `[guard] stryker RSS 合计 8375 MB > 8192 MB：已杀整棵树（7 个进程）` |
| shell | **被杀**（跑到 4/2990） | `RSS 合计 8527 MB > 8192 MB（5 个进程）` |
| mutate | **被杀**（跑到 110/2705） | 同一阈值，估时 2h13m |

三份新配置都是 `concurrency: 4`。每个突变体都要跑整份包测试（command runner + `coverageAnalysis: off`），
单进程常驻内存被并发乘以 4，直接顶到 guard 的 8192 MB。

## 范围

把 `stryker.got.conf.json` / `stryker.shell.conf.json` / `stryker.mutate.conf.json` 的 `concurrency` 从 4 降到 **2**，
并在每份配置里用一句注释（`_comment` 字段，Stryker 豁免未知键）写明：并发受 guard 的 8192 MB RSS 上限约束，
调高前先实测单配置峰值。

不动 `stryker.conf.json` 与 `stryker.logo.conf.json`：这两份刚跑通，保持现状。
不动 guard 的 `--rss-mb`（人类 2026-12-08 选「降并发」，不抬上限）。

## 不在范围

- 不改 `timeoutMS`（30 秒，单突变体上限）。
- 不拆分测试文件、不改 command runner（那是更大的重构）。
- 不动版本号（merge 写）。

## 验收

1. 三份配置 `concurrency` 都为 2，JSON 可被 Stryker 接受（`bunx stryker run <config> --dryRunOnly` 不报未知键）。
2. 单跑 `stryker.got.conf.json`（编排面执行，worker 不跑变异）跑完全程：无 `RSS 超阈值` 行，产出 `mutation.got.json`。
3. 记录 got 单配置的耗时与峰值 RSS 到 worklog（供以后决定 shell / mutate 是否需要进一步降到 1）。
4. `bun run gates` 绿。
