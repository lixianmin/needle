## 任务组 1：API 与落点路由

1.1 先写失败用例：`packages/logo/test/logger.test.ts` 增加 spec「测试」一节 1~5 条（`child(fields, { sinks })` 替换 / 叠加 / 交错 flush / 子 removeSink 后父记录不被吞 / `logger.sinks` 是副本），跑 `bun test packages/logo/test/logger.test.ts` 确认至少「交错 flush」「替换」两条是红的。

1.2 `packages/logo/src/logo.ts`：新增 `ChildOptions`；`Logger.child` 接受第二参数并按「显式 sinks 替换、缺省快照」实现；新增只读 `sinks` 属性（返回副本）；缓冲项改为 `{ record, sinks }` 并改 `flush()` 为按 sink 分组、每个 sink 每次 flush 调用一次；同步修正 `Logger`/`LoggerOptions` 文档注释里关于 child 快照的表述。跑 1.1 全绿。

1.3 既有用例回归：`bun test packages/logo/test` 全绿，特别是 `dispose 与 child` 三例与 `子 logger 加 sink 不影响父 logger` 不得改断言。

## 任务组 2：stderrSink

2.1 先写 `packages/logo/test/stderr-sink.test.ts`（替换 `process.stderr.write` 断言整批一次写入、按行内容；无 `process.stderr.write` 时逐条 `console.error`），跑成红。

2.2 新增 `packages/logo/src/sinks/stderr.ts` 实现 `stderrSink`（不 import 任何 `node:` 模块），`packages/logo/src/index.ts` 导出 `stderrSink` 与 `ChildOptions`；`packages/logo/test/entry.test.ts` 增加根入口有 `stderrSink` 的断言。跑 `bun test packages/logo/test` 全绿。

## 交付前

- 跑门禁：`bun install && bun run example:install && bun run build && bunx tsc --noEmit && bun test && bun run coverage && bun run example:typecheck && node test/smoke/node.mjs`。
- 跑 `bun run mutate:diff`（相对 main 变动文件）确认没有新增存活突变体；新文件已在 `packages/logo/src/**/*.ts` glob 内，不需要改 stryker 配置。
- 根 `package.json` patch +1，并 `bun run version:sync` 同步到各包。
