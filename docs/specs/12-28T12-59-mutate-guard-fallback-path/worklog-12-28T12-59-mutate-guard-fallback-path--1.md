# worklog：12-28T12-59-mutate-guard-fallback-path--1

## 本轮做了什么

- `packages/mutate/src/run.ts`：`packagedGuard(moduleUrl?)` 按 `./guard.js`、`./guard.ts`、
  `../src/guard.ts` 顺序找护栏脚本，返回 `{ path, reason }`；全部不存在时给原因而不是一个不存在的路径。
- `runStryker`：护栏脚本缺失时不 spawn，返回 `status: null` 与带原因的 `spawnError`；
  显式传入的护栏脚本不存在时也走同一条「没跑成」回执。
- `packages/mutate/test/lock-run.test.ts`：补三种情形单测（dist 有 `guard.js` 优先用它 /
  dist 缺 `guard.js` 回退 `../src/guard.ts` / 都没有返回原因），以及 `runStryker` 缺失护栏不启动的单测。
- `packages/mutate/dist/run.js`、`dist/run.d.ts`：由 `bun run build:mutate` 重建。

## 关键判断与理由

- `packagedGuard` 返回结构化结果而不是只改回退路径：调用方需要区分「拿到路径」与「找不到」，
  找不到时才能不 spawn stryker 并留下可读原因。
- 保留 `./guard.ts` 作为第二候选：源码态下模块 URL 在 `src/`，`./guard.ts` 就是 `src/guard.ts`；
  dist 态下再退到 `../src/guard.ts`，覆盖 `dist` 重建窗口。
- 非法 `guardPlan` 的校验仍放在护栏路径解析之前，保持「参数写坏就抛」的既有契约。

## 没做成的事与原因

- 未跑任何变异命令（交 `merge` 的 kick 轮验证）。

## 门禁与测试结果

- 相关单测：`bun run test packages/mutate/test/lock-run.test.ts test/mutate-host.test.ts`
  → 72 pass / 0 fail，退出码 0。
- `bun run build:mutate` → 退出码 0。
- `bun run gates:fast` → 1523 pass / 0 fail（107 files），退出码 0。

## 写完 worklog 后的门禁

- `bun run gates:fast` → 1547 pass / 0 fail（109 files），退出码 0。

## 交付 HEAD 短 sha

见 `.delivered`。
