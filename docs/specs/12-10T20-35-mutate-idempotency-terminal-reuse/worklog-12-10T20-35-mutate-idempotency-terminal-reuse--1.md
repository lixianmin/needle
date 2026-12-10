# worklog：幂等键与正文绑定、台账先建（任务组 1）

## 轮次 1（2026-12-10）

### 本轮做了什么

幂等键的指纹输入加上本次 `createLedger` 的正文；`openTicket` 改成先建台账、成功后再写文件；
台账失败的原因分成「幂等键冲突（422）/ 台账连不上 / 其它」三档，进 `kick.log` 与摘要。

### 关键判断与理由

1. **键输入用整份正文，而不是正文里挑出来的稳定字段。**
   `idempotencyKeyOf(project, dedupeKey, body)` → `p-<project>:<sha256(project\0dedupeKey\0body) 前 16 位>`。
   正文本身已含 spec 路径（其中的 changeId 带时间戳），这就是「首单关闭后同键 422」的根因：
   正文变了、键没变。绑整份正文最少的代码也最不容易漏字段——将来正文多一段，键自动跟着变。
   代价写明：同一分钟内的两次开单 changeId 相同 → 正文相同 → 键相同，这是「重放幂等」要的形状。
2. **`openTicket` 选「先建台账后写文件」（spec 给的两条里的第一条）。**
   另一条（先写文件、失败回滚目录）要额外记「哪些目录是本次铸的」才能不误删既有目录，
   等于再加一份状态。台账先行的边界写在代码注释里：反过来那一侧会留「有台账条目、没有 spec 目录」
   的反向孤儿，那种情况删目录也修不好条目，只留一行痕让人补文件。
   删掉孤儿目录这件事因此是构造性的：台账没成时一个文件都没写过。
3. **422 的识别靠宿主已有的原因文本**（`被拒（HTTP 422）` / `没回话`），不在包里重发请求。
   两处口径原本就是宿主写的，包里只做分类前缀：`幂等键冲突（…）` / `台账连不上（…）`；
   其余原因原样透出，既有断言与文案不变（`kick.test.ts` 的 `开单未完成（ledger）：开单口未注入：没有外发`
   仍是原文）。
4. **去重查询口径不动。** `seenKey` 仍用原始去重键，正文标记仍是 `<!-- mutate-dedupe: … -->`；
   变的只有 `Idempotency-Key` 头里的指纹。既有 `todo`/`doing` 条目照旧命中。
5. **一处既有用例的口径跟着改**（`kick.test.ts`「缺注入开单口」）：台账先行之后，台账没成时
   `writeDocs` 那一步不再被调用，`开单口未注入：spec 与 tasks` 的计数从 1 变 0。这是修复本身的行为，
   不是断言放松：同一测试仍钉住「去重与建条目各问一次」与摘要原文。

### 测试（先红后绿）

- `packages/mutate/test/tickets.test.ts`：
  - `idempotencyKeyOf` 的三条改成三参数，字面量按新指纹重算；
  - 新增「正文不同 → 键不同；正文相同 → 键相同」；
  - 新增「422 → step=ledger、原因含 422、`docs` 目录不存在、note 里带 422」；
  - 新增「连不上 → 原因含『台账连不上』且不含 422、同样不留目录」；
  - 新增「其它台账失败 → 原因原样透出」（分类的第三条分支）；
  - 新增「台账成功但写文件失败 → ledgerId 保留、step=docs」。
- `test/mutate-host.test.ts`：新增一个有状态假 foreman（同键不同正文回 422，同键同正文回同一 id）
  的端到端用例：首单关闭（查重只查 todo/doing）后同一存活集隔一分钟再来 → 换键、开新条目、
  两份 spec 都落盘；再加一条「同正文同键重放只一条条目」。
- 红：实现前 7 条失败（其中 1 条是既有字面量，3 条是新增键/正文断言，3 条是台账先行的顺序与分类）；
  实现后 39 pass / 0 fail（`tickets.test.ts` + `mutate-host.test.ts`）。

### 没做成的事与原因

- 没跑任何变异命令（`mutate` / `mutate:*` / `stryker` 都在 worker 面门禁里被拒），变异由 `merge` 的 kick 轮验证。
- 没动 `stryker.*.conf.json`、thresholds、foreman、`merge` 触发、`package.json` version。

### 门禁与测试结果

- 相关单测：`bun test packages/mutate/test/tickets.test.ts test/mutate-host.test.ts` → 39 pass / 0 fail；
  加 `kick.test.ts` / `cli.test.ts` 一起跑 → 94 pass / 0 fail（退出码 0）。
- `bun run build:mutate` → 退出码 0（`dist/` 跟着重建并提交）。
- `bun run gates:fast` → 退出码 0（1158 pass / 0 fail）。
- `bun run gates`（build → tsc → 全量 test → coverage → example:typecheck → smoke）→ 退出码 0；
  1158 pass / 0 fail；packages/mutate 行覆盖 98.32%。

### 交付 HEAD

见 `.delivered`（提交后写；短 sha 见文件内容）。

## 补记：worklog 写完后重跑快档门禁

- `bun run gates:fast`（`bun install` → `example:install` → `bun test`）→ 退出码 0（1158 pass / 0 fail）
