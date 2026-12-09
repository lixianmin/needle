# worklog 12-09T10-03-mutate-got-threshold-ratchet--1.2

## 2026-12-09 第 1 轮

### 本轮做了什么

`stryker.got.conf.json`：`thresholds.break` / `thresholds.low` 79.3 → 86.3，`thresholds.high` 80 → 87，
`thresholds_comment` 改写成 2026-12-09 排除 sorted-table 后的实测依据。其余字段（`mutate`、`concurrency`、
`timeoutMS`、`inPlace`、`incremental`、`_comment`）一个字没动；其他四份 stryker 配置、任何 `package.json`
的 `version` 都没动。

### 关键判断与理由

- `low` 与 `break` 同为 86.3：沿用改前「`low` 与 `break` 同值」的既有形态，没有借机把两者拉开。
  `high` 按派单取 87（实测 86.63 向上取整），保持 high > low = break。
- `thresholds_comment` 写实测日期与分数来源（排除 sorted-table 后 86.63），并明确「此前 79.3 是含
  sorted-table 的旧分数」：否则下一个人看到 79.3 → 86.3 的跳变会以为是门槛放水，或者反过来把 79.3 当基准。
- 没碰 `_comment`：那条讲的是并发与 mutate 排除的理由，与阈值无关，按「只动该动的」留着。

### 没做成的事与原因

- **分数没自己验**：worker 面禁止跑变异（`MUTATE_SCRIPTS` / `STRYKER` 会被资源闸拒），
  `86.63 >= 86.3` 由 `merge` 的 kick 轮验证。本单只动 JSON 数值，改动的可验证面是「JSON 可解析 + 全仓测试绿」。
- `bun run gates:fast` 首跑有一个无关抖动：`packages/shell/test/integration/serve.test.ts`
  的「handler 抛错时返回 500」期望 500 实得 401（并行负载下的偶发，与本单无关——本单只改 stryker 配置）。
  单跑该文件 5 pass / 0 fail，复跑完整 `gates:fast` 1128 pass / 0 fail。判定为既有 flake，未改任何测试。

### 门禁与测试结果

| 命令                                                         | 结果                                                                                       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `bun -e 'require("./stryker.got.conf.json")'`                | JSON 可解析；`thresholds` = `{high:87, low:86.3, break:86.3}`；`thresholds_comment` 已换新 |
| `bun run test packages/shell/test/integration/serve.test.ts` | 5 pass / 0 fail，退出码 0（核实首跑那条失败是抖动）                                        |
| `bun run test packages/mutate/test/stryker-configs.test.ts`  | 20 pass / 0 fail，退出码 0                                                                 |
| `bun run gates:fast`（写 worklog 前，首跑）                  | 1127 pass / 1 fail（上述 flake），退出码 1                                                 |
| `bun run gates:fast`（写 worklog 前，复跑）                  | 1128 pass / 0 fail，退出码 0                                                               |
| `bun run gates:fast`（写 worklog 后复跑）                    | 1128 pass / 0 fail，退出码 0                                                               |

### 交付 HEAD 短 sha

见 `.delivered`（worklog 自身跟随后续提交，写死 sha 会过期）。
