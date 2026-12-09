<!-- change-id: 12-09T10-03-mutate-got-threshold-ratchet created: 2026-12-09T10:03:00.000+08:00 -->

# got 的变异门槛按实测抬到 86.3

## 背景

`12-09T09-26-mutate-exclude-sorted-table` 把 `packages/got/src/collections/sorted-table.ts` 排除出变异范围后，
got 的变异分数从 **79.65%** 升到 **86.63%**。

实测（2026-12-09，编排面，删掉增量文件后 `--force` 重跑）：

```
Instrumented 2 source file(s) with 172 mutant(s)
All files | 86.63 | 144 killed | 5 timeout | 23 survived
Final mutation score of 86.63 is greater than or equal to break threshold 79.3
Done in 4 minutes and 38 seconds
```

按 AGENTS.md §11.2 第 2 条「break 定在当前分数略下方，只涨不跌」，`79.3` 已经是欠账，必须抬。

## 范围

`stryker.got.conf.json`：

- `thresholds.break`: `79.3` → `86.3`
- `thresholds.low`: `79.3` → `86.3`
- `thresholds.high`: `80` → `87`
- `thresholds_comment` 改写为：「break 86.3 = 2026-12-09 排除 sorted-table 后实测 86.63 略下方；high 87 = 向上取整。此前 79.3 是含 sorted-table 的旧分数，只涨不跌。」

## 不在范围

- 不改 `mutate` 范围（排除项保留）。
- 不改 `concurrency`。
- 不动其余四份 stryker 配置。
- 不动版本号（merge 写）。

## 验收

1. 三处阈值按上面改完，JSON 可解析。
2. `bun run gates` 绿。
3. 编排面复跑一轮确认 `86.63 >= 86.3`，不再出现「门槛未过」。
