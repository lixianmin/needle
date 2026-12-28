<!-- change-id: 12-28T22-02-got-mutation-timeout created: 2026-12-28T22:02:00+08:00 -->

# 12-28T22-02-got-mutation-timeout

## 现状
12-28 21:56 kick 的 got 配置又被 RSS 护栏杀（12307 MB > 12288）。连续多轮都是 got 配置涨到 8–12 GB。
`packages/got/test` 基线只跑 224 ms / 76 tests；`packages/got/src/webx/http.ts` 的 `run()` 有
`for (;;)` 重试循环与 `retriesLeft -= 1`。把减量变异成增量 / 条件恒真后，测试用的假 fetch 立即返回，
形成死循环疯狂分配，直到内存爆掉——`stryker.got.conf.json` 的 `timeoutMS` 是 30000 ms，看护 30 秒
才收走一个，两个并发 worker 叠到 12 GB，先撞护栏。

## 范围
- `stryker.got.conf.json`：`timeoutMS` 从 30000 降到 5000（基线 224 ms，留 20 倍余量；死循环 5 秒内被杀）。
- 不改 `concurrency`（保持 2）、不改 `mutate` 范围、不改阈值。

## 不做
- 不改 `packages/got/src` 代码（死循环是变异体，不是真实缺陷）。
- 不改 guard 默认（宿主 12288 保留）。

## 验收
1. JSON 合法、值按要求改；`bun run gates`、`bun run lint` 通过。
2. 下一次 kick 轮 got 配置不再触发 RSS 护栏（由合并后的 kick 验证）。
