<!-- change-id: 12-28T12-59-mutate-guard-fallback-path created: 2026-12-28T12:59:00+08:00 -->

# 12-28T12-59-mutate-guard-fallback-path

## 现状
12-28 12:57 的 kick 没跑成，五个配置的 stryker 日志都是同一行：
`error: Module not found "/Users/xmli/me/code/needle/packages/mutate/dist/guard.ts"`。

根因：`packages/mutate/src/run.ts` 的 `packagedGuard()` 先找 `./guard.js`（相对 `import.meta.url`），
不在就退回 `./guard.ts`。这行只对源码态（`src/run.ts`）成立；跑的是 `dist/run.js` 时，
`.merge` 落地后 `dist` 正在重建的窗口里 `dist/guard.js` 暂时不存在，退回的就是不存在的 `dist/guard.ts`，
护栏起不来，stryker 一行没跑。
（同一秒 `dist` 在 12:57:09 重建完，12:57:08 启动的 kick 正好落在窗口里。）

## 需求
`packagedGuard()` 在 `dist/run.js` 下缺失 `dist/guard.js` 时，回退到 `../src/guard.ts`（若存在）；
源码态仍回退 `./guard.ts`。找不到任何候选时返回原因而不是一个不存在的路径。
同时让 `kick` 在护栏脚本不存在时不要启动 stryker（当作「没跑成」可直接读懂的 error），而不是把
stryker 拉起来吐 Module not found。

## 范围
- `packages/mutate/src/run.ts`（`packagedGuard` 与 `runStryker` 的护栏路径选择）
- 对应单测；`bun run build:mutate` 更新 dist

## 验收
1. 单测覆盖三种情形：`dist/guard.js` 存在 → 用它；`dist/guard.js` 缺失但 `../src/guard.ts` 存在 → 用 src 路径；两者都无 → 本轮按「没跑成」返回（不 spawn）。
2. `bun run build:mutate` 通过，`bun run gates` 全绿，`bun run lint` 0 error 0 warning。
