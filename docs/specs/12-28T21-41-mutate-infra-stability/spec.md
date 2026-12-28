<!-- change-id: 12-28T21-41-mutate-infra-stability created: 2026-12-28T21:41:00+08:00 -->

# 12-28T21-41-mutate-infra-stability

## 现状（12-28 21:27–21:37 连续 5 轮 kick 没跑成）
1. `stryker.got.conf.json`：并发 2 时 RSS 达 8192–8667 MB，被 guard 的 8192 MB 上限杀（4 轮都是这个根因）。
   24GB+ 的机器上 8192 MB 站不住；包侧本就留了宿主覆盖口（`Host.guardPlan.rssMb`）。
2. `packages/mutate/test/guard-stall.test.ts:237`：`expect(run.elapsedMs).toBeLessThan(KILL_DEADLINE_MS)`
   （4000 ms）在负载下实测 4301 ms 偶发失败 → mutate 配置干跑 2 个失败 → 第 5 轮没跑成。

## 范围
- `scripts/mutate-host.ts` 的 `guardPlanOf`：`NEEDLE_MUTATE_RSS_MB` 未设时给默认 `rssMb: 12288`
  （32GB 机器上留足余量）；设了环境变量仍以环境变量为准；stallMs 不动。更新相关单测。
- `packages/mutate/test/guard-stall.test.ts`：把时限断言放宽到有负载余量的值（≥ 原值 1.5 倍且仍明显小于
  静默基线），必要时同步加长静默基线，保持「只能是被看护杀掉」的判据不丢。
- 重建 `packages/mutate/dist`（若涉及）。

## 不做
- 不改 `stryker*.conf.json` 的 concurrency / 阈值。
- 不改包本身默认 8192（只改 needle 宿主的覆盖值）。

## 验收
1. `bun run gates`、`bun run lint` 通过。
2. 单测钉住 guardPlanOf 新默认值与环境变量覆盖。
