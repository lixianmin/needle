# opencode jev A/B 性能对照（2026-12-29）

对象：opencode（Zen）provider 的 `jev-1.13-free`（免费，0 价目）与 `jev-1.16`（0.021/M 输入）。
协议：`typesafe-system-one` classifier，端点 `https://opencode.ai/inference/systemone/v1/systemone`，带 `x-opencode-session`。
方法：同一 prompt（SAG 判分风格：1 条 state + 2 个 bool 问题）、12 个样本、两模型交替顺序、串行执行、各预热 2 次；统计单次调用耗时（毫秒）与布尔判定一致率。密钥只从环境变量读，未落盘。

## 结果

| 模型 | 成功 | mean | p50 | p95 | min | max |
| --- | --- | --- | --- | --- | --- | --- |
| jev-1.13-free | 12/12 | 528 | 526 | 576 | 482 | 576 |
| jev-1.16 | 12/12 | 539 | 537 | 619 | 492 | 619 |

- 判定一致性（按概率 ≥0.5 归类）：24/24 相同。
- 两次独立运行结论一致（首次均值约 490–610 ms 区间，无失败）。
- 观测到的差别：`enough` 问题 jev-1.16 概率更高（约 0.69–0.75 vs 1.13-free 约 0.61–0.64），`relevant` 都在 0.92–0.94。
