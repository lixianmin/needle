<!-- change-id: 11-29T15-12-logo-per-instance-sinks created: 2026-11-29T15:12:17.067+08:00 -->

# @needle/logo：按实例 / 按调用点选 sink

## 背景

同一进程里不同调用点需要不同落点（stdout / stderr / 文件 / 外部 sink），今天只能靠改全局单例：

- 根入口导出单例 `export const logo = newLogger({ sinks: [stdoutSink] })`（`packages/logo/src/index.ts:25`）。
- `Logger` 只有 `addSink`（`packages/logo/src/logo.ts:136`）与 `child()`（`packages/logo/src/logo.ts:131`，快照父 sink），
  没有「只让这个实例走某个 sink」的入口。`logo.addSink(...)` 是进程级副作用。

真实案例（foreman）：pi 扩展进程跑在宿主 TUI 里、stdout 是协议通道，为了不污染回执把全局 sink 换成 stderr，
导致同进程其它模块的 `logo.*` 一起改道；最后 foreman 干脆不在扩展进程里用 logo。

## 现状（读代码确认，两点与需求前提有关）

1. **`newLogger({ sinks })` 已经存在并从根入口导出**（`packages/logo/src/index.ts:4`），所以「建实例时选 sink」不是缺口。
   缺口是「在已有实例上派生带自己 sink 的实例」：`child()` 不接受 sink 参数，`addSink` 只能追加。
2. **per-instance sink 现在是坏的，不只是缺 API。** `LoggerState`（`packages/logo/src/logo.ts:216`）的 `buffer` / `timer`
   在父子间共享，而 `flush()` 用**当前调用者**的 `sinks` 数组写整批缓冲。后果：
   - 父打一条、子打一条、子 `flush()` → 父那条记录走进子的 sink 列表；子一旦 `removeSink(父的 sink)`，父的记录被静默丢弃。
   - 「谁先 flush 谁决定落点」，交错批次会串台。

   只加参数不修路由，新用例能过、foreman 那种真实用法仍然错，所以本单必须一起修。

## 范围

- `packages/logo/src/logo.ts`：`child` 增加第二个参数、新增 `sinks` 只读属性、缓冲项带归属 sink 列表、`flush` 按 sink 分组。
- `packages/logo/src/sinks/stderr.ts`（新增）：`stderrSink`。
- `packages/logo/src/index.ts`：导出 `stderrSink` 与 `ChildOptions` 类型。
- `packages/logo/test/logger.test.ts`、`packages/logo/test/entry.test.ts`、`packages/logo/test/stderr-sink.test.ts`（新增）。

## 非目标

- 不做 `newLogger({ sinkOf: (record) => Sink[] })`：per-record 路由要每批次分组、变异面大，两个真实案例用派生实例都能覆盖。
- 不改 `Sink` 类型签名（`(batch: readonly LogRecord[]) => void` 保持）、不改 `formatLine` / `parseLine` / 记录格式。
- 不引入新依赖；不改默认单例（仍 `stdoutSink`）。
- 不改 `disposed` 的家族语义（父 dispose 后子静默，见既有测试）。

## API

```ts
export interface ChildOptions {
  /** 显式给出时**替换**继承的 sink 列表；不给则沿用父级快照（今天的行为）。 */
  sinks?: readonly Sink[];
}

export interface Logger {
  /** 当前 sink 列表的快照（副本）。用于派生实例时叠加：`child({}, { sinks: [...l.sinks, extra] })`。 */
  readonly sinks: readonly Sink[];
  child(fields: Record<string, unknown> & { name?: string }, options?: ChildOptions): Logger;
  // 其余不变
}
```

语义：

- `child(fields)` —— 与今天一致：快照父级 sink 列表，之后父级增删不影响已存在的子实例。
- `child(fields, { sinks })` —— 用给出的列表**替换**继承列表。子实例只落这些 sink，父实例完全不受影响。
  叠加不是 `sinks` 的职责，调用方用 `logger.sinks` 拼。
- `logger.sinks` 返回副本数组，调用方 `push` / `splice` 改不动内部列表（内部仍用 `addSink` / `removeSink`）。
- `addSink` / `removeSink` 语义不变：只影响本实例之后的批次。

## 落点路由语义（本单的核心修法）

缓冲项从 `LogRecord` 改为 `{ record: LogRecord; sinks: readonly Sink[] }`，保存**该实例的 sink 数组引用**
（不逐条拷贝：日志路径每记录一次数组拷贝不值当）。因此 `addSink` / `removeSink` 对尚未 flush 的缓冲项同样生效，
与改前行为一致；已 flush 的批次不受影响。落点只由「记录属于哪个实例」决定，与「谁先 flush」无关。

`flush()`：

1. 整体换出缓冲（保持现有防重入做法）。
2. 按 sink 身份分组：顺序遍历缓冲项，对每条记录遍历其 sink 列表，把记录 append 进该 sink 的桶。
3. 按 sink 首次出现的顺序，每个 sink **调用一次** `sink(桶内记录)`。

这条语义保证：

- 每次 flush 中每个 sink 最多被调用一次，收到的记录 = 所有指向它的记录，且保持写入顺序。
- 父子共享缓冲不再串台：父 sink 只收到指向父实例的记录（子的快照列表里也有父 sink，所以子的记录也会到父 sink —— 与今天一致）。
- 子用 `child({}, { sinks: [own] })` 换掉父 sink 后，父 sink 收不到子的记录，父的记录也不会进 `own`。

`sink` 抛错的处理不变（`reportSinkError`，只提示一次）。

## stderrSink

`src/sinks/stderr.ts`，与 `stdoutSink` 同形态、同理由（能力探测放在调用时，不在模块初始化时快照）：

- 能同步写 `process.stderr.write` 时，整批拼一行一条、一次 `write`。
- 否则（浏览器 / Workers）逐条 `console.error(formatLine(record))`。
- 根入口导出 `stderrSink`；不得 import 任何 `node:` 模块（浏览器打包安全，`packages/logo/test/browser-safety.test.ts` 覆盖）。

## 测试（先写失败用例）

`packages/logo/test/logger.test.ts`：

1. `child({}, { sinks })` 替换：子只落新 sink，父 sink 收不到子记录；父的记录也不进子的新 sink。
2. 叠加：`parent.sinks` 可读，`child({}, { sinks: [...parent.sinks, extra] })` 之后 extra 只收到子记录。
3. 交错 flush：`parent.info("p")` → `child.info("c")` → `child.flush()`，父 sink 一次调用收到 `["p","c"]`，
   子独占 sink 一次调用只收到 `["c"]`（今天实现下第 3 条会红：父 sink 会收到子的列表里…且分组语义不成立）。
4. 子 `removeSink(父sink)` 后父缓冲记录不被吞：父 sink 仍收到父的记录。
5. `logger.sinks` 是副本：`(logger.sinks as Sink[]).push(x)` 之后 sink 调用数不变。

`packages/logo/test/stderr-sink.test.ts`：替换 `process.stderr.write` 断言整批一次写入且内容按行；
无 `process.stderr.write` 时逐条 `console.error`。

`packages/logo/test/entry.test.ts`：根入口导出 `stderrSink`。

既有用例（含 `dispose 与 child` 三例、`子 logger 加 sink 不影响父 logger`）必须全绿 —— 它们钉住现有调用方零改动可用。

## 门禁

`bun run build && bunx tsc --noEmit && bun test && bun run coverage && bun run example:typecheck && node test/smoke/node.mjs`
（`bun install` / `example:install` 在工作树内先就绪；变异测试 `bun run mutate` 走 §11 门禁，不在本单内联跑）。

## 风险

- `logger.sinks` 是新公开面：命名与 `LoggerOptions.sinks` 一致，避免再造同义词。
- 分组后 sink 调用次数变化：同一批里只要没有重复 sink 身份，调用次数与今天一致；有重复身份时今天会调用两次，新语义合并为一次。
  这是修 bug 的方向（同一 sink 收到两次同一批没有意义），在 CHANGELOG/注释里写清。
