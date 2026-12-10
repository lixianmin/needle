<!-- change-id: 12-10T19-55-mutate-kick-ticket-robustness created: 2026-12-10T19:55:11.245+08:00 -->

# 让 kick 开单在上游可用：合法幂等键、落后与没跑成也开单、每轮都落结论

## 出处

teacher 侧实证（三个仓都中），人类要求 needle 仓修上游：

- `开单未完成（ledger）：连不上 foreman（...）：Header 'idempotency-key' has invalid value`（20+ 次）。
- `422 idempotency_key_reused：Idempotency-Key p-9rj7j1pa:dryrun:ERROR Stryker ... 已用于另一次不同…`。
- `续跑：连续 3 轮仍落后（main 已到 …），交人` 分支直接 return，不开单。
- 非最终轮 failed（84.82% < break 85）落不进台账，只有最后一轮 facts 会开单。

## 现状（2026-12-10 已核实的代码）

- `packages/mutate/src/tickets.ts` 的 `idempotencyKeyOf` 只在 `length > 200` 时换成 sha256，**非 ASCII 原样进头**；`dryrun:` 键带失败用例名（中文 / 空格 / 冒号），HTTP 头层直接 400。
- `scripts/mutate-host.ts:434` 在拼 `Idempotency-Key` 时又加 `mutation-ticket:` 前缀，键的形态不受单点控制。
- `packages/mutate/src/kick.ts` 的 `watch`：`behind !== null` 时只 `appendSummaryLine` 然后 `return`，不开单、不通知。
- `watch` 只在循环结束后用 `last.facts` 调一次 `openTicket`；中间轮 `verdict=failed` 的事实被丢弃。
- 本仓 2026-12-08 两轮 kick 的实际失败原因就是键非法（`.git/mutate-cache/kick.log`），台账没条目。

## 范围

### 1. 幂等键规范化（必须首先修）

- 键只剩 ASCII 且长度可控：`p-<projectId>:<sha256(原始去重键) 前 16>`（形态按人类要求；`projectId` 从宿主台账配置取）。
- 规范化必须发生在**唯一一处**拼键的地方，调用方不能绕过；`mutation-ticket:` 前缀与 `idempotencyKeyOf` 的旧口径统一掉，不留两条路径。
- 同一原始键恒得同一结果；不同键不因截断相撞（16 位十六进制为下限，可更长，长度必须 ≤ 200）。
- 不改去重查询：`findByDedupe` 仍按正文里的 `<!-- mutate-dedupe: … -->` 标记查，键变化不能让既有条目失联。

### 2. 落后交人也开单

- `watch` 的 `behind !== null` 分支先开 / 追加一条台账，再返回；正文写根因行（连续几轮、main 到哪个 sha、最后跑的是哪个 sha）。
- 去重键独立前缀（建议 `lag:<head>` 或 `lag:` + 稳定指纹），不与 `survivors:` / `nocov:` / `dryrun:` 混用。

### 3. 每轮 failed / error 都落结论

- 每轮结束即判定，`verdict !== "passed"` 就 `openTicket`：同一去重键命中时 `appendRound`，不重复铸目录。
- 不允许「只有最后一轮 facts 开单」；续跑轮失败的结论不能因为后面还有一轮就丢掉。
- 通过轮仍然静默（不建单、不通知）。

### 4. 测试（先写失败用例）

- `packages/mutate/test/tickets.test.ts`：中文 / 空格 / 冒号 / 超长 / 正常键 → 结果匹配 `^[A-Za-z0-9:._-]{1,200}$`，同键恒同值。
- `packages/mutate/test/kick.test.ts`：连续 3 轮落后 → 有开单（或追加）且正文含根因行。
- `packages/mutate/test/kick.test.ts`：第一轮 failed、第二轮 passed → 第一轮仍落结论。
- `packages/mutate/test/kick.test.ts`：两轮 failed 且存活集相同 → 只开一条，第二轮追加一行。

## 不在范围

- 不改五份 `stryker*.conf.json` 的 `mutate` 范围与 `thresholds`。
- 不改 foreman 侧接口、不改 merge 的 kick 触发（detach、不等结论）。
- 不改 `kickMain` 的锁与自守逻辑。
- 不动版本号（merge 写）。

## 验收

1. 任意含非 ASCII / 空格 / 超长的去重键，进 `Idempotency-Key` 头的值只含 ASCII、长度 ≤ 200。
2. 落后交人分支开单（或追加）并带根因行。
3. 每轮 failed / error 都落结论；同存活集追加同一条目。
4. 上述三条各有单测，且先红后绿。
5. `bun run gates` 绿。
