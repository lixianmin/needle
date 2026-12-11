# worklog：stryker 车道的 guard 门限可由宿主配置

## 2026-12-12 第 1 轮

### 本轮做了什么

- `packages/mutate/src/host.ts`：新增 `GuardPlanOverride`（`rssMb?: number` / `stallMs?: number`），
  `Host` 增加可选 `guardPlan?: GuardPlanOverride`。
- `packages/mutate/src/run.ts`：新增 `strykerGuardPlan(override?)`——把覆盖合到
  `STRYKER_GUARD_PLAN` 上；`runStryker` 多一个可选第四参 `guardPlan`，合成后的计划既交给
  `guardArgv`，也用于 `GUARD_STALL_EXIT` 那句 `spawnError`（日志里的秒数与真正生效的 `--stall-ms`
  必须是同一个值）。覆盖沿 `runStryker ← runConfig ← runMutationOutcome ← runMutation ← mutateMain`
  逐层透传，`mutateMain` 与 `runKick` 都取 `host.guardPlan`。
- `packages/mutate/src/kick.ts`：`kick` 的缺省 mutate 口子也把 `host.guardPlan` 传下去。
- `scripts/mutate-host.ts`：新增 `guardPlanOf(env)`，`makeHost` 把它挂到 `Host.guardPlan`。
- 测试（先红后绿，见下）：`packages/mutate/test/lock-run.test.ts` 加 5 条（缺省回归 / 双字段覆盖 /
  单字段覆盖 / 非法值抛 / 覆盖后 `spawnError` 用生效的 stallMs），`test/mutate-host.test.ts`
  加 3 条（env 未设 / 合法 / 非法）。
- 重新构建并提交 `packages/mutate/dist/{host.d.ts,run.d.ts,run.js,kick.js}`（`bun run build:mutate`）。

### 本仓宿主的两个环境变量（teacher 侧照抄宿主模板即可用）

| 变量                     | 单位         | 含义                                          | 未设时的缺省         |
| ------------------------ | ------------ | --------------------------------------------- | -------------------- |
| `NEEDLE_MUTATE_RSS_MB`   | MB（兆字节） | stryker 整棵进程树的 RSS 上限，超过即杀整棵树 | `8192`               |
| `NEEDLE_MUTATE_STALL_MS` | 毫秒         | 多久没有任何新输出就判死并杀树                | `1200000`（20 分钟） |

- 未设就不传对应字段（走缺省）；设了就必须是正整数，`0` / 负数 / 小数 / 非数字（含空串）在跑轮开始时抛，
  消息形如 `guardPlan.rssMb 需要正整数，收到 "abc"`——不静默回落。
- 只影响 stryker 车道：`GUARD_DEFAULT_PLAN` / `WATCHDOG_RSS_LIMIT_MB` / `WATCHDOG_STALL_MS` 一字未改。
- teacher 的现场（8243 MB 顶到 8192 MB、90% 被杀）用 `NEEDLE_MUTATE_RSS_MB=12288` 即可；它们那套
  每 10 s 一行的 progress reporter 不能被 `--stall-ms` 顶替，因为那条报的是「有输出」而不是阈值。

### 关键判断与理由

- **覆盖走 Host 而不是再开一组 CLI 开关**：`--rss-mb` / `--stall-ms` 已是看护自己的开关，宿主本来就
  在装配 `Host`，多一条开关会让「谁决定阈值」有两个答案。豁免：`scripts/mutate-host.ts` 是唯一装配点。
- **校验只写一处（包里）**：宿主的 `guardPlanOf` 只做 `Number(...)` 转换，不重复判一遍。两处判定到头来
  只会修好一处；而把坏值留给包里，抛点就在拼 argv 之前，跑轮一开场就红。
- **`match` 用 `Number.isInteger(v) && v > 0`**：`Number("")` 是 `0`、`Number("abc")` 是 `NaN`、
  `Number("1.5")` 是 `1.5`，三者都被同一条判据拦住，宿主不必自己区分「没设」与「设成空串」。
- **`strykerGuardPlan` 不用 `??` 混字段**：`{ ...缺省, ...(x === undefined ? {} : {字段}) }`
  才能保证「只换给了的那个字段」，另一个继续走缺省（用例 `给一个字段` 钉住）。
- **`spawnError` 跟着生效计划走**：原先写死读 `STRYKER_GUARD_PLAN`，覆盖后会把 1200s 印成放弃原因，
  与真正生效的 `--stall-ms` 不一致——正是 `STRYKER_GUARD_PLAN` 注释里说的那种「报一个从没生效过的秒数」。
- **不做按测试规模换算**（spec §3）：突变体数不是可靠的 RSS 预测输入，自动换算给出的阈值看似合理、
  实则危险；缺省保持保守，要更大规模由宿主显式给值。
- **不改缺省常量、不改判定口径、不动 foreman、不动 `package.json` version**（留给 merge）。

### 没做成的事与原因

- 没有真跑一轮变异（worker 不许跑 `mutate*` / `stryker`）：行为由假看护脚本落盘 argv 的用例覆盖，
  真车道由 `merge` 那次 kick 轮验证。
- 没有在本仓实测一次 `NEEDLE_MUTATE_RSS_MB` 的端到端（会起真 stryker）；`guardPlanOf` + `runStryker`
  两段各有用例，接缝在 `makeHost` 的那一行。

### 门禁与测试结果

| 命令                                                                                    | 退出码 | 结果                                                                                                          |
| --------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------- |
| `bun run test packages/mutate/test/lock-run.test.ts test/mutate-host.test.ts`（实现前） | 1      | 5 fail（4 条新用例 + 覆盖后 `spawnError` 一条），1 error（`guardPlanOf` 尚未导出）→ 先红                      |
| `bun run test packages/mutate/test/lock-run.test.ts test/mutate-host.test.ts`（实现后） | 0      | 67 pass / 0 fail，175 expect，2 files                                                                         |
| `bunx tsc --noEmit`                                                                     | 0      | 无输出                                                                                                        |
| `bun run gates:fast`                                                                    | 0      | 1195 pass / 0 fail，88 files（22.8 s）                                                                        |
| `bun run gates`（全档，2 次）                                                           | 0      | 1195 pass / 0 fail；覆盖率 got 93.07 / honox 99.40 / logo 95.72 / mutate 98.01 / shell 91.03；`node smoke ok` |

交付 `HEAD` 短 sha：本文件与代码同一次提交，sha 见 worktree 根的 `.delivered`。

## 2026-12-12 第 2 轮

### 本轮做了什么

- 收 nit1：`positiveInt` 的报错正文从 `JSON.stringify(value)` 改成 `String(value)`
  （`packages/mutate/src/run.ts`），宿主把环境变量写成 `abc` 时现在印 `收到 NaN`，不再是 `收到 null`。
- 收 nit2：`test/mutate-host.test.ts` 新增一条把整句钉死的用例——`NEEDLE_MUTATE_RSS_MB=abc` →
  `guardPlan.rssMb 需要正整数，收到 NaN`（原来只钉 `/guardPlan\.rssMb/`，`JSON.stringify` 那个变异体存活）。
- `packages/mutate/dist/run.js` 随 `bun run build:mutate` 重建。

### 关键判断与理由

- 选 `String(value)` 而不是「让 `guardPlanOf` 带原始串下来」：原始串要把 `Host.guardPlan` 的字段改成
  `number | string`，覆盖口从此有两种类型，校验点也会裂成两处；`String(NaN)` 已经让读者看出「这里收到的
  不是数字」，而环境变量名本身在消息的前半段（`guardPlan.rssMb`）与 worklog 的变量表里都能对上。
- 断言写成整句而不是正则：正则只钉字段名时，报错正文里的任一取值方式（`JSON.stringify` / `?? ""` /
  去掉「收到」两个字）都活得下来；整句才把「这一句是要给人读的」这件事钉住。

### 没做成的事与原因

- 没有真跑变异轮验证该突变体被杀（worker 不许跑 `mutate*`），由 merge 的 kick 轮验证。

### 门禁与测试结果

| 命令                                                                                      | 退出码 | 结果                                      |
| ----------------------------------------------------------------------------------------- | ------ | ----------------------------------------- |
| `bun run test test/mutate-host.test.ts`（改源码前）                                       | 1      | 新增那条 fail（印的是 `收到 null`）→ 先红 |
| `bun run test packages/mutate/test/lock-run.test.ts test/mutate-host.test.ts`（改源码后） | 0      | 68 pass / 0 fail，174 expect，2 files     |
| `bun run build:mutate`                                                                    | 0      | `dist/run.js` 一行改动随之落盘            |
| `bun run gates:fast`                                                                      | 0      | 1196 pass / 0 fail，88 files（26.3 s）    |
| `bun run gates`（全档）                                                                   | 0      | 见下方第二轮复核                          |

## nit

- nit1（`packages/mutate/src/run.ts:306`）：`JSON.stringify(NaN)` 印成 `null`，读者看不出自己设的是 `abc`
  ——本轮已修（改 `String(value)`）。
- nit2（`test/mutate-host.test.ts:486`）：非法值只钉字段名，`positiveInt` 里 `JSON.stringify` 的变异体会存活
  ——本轮已修（新增整句断言，含「收到 NaN」）。
