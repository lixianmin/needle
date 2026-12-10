# worklog：kick 开单健壮性（任务组 1 + 2）

## 轮次 1（2026-12-10）

### 本轮做了什么

三处缺陷按 TDD 修完：幂等键统一成 `p-<project>:<sha256 前 16>`、`watch` 每轮没过即落结论、落后交人另开一张 `lag:` 单。

### 关键判断与理由

1. **幂等键的唯一拼键点放在 `ticketPorts(host).createLedger`，不在宿主脚本。**
   包里能拿到 `host.ledger.project`，宿主只把 `input.idempotencyKey` 原样放进 `Idempotency-Key` 头；
   `scripts/mutate-host.ts` 里原来的 `mutation-ticket:${dedupeKey}` 删掉。理由：spec 要求「调用方不能绕过」，
   键形态留在宿主就还是多仓各拼一处。
2. **正文标记保持原始去重键。** `LedgerPort.addTask` 多了一个可选字段 `idempotencyKey`，
   `dedupeKey` 继续负责正文里的 `<!-- mutate-dedupe: … -->`。若两处都换成指纹，`findByDedupe` 就再也
   命中不了切换前已经开好的条目（spec「键变化不能让既有条目失联」）。
3. **落后单不复用「未过」单的文案。** `TicketFacts` 加了可选 `lag: {rounds, mainHead}`：
   去重键 `lag:<最后跑的 head>`、标题「变异续跑落后：连续 N 轮仍落后（main 已到 …，最后跑的是 …）」、
   标签 `["mutation","lag"]`、tasks 首条改成「让看护者跟上 main」。理由：落后轮可能是 passed，
   套「变异未过：分数 90%」会自相矛盾，也会把 worker 引去补断言。
4. **每轮开单 + 落后开单可以同时发生。** 最后一轮没过且落后时是两条条目（一条结论、一条落后）。
   两类事实不同，合并会把「这一轮没过」和「看护者追不上 main」压成一句读不出因果的话。
5. **通过轮完全静默**（沿用原口径），只有落后这一支会为通过轮开单。

### 没做成的事与原因

- 无。变异不在本包验证范围内（由 `merge` 的 kick 轮跑）；本轮没有跑任何变异命令。

### 门禁与测试结果

- 相关单测（`bun test packages/mutate/test/tickets.test.ts packages/mutate/test/kick.test.ts test/mutate-host.test.ts packages/mutate/test/mutation-ticket.test.ts packages/mutate/test/cli.test.ts`）：
  140 pass / 0 fail，退出码 0（先红：8 fail → 实现后全绿）。
- `bunx tsc --noEmit`：退出码 0。
- `bun run gates`（build → tsc → 全量 test → coverage → example:typecheck → smoke）：退出码 0；1141 pass；packages/mutate 行覆盖 98.26%。
- `bun run gates:fast`（worklog 写完后重跑）：见文末补记。

先红后绿的证据：实现前跑这三个用例文件得 8 fail——`idempotencyKeyOf` 三条、`createLedger` 幂等键一条、
`ledgerPort` 头的值一条、`watch` 三条（落后 / 第一轮 failed 后第二轮 passed / 两轮同存活集）。

### 交付 HEAD

见 `.delivered`（提交后写；短 sha 见文件内容）。

## 补记：worklog 写完后重跑快档门禁

- `bun run gates:fast` → 退出码 0（1141 pass / 0 fail）

---

## 轮次 2（2026-12-10，返修第 1 轮评审）

### 本轮做了什么

把 lag 单的**单子本体**也换到「落后」口径（spec / tasks / 目录名 / 追加行），并修掉两条 nit。

### 关键判断与理由

1. **lag 走独立渲染，而不是给「未过」那份加分支。** `specTextOf` / `tasksTextOf` / `ticketBodyOf`
   各自拆成 `failure*` 与 `lag*` 两份：lag 那份没有 `## 存活文件`、没有「补断言 / Stryker disable」、
   没有复制命令，换成 `## 处置`（让看护者跟上 main 后再踢一轮）。理由：两类单的处置动作不同，
   合成一份就总会有一半句子说错。
2. **`ticketSlugOf` 改成 `mutation-<survivors|lag>-<head>-<指纹>`**，`roundLineOf` 对 lag 输出
   `- <时间> 落后：连续 N 轮…`，不再写分数与存活文件条数。
3. **工程 id 也进幂等键指纹**（`sha256(project + "\u0000" + dedupeKey)` 前 16 位）：可读前缀仍会
   把 `工程 1` 与 `工程-1` 都压成 `工程-1`，但指纹不同，两个工程不再撞同一个键。
4. **`watch` 的 JSDoc 按现状改写**：开单成功就通知，续跑轮也会通知；通过轮本身静默，只有落后那一支
   连通过轮也开单。

### 没做成的事与原因

- 无。仍未跑任何变异命令（由 `merge` 的 kick 轮验证）。

### 门禁与测试结果

- 相关单测（`bun test packages/mutate/test/mutation-ticket.test.ts packages/mutate/test/kick.test.ts packages/mutate/test/tickets.test.ts test/mutate-host.test.ts packages/mutate/test/cli.test.ts`）：
  147 pass / 0 fail，退出码 0（先红：9 fail → 实现后全绿）。
- `bunx tsc --noEmit`：退出码 0（先 `bun install --force` 把 `node_modules/@needle/*` 从上一轮评审树
  重新指回本 worktree：旧软链指向已删的 review-tree，tsc 报找不到 `@needle/*`）。
- `bun run gates`：退出码 0；1148 pass；packages/mutate 行覆盖 98.30%。
- `bun run gates:fast`（worklog 写完后重跑）：见下一节。

先红的 9 条：`specTextOf` / `tasksTextOf` / `ticketBodyOf` / `ticketSlugOf` / `roundLineOf` 的 lag 口径
5 条、kick 的落后单 1 条、`idempotencyKeyOf` 形状与工程 id 相撞 2 条、`createLedger` 幂等键字面量 1 条。

### 交付 HEAD

见 `.delivered`。

## nit

- 第 1 轮 nit 2（`watch` JSDoc 自相矛盾）：已修。原文「续跑不通知任何人」删掉，改成「开单成功会通知
  编排者，续跑轮也一样」，并补一句「通过轮本身静默，落后这一支例外」。
- 第 1 轮 nit 3（`idempotencyKeyOf` 工程 id 压成同一前缀）：已修。工程 id 进指纹，新增用例
  「工程 id 只差一个非法字符：指纹不同」。

## 补记（轮次 2）：worklog 写完后重跑快档门禁

- `bun run gates:fast` → 退出码 0（1148 pass / 0 fail）

---

## 轮次 3（2026-12-10，返修第 2 轮评审）

### 本轮做了什么

落后单的通知不再建议 `worker_start`；`TicketFacts.verdict` 保真（不再把 `passed` 写成 `failed`）；
`idempotencyKeyOf` 的 JSDoc 跟实现对齐；补一条 `findByDedupe` 的真往返用例。

### 关键判断与理由

1. **落后单的通知只写「让看护者跟上 main 后再踢一轮」，不带 `worker_start` / `taskRef`。**
   spec 自己就写了「由编排者 / 人类执行」，通知再叫派 worker 就是自相矛盾的指令，worker 跑一遍
   gates 勾掉就能关单，落后没处置、台账却已解决（评审第 3 轮 blocking）。具体实现拆成
   `lagNotifyPromptOf`，主函数只负责分流。
2. **verdict 保真，而不是让每个消费方自己提防。** `TicketFacts.verdict` 改成
   `"passed" | "failed" | "error"`，`pickedFactsof` 不再做 `passed → failed` 的假转换；
   `VERDICT_TEXT` 补齐 `passed: "通过"`，使每一处索引都是全的。理由：假 verdict 要求每个新增消费方
   都记得先看 `lag`，漏一处就印「变异未过」（评审 nit 3）。
3. **`findByDedupe` 的往返用「上一轮真写出去的正文」喂回去。** 第二轮把第上一轮 `addTask` 的
   `body` 原样作为台账回执，验证原始去重键能命中那个标记；这比单看 `dedupeKey` 字段强：它同时
   锁住「标记由哪个字段写」与「查重按哪个键查」（评审 nit 5 / tasks 1.3）。

### 没做成的事与原因

- 评审 `### defer`（幂等键与正文不一致导致终态后同键 422）**未修**：它超出本单「开单健壮性」的范围，
  且涉及 `openTicket` 与 foreman 侧语义，已交回编排者另开单。

### 门禁与测试结果

- 相关单测（`bun test packages/mutate/test/mutation-ticket.test.ts test/mutate-host.test.ts packages/mutate/test/kick.test.ts packages/mutate/test/tickets.test.ts packages/mutate/test/cli.test.ts`）：
  150 pass / 0 fail，退出码 0（先红：2 fail——verdict 保真、lag 通知不含 `worker_start`）。
- `bunx tsc --noEmit`：退出码 0（重跑 `bun install --force` 修好 `node_modules/@needle/*` 的悬空软链：
  上一轮评审树被删后，软链指向不存在的目录）。
- `bun run gates`：退出码 0；1151 pass；packages/mutate 行覆盖 98.31%。
- `bun run gates:fast`（worklog 写完后重跑）：见下一节。

### 交付 HEAD

见 `.delivered`。

## nit（轮次 3 收列）

- 第 2 轮 nit 3（`pickedFactsOf` 把 passed 写成 failed）：已修。`verdict` 保真，`VERDICT_TEXT` 补齐 `passed`。
- 第 2 轮 nit 4（`idempotencyKeyOf` JSDoc 与实现漂移）：已修。文档写成
  `sha256(project + "\0" + 原始去重键) 前 16 位`。
- 第 2 轮 nit 5（缺 `findByDedupe` 往返用例）：已修。新增「往返：addTask 写的标记能被 findByDedupe 用原始去重键命中」。

## 补记（轮次 3）：worklog 写完后重跑快档门禁

- `bun run gates:fast` → 退出码 0（1151 pass / 0 fail）
