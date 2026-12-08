<!-- change-id: 12-08T09-53-mutate-kick-deps-guard created: 2026-12-08T09:53:00.000+08:00 -->

# 钉住生产开单口子的装配

## 背景

12-08 合并的 `12-08T08-00-mutate-test-isolation` 把生产 `ticketPorts(host)` 的装配从 `cli` 挪到了进程入口 `bin.ts`，`cli` 只透传 `KickDeps`、缺省走 log-only。方向对，但评审指出：

`packages/mutate/src/bin.ts:25` 那一行装配**没有任何用例钉住**。删掉 `{ ticket: ticketPorts(host) }` 之后测试全绿，生产静默退化成「不开单、不通知」——变异测试照样会跑，只是红了没人知道。

现有 `test/cli.test.ts:122` 断言的是「缺省 log-only」，用例名却写「口子只在 bin.ts 装」，名字超出了断言范围。

## 范围

1. 把装配提成可测函数：`packages/mutate/src/cli.ts` 导出 `kickDepsOf(host)`（或同义命名），返回生产用的 `KickDeps`（含 `ticket: ticketPorts(host)`），`bin.ts` 调它。
2. 补用例：直接调 `kickDepsOf(host)`，用假 host 断言
   - 会写 spec 文件（`writeDocs` 落盘）；
   - 会调 `ledger.addTask` 且带上标题 / 正文；
   - 会发通知（`notify` 走到 `spawn`，用注入的 runner 计数为 1）。
3. 反证：把 `kickDepsOf` 里的 `ticket` 改成 log-only，新用例必须红；在 worklog 写明反证方式。
4. 顺手修 12-08 评审剩下的两条 nit（都在 `packages/mutate/test/`）：
   - `kick.test.ts:44-53,766` 的 `specDirsOf()` 读固定 `/tmp/does-not-matter`，同一条用例内 `toStrictEqual(before)` 恒真——改成对本用例 `root` 的 `docs/specs` 做快照；
   - `cli.test.ts:157`、`kick.test.ts:832` 的 `rmSync` 在断言之后，一红就留 temp 目录——挪进 `finally`。

## 不在范围

- 不改 `scripts/mutate-kick.ts`（评审说它当前无影响；要删壳另立单）。
- 不改版本号（版本由 merge 写）。
- 不动 `ticketPorts` 本身的形状。

## 验收

1. `bun run gates` 绿；`packages/mutate` 行覆盖不低于 98.2%。
2. 反证：`kickDepsOf` 的 `ticket` 换成 log-only 时新用例变红。
3. 新用例名与实际断言一致（不再写「只在 bin.ts 装」这种超范围的名字）。
