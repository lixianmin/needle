<!-- change-id: 12-08T10-24-logo-family-dispose created: 2026-12-08T10:24:00.000+08:00 -->

# logo：家族级 dispose + 三条遗留 nit

## 背景

`11-29T15-12-logo-per-instance-sinks` 的评审在收尾时留下一条 defer 与三条 nit，当时只做了 rebase 与版本，没有修。原文见
`docs/specs/11-29T15-12-logo-per-instance-sinks/worklog-11-29T15-12-logo-per-instance-sinks--1.1.md:196-215`。

## 范围

### 1. 家族级 dispose（defer，主项）

`packages/logo/src/logo.ts:378-394`：父子共用 `LoggerState`，但 `dispose` 只关**本实例** `sinks` 里 sink 的 close。
`child({}, { sinks: [createLarkSink()] })` 这类子实例独占的 sink，在「退出前调一次父 dispose」时永不 close，
lark / file / idb 的尾巴丢失。

修法：`LoggerState` 加家族级 sink 集合（子实例 addSink 时同时登记），`dispose` 遍历它调 close。
要求：同一 sink 只 close 一次；父 dispose 之后子实例再写日志的行为要明确（报错或丢弃，二选一并写测试）。

### 2. nit 1 —— `BufferedRecord` 注释自相矛盾

`packages/logo/src/logo.ts:183`：首句「记下**入缓冲那一刻**该实例的 sink 列表」与下一段「存引用而不是拷贝」冲突。
首句改成「记下该实例 sink 列表的引用」。

### 3. nit 2 —— 同一 sink 身份重复入桶

`packages/logo/src/logo.ts:252-262`：一条记录的 `sinks` 里同一 sink 出现两次（`sinks: [s, s]` 或重复 `addSink`）时，
记录被 append 进同一个桶两次，落盘出现重复行。spec「风险」说的「合并为一次」只兑现了调用次数。
修法：按 sink 身份去重后再分桶（不要只去重调用）。

### 4. nit 3 —— 用例标题收窄

`packages/logo/test/logger.test.ts:129`：标题里的「（含已缓冲的记录）」在本条用例里没有断言，
覆盖它的是紧随其后的新用例；标题收窄。

### 5. spec 措辞对齐（顺手）

`ChildOptions.sinks?: Sink[]` 与实现里的 `readonly Sink[]` 措辞不一致，同步一处。

## 不在范围

- 不改 `@needle/logo` 的对外 API 形状（新增家族级集合是内部状态）。
- 不动 stryker 配置；版本由 merge 写。
- 不修 `docs/specs/11-29T15-12-...` 下的历史 worklog。

## 验收

1. 新用例：子实例独占 sink，调父 `dispose()` 后该 sink 的 `close` 被调用恰好一次（现有实现下必须红）。
2. 新用例：同一条记录的 `sinks` 里有重复身份时，落盘只有一行。
3. `bun run gates` 绿；`packages/logo` 行覆盖不低于现状（`bun run coverage` 逐包打印）。
4. 变异：`packages/logo` 已有 `stryker.logo.conf.json`，本轮新增分支（家族级集合、去重）必须能被测试杀掉，
   跑 `bun run mutate --only packages/logo/src/logo.ts` 确认新增存活体为 0（编排面执行，worker 不跑）。
