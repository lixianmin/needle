<!-- change-id: 11-29T15-24-gates-script created: 2026-11-29T15:24:00.000+08:00 -->

# 把完整验收链接成单条 `gates` 命令

## 背景

`docs/01.memory.md:102` 记录的验收链是：

```
bun install && bun run example:install && bun run build && bunx tsc --noEmit && bun test && bun run coverage && bun run example:typecheck && node test/smoke/node.mjs
```

它只能手输。编排门禁的执行器把契约里那条命令**按空白切分后直接 spawn，不走 shell**（`orch/host/gates.ts:113`），
所以多步链写成 `contract.gates: "bun install && bun run coverage"` 会被 `/bin` 当成 `bun install && …` 的参数，
实测报 `error: unrecognised dependency format: &&`。

后果是今天的 `contract.gates = "bun run coverage"` 在**新 worktree / 落地树**里必然红：没有 `node_modules`，
`hono` / `mongodb` / `yaml` / `hucre/xlsx` 全部解析不到（评审临时树实测 14 fail / 9 errors）。而且它漏了
build / tsc / example:typecheck / smoke，本身就比验收链弱。

## 范围

- 根 `package.json` 新增两个脚本：
  - `"gates"`：上面那条完整链。
  - `"gates:fast"`：`bun install && bun run example:install && bun test`（评审用；够跑测试，不含 build / tsc / coverage）。
- `docs/01.memory.md` 的验收命令条目补一句：编排门禁是 `bun run gates` / `bun run gates --fast`，
  不再是 `bun run coverage` / `bun test`。

## 不在范围

- 不改 `.pi/orch.json`（本机配置，` .pi/` 在 `.git/info/exclude` 里，由编排者落地后手改）。
- 不改 `gates.yaml`（本仓没有这份文件；门禁真源在编排侧的契约）。
- 不动 CI / hook。

## 验收

1. `bun run gates` 在干净 worktree（先 `rm -rf node_modules` 不必，`bun install` 幂等）里退出码 0。
2. `bun run gates:fast` 退出码 0，耗时明显短于全档。
3. `package.json` 的脚本里不出现 `bun run coverage` 之外的新依赖。

## 风险

- 全档链跑一次约 1~2 分钟（含 coverage 13s、build、smoke），合并时每单多花这段时间；这是「门禁真的门禁」的代价。
