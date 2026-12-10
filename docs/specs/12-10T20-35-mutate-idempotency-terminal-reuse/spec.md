<!-- change-id: 12-10T20-35-mutate-idempotency-terminal-reuse created: 2026-12-10T20:35:00.000+08:00 -->

# 幂等键与正文绑定：首单关闭后同键重开不再 422、不留孤儿 spec 目录

## 出处

`12-10T19-55-mutate-kick-ticket-robustness` 第 2 轮评审的 defer 条目（人类要求另开单接）：

> `packages/mutate/src/tickets.ts:openTicket`（配合 `idempotencyKeyOf`）— 幂等键只由去重键派生，而请求正文每轮都变
> （changeId / specPath / base→head）。`seenKey` 只查 `todo`/`doing`（`scripts/mutate-host.ts:36`），命中终态条目后
> `createLedger` 会拿同一个键发一个正文不同的请求；spec 出处已记录的 `422 idempotency_key_reused … 已用于另一次不同…`
> 正是这个形状。`survivors:` / `dryrun:` 跨 head 稳定，`lag:` 的正文还带 `rounds` / `mainHead`，所以第一张单关闭后
> 同一存活集 / 同一失败用例会一直 422，每轮还留下一个没有台账条目的孤儿 spec 目录（旧症状「目录建了、台账没条目」）。
> `openTicket` 的 `createLedger` 分支也没有 422 的兜底。

teacher 侧实证的 `422 idempotency_key_reused: Idempotency-Key p-9rj7j1pa:dryrun:ERROR Stryker ... 已用于另一次不同…`
是这个形状的第二个来源（第一处已在前一张单修掉：键非 ASCII）。

## 现状

- `idempotencyKeyOf(dedupeKey, project)` = `p-<可读前缀>:<sha16(project\0dedupeKey)>`，完全不含正文。
- `openTicket`：先 `seenKey`（只查 `todo`/`doing`）→ 未命中就 `writeDocs` 铸目录 → `createLedger(key)`。
- 首单关闭后同一去重键：`seenKey` 查不到终态条目 → 铸新目录 → `createLedger` 用同一键、正文不同（changeId 含新时间戳）→ 422；目录留着，台账没条目。
- `createLedger` 失败只有 `notOpened("ledger", …)` 一行痕，不回滚已写的目录，也不区分 422。

## 范围

### 1. 幂等键带与正文相关的成分

- 键的输入至少包含：去重键 + 这次 `createLedger` 请求的正文（或正文的稳定摘要）。
- 同一个请求重放（崩溃后重试、网络重放）必须仍得同一个键：正文相同即键相同。
- 键仍只含 ASCII、长度 ≤ 200，形态沿用 `p-<可读前缀>:<hex>`。
- 不影响去重查询：`findByDedupe` 仍按正文里的 `<!-- mutate-dedupe: … -->` 标记；键变化不能让 `todo`/`doing` 条目的去重失效。

### 2. 422 的兜底与孤儿目录

- `createLedger` 返回 422（或任何失败）时：不留下只含 spec/tasks、台账无条目的目录。
  先建台账、成功后再写文件，或失败时删掉刚写的目录——两条任选，但要能说清后一种删目录的边界（不许删既有目录）。
- 失败原因必须进 `kick.log` 与摘要把 422 与「连不上」分开写，便于人一眼看出是键冲突还是服务不可达。
- 首单关闭后同一存活集 / 同一失败用例再出现：**要能成功开新条目**（覆盖债复发该有新单），不再 422。

### 3. 测试（先写失败用例）

- `packages/mutate/test/tickets.test.ts`：同一去重键、正文不同（changeId 不同）→ 键不同；正文相同 → 键相同。
- `packages/mutate/test/tickets.test.ts`：`createLedger` 返回 422 → 目录不残留（或回滚），结果里 `step=ledger` 且原因含 422。
- `test/mutate-host.test.ts`：首单已关闭（`seenKey` 查不到）→ 新请求换键、不再复用旧键。

## 不在范围

- 不改 `findByDedupe` 的查询口径（body 标记）。
- 不改 foreman 服务的 422 判定逻辑。
- 不改 stryker 配置、不改 merge 的 kick 触发、不改版本号（merge 写）。

## 验收

1. 首单关闭后同存活集再开：不再 422，产生新条目或按去重命中，二者之一且有日志。
2. 崩溃重放（同正文同键）仍幂等：只一条条目。
3. 台账失败时不留孤儿 spec 目录。
4. 上述各有单测，先红后绿。
5. `bun run gates` 绿。
