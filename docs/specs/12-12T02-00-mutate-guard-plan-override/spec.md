<!-- change-id: 12-12T02-00-mutate-guard-plan-override created: 2026-12-12T02:00:00.000+08:00 -->

# stryker 车道的 guard 门限可由宿主配置（RSS / stall）

## 出处

teacher 侧实测（跨仓，经人类转述）：

- `reports/2026-12-12T01-21-40/stryker.log` 末行：`[guard] stryker RSS 合计 8243 MB 超阈值 8192 MB：已杀整棵树（25 个进程）`，当时 90%（13298/14281），超 51 MB 整轮白跑。
- 他们的对策是给 stryker 加每 10 s 一行的 progress reporter 绕开 stall 判据，代价是变异阶段只剩 RSS 一条自动门——正是杀掉他们的那条。
- 请求：`WATCHDOG_RSS_LIMIT_MB` / `WATCHDOG_STALL_MS` 可按车道配（`--rss-mb` / `--stall-ms` 已存在，只是 `STRYKER_GUARD_PLAN` 写死），或按测试规模换算缺省。

## 现状（已核）

- `packages/mutate/src/watchdog.ts`：`WATCHDOG_RSS_LIMIT_MB = 8 * 1024`、`WATCHDOG_STALL_MS = 20 * 60 * 1000`；`GUARD_DEFAULT_PLAN` 取这两个值；`guardArgv` 已把 `plan.rssMb` / `stallMsOf(plan)` 转成 `--rss-mb` / `--stall-ms`。
- `packages/mutate/src/run.ts`：`STRYKER_GUARD_PLAN = { ...GUARD_DEFAULT_PLAN, label: "stryker", timeoutMs: 0 }`，`runStryker(root, args, guardScript?)` 只用这一份，调用方无法覆盖。
- `Host` 已有注入面（`kv` / `git` / `ledger` / `log` / `prepareTree` / `guardScript`），宿主是 `scripts/mutate-host.ts`。

## 范围

### 1. 给宿主一个覆盖口（只做这一条）

- `Host` 增加可选字段（建议 `guardPlan?: { readonly rssMb?: number; readonly stallMs?: number }`），`runStryker` 把它合到 `STRYKER_GUARD_PLAN` 上再交 `guardArgv`。
- 缺省不变：不传就是 8192 MB / 1200000 ms（现有各仓行为一字不改）。
- 非法值（非正整数、0、NaN）直接抛并写明字段名：静默回落到缺省等于骗人。
- 覆盖只作用于 stryker 车道，不改 `GUARD_DEFAULT_PLAN` 本身。

### 2. 宿主从环境变量读（本仓装配）

- `scripts/mutate-host.ts` 读 `NEEDLE_MUTATE_RSS_MB` / `NEEDLE_MUTATE_STALL_MS`；未设就不传字段（走缺省）。
- 变量名与语义写进 worklog 与 spec 的验收，teacher 侧照抄宿主模板即可用。

### 3. 不做「按测试规模换算」

- 突变体数 / 测试数不是可靠的 RSS 预测输入（同一突变体数下 fixture 差异巨大），自动换算会给出看似合理实则危险的阈值。
- 真要更大规模，由宿主显式给值；缺省保持保守。

### 4. 测试

- `Host` 不给 `guardPlan` → `guardArgv` 收到 8192 / 1200000（现状回归）。
- 给 `rssMb: 16384` / `stallMs: 3600000` → 对应 `--rss-mb` / `--stall-ms` 值变。
- 非法值（`"0"`、`"-1"`、`"abc"`）→ 抛且消息含字段名。
- 环境变量解析：未设 / 设了合法值 / 设了非法值 三支。

## 不在范围

- 不改 `WATCHDOG_RSS_LIMIT_MB` / `WATCHDOG_STALL_MS` 的缺省值。
- 不改 mutation 判定的任何口径、不改门票开单逻辑。
- 不改 foreman 的 merge 触发。
- 不动版本号（merge 写）。

## 验收

1. 不传覆盖：`stryker` 车道仍收 `--rss-mb 8192 --stall-ms 1200000`（有用例钉住）。
2. 传覆盖：两个值都生效（有用例钉住）。
3. 非法值抛，消息含字段名（有用例钉住）。
4. 本仓宿主可用 `NEEDLE_MUTATE_RSS_MB` / `NEEDLE_MUTATE_STALL_MS` 配置，写进 worklog。
5. `bun run gates` 绿。
