<!-- change-id: 12-09T09-26-mutate-exclude-sorted-table created: 2026-12-09T09:26:00.000+08:00 -->

# 把 sorted-table.ts 排除出变异范围

## 背景

2026-12-08 13:52 的 kick 里，got 配置跑到 52% 时相关进程 RSS 冲到 **8247 MB**，被 guard 的 8192 MB 阈值杀掉。

2026-12-09 复现与定位（编排面实测）：

| 场景 | 峰值 | 结果 |
|---|---|---|
| `bun test packages/got/test` | 70 MB | 正常 |
| 单跑 `stryker.got.conf.json`（并发 2） | 480–660 MB | 4m55s，79.65% |
| 经 guard 重放 kick 参数 | 2.1 GB | 正常跑完 |

结论：内存不是并发数造成的，而是**某个变异体让 `sorted-table` 的测试自身炸内存**（把插入改成二次复杂度那一类），并发 2 时 2–3 个进程同时踩到就叠到 8 GB。它只在恰好跑到该变异体时出现，所以复现率低。

人类 2026-12-09 决定：`sorted-table` 只做单元测试，不做变异；并发保持 2（不降到 1）。

## 范围

1. `stryker.got.conf.json` 的 `mutate` 加一条排除：
   `"!packages/got/src/collections/sorted-table.ts"`。
2. 同文件加 `_comment`（或扩写现有 `_comment`）说明排除理由与欠账：
   「sorted-table 的变异会让性能用例炸内存（2026-12-08 实测 8.2 GB），改为只做单元测试；
   覆盖欠账记在 docs/01.memory.md」。
3. `docs/01.memory.md` 记一条关键决策：为什么排除、怎么发现的、以后要补的话怎么补
   （例如给该文件单开一个低并发配置，或把性能用例与功能用例拆文件后再纳入）。

## 不在范围

- 不改 `concurrency`（保持 2）。
- 不改 `thresholds`（break 79.3 不动；排除后分数会变，**分数变了先跑一轮看实际值再决定是否调 break**——
  若排除后分数上升，按「只涨不跌」抬 break；若下降，说明原分数里有该文件贡献，保持 break 并在 worklog 记原因）。
- 不动其他四份 stryker 配置。
- 不动 `packages/got/test` 里的用例。

## 验收

1. `stryker.got.conf.json` 的 `mutate` 含该排除项，JSON 可解析。
2. 编排面跑一轮 `stryker.got.conf.json`：无 `RSS 超阈值` 行，产出 `reports/mutation/got.json`，
   记录新的 `mutationScore` 到 worklog。
3. `bun run gates` 绿。
