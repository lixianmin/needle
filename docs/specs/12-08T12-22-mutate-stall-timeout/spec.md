<!-- change-id: 12-08T12-22-mutate-stall-timeout created: 2026-12-08T12:22:00.000+08:00 -->

# 变异作业卡死时的无进展超时

## 现象

2026-12-08：teacher 的变异作业（`needle-mutate kick`，pid 31757）跑了 **2 小时 14 分**，之后整棵进程树全部 `0.0% CPU`：
guard（`packages/mutate/dist/guard.js`）、`stryker`、两个 `child-process-proxy-worker` 全部静止。
它持着全机单槽锁 `mutation.lock`（靠心跳续期，永不自然过期），
needle 的 kick 连续三次被「已有作业在跑」挡掉，变异停摆两小时。同一时刻 teacher 的 `reports/` 下只有前一天的旧目录，本轮没有任何产物。

## 根因

`packages/mutate/src/run.ts:298` 起 stryker 时用 `{ ...GUARD_DEFAULT_PLAN, label: "stryker", timeoutMs: 0 }`——
**作业级超时是 0，即无超时**。guard 只在内存超限（`rssMb`）时杀进程，卡住不算超限，
于是 stryker 一挂就无限期挂着，锁也一直续着。

## 范围

1. **无进展超时**：guard 增加「多久没有任何新输出就放弃」的判据（与现有 `timeoutMs` 的总时长上限不同）。
   - 实现口径：从子进程的 stdout/stderr 读到新字节就重置计时；超过 `stallMs` 无输出即杀掉整棵树并退出非零。
   - 默认值取 20 分钟（一轮变异体通常几分钟内就有输出；20 分钟无输出已可判死），可由 `--stall-ms` 覆盖，`0` 表示关闭。
2. **放弃原因要留痕**：kill 后写一行到 `watchdog.log`，`kick.log` 记「本轮未跑成：<原因>」，走既有的「未跑成」处置
   （不开「分数低」那种单，只留根因）。
3. **锁必须释放**：`kickMain` 在 `runRound` 返回后无论结论如何都释放租约；确认超时退出走的是同一条 `finally`。
4. 测试：用假子进程注入（不真起 stryker）钉住三条——
   - 持续有输出时不触发；
   - 超 `stallMs` 无输出时杀树并返回非零；
   - `stallMs = 0` 时不触发。

## 不在范围

- 不改 stryker 的 `timeoutMS`（那是单个变异体的超时，另一回事）。
- 不改全机单槽锁的语义（这次锁的行为是对的，错在没有放弃机制）。
- 不动 foreman 侧。

## 验收

1. 新用例三条（见范围 4），删掉 stall 判据时必须变红。
2. `bun run gates` 绿；`packages/mutate` 行覆盖不低于现状（98.2%）。
3. 手工验证：起一个只 `sleep 3600` 的假命令走 guard，`--stall-ms 2000` 下 2 秒后被杀并留下日志行。
