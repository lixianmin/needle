<!-- change-id: 12-08T08-00-mutate-test-isolation created: 2026-12-08T08:00:00.000+08:00 -->

# 堵住测试能走到真实开单 / 通知的洞

## 现象

2026-12-07 三次出现：编排会话收到十几条同样的消息

```
变异没跑成：读 stryker.conf.json：ENOENT: no such file or directory,
open '/tmp/does-not-matter/stryker.conf.json'。
spec：docs/specs/12-07T14-54-mutation-survivors-aaaaaaaaaaaa-cf0066/spec.md。
建议动作：worker_start（changeId …，taskRef 1，ledgerId t-1）
```

`/tmp/does-not-matter` 是 `packages/mutate/test/cli.test.ts:26`、`diff.test.ts:14` 里 fakeHost 的假根目录。
每次触发都带一个新 changeId，说明开单流程真的跑了（铸 id、写 spec、发通知）。

## 根因

`packages/mutate/src/tickets.ts:308` 的 `ticketPorts()` 是**生产口子**：去重与开单走宿主台账，
文件落到仓库里，通知走 `paseo send`。`kickMain` 默认拿它。

变异测试时，Stryker 把源码替换成变异体再跑 `bun test packages/mutate/test`；某个变异体把
「测试里不该发通知」那道判断翻成真，测试于是走了生产口子，真的发 `paseo send`、真的写 spec 目录。

所以这不是「测试自己乱跑」，是**测试依赖了一道会被变异体翻掉的运行时判断**——
护栏靠 if 判断，等于没有护栏。变异测试存在的意义就是翻这种判断。

## 范围

1. **把生产口子从默认路径上摘掉**：`kickMain` / `runRound` 不允许在未显式注入时构造
   `paseo send` 端口。缺注入时走一条「只记录、不外发」的默认实现（写一行到 `kick.log` 即可），
   生产入口（`bin.ts` → `cli.ts` 的 `kick` 子命令）显式传入 `ticketPorts()`。
2. **测试侧加硬断言**：新增一条用例，跑一遍 kick 的开单分支，断言
   - 进程内没有起过任何子进程（`paseo send` 走的是 `spawnSync`，用注入的 runner 计数为 0 钉住）；
   - 没有写任何以 `/tmp/does-not-matter` 为根的 spec 文件；
   - 台账端口收到的调用次数与预期一致（不是 0 次的静默跳过）。
3. **变异体翻不动它**：口子必须是构造参数（对象引用），不能是靠 `if (isTest)` 之类的运行期判断。

## 不在范围

- 不改 `@needle/mutate` 的台账 / KV / git 端口形状。
- 不改 foreman 侧（那边「把 host 收进本体」是另一单）。
- 不动 `mutate:kick` 的合并期触发逻辑。

## 验收

1. 复现：在 `packages/mutate` 上跑一轮变异（编排面执行，`--mutate 'packages/mutate/src/tickets.ts'`），
   期间编排会话不收到任何 `paseo send` 通知。
2. 新用例在「删掉注入、回到默认生产口子」的改动下必须变红（反证）。
3. `bun run gates` 绿，`packages/mutate` 行覆盖不低于现状（98.22%）。
