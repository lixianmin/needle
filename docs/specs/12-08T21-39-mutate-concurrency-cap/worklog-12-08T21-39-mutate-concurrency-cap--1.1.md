# worklog 12-08T21-39-mutate-concurrency-cap--1.1

## 2026-12-08 第 1 轮

### 本轮做了什么

`stryker.got.conf.json` / `stryker.shell.conf.json` / `stryker.mutate.conf.json` 的 `concurrency` 从 4 改成 2，
每份在 `concurrency` 后面加一个 `_comment` 字段，写明并发受 guard 的 8192 MB RSS 上限约束、调高前先实测单配置峰值 RSS。

### 关键判断与理由

- `_comment` 与同目录里的 `incrementalFile` / `tempDirName` 同级放在 JSON 根对象，紧跟 `concurrency`，
  便于和数值一起读。仓库已有同类未知键先例：got / shell 的 `thresholds_comment`、mutate 的
  `break_todo_comment`，而 got / shell 这两份配置在 2026-12-08 13:27 那轮 kick 里都被 Stryker 正常加载
  （跑到 51% / 4/2990 才被 guard 杀），说明根对象上的未知键 Stryker 不拒。
- 动三份、不动 `stryker.conf.json` 与 `stryker.logo.conf.json`：按 spec「这两份刚跑通，保持现状」。
- 不动 guard 的 `--rss-mb`、不动 `timeoutMS`：human 2026-12-08 已选「降并发」不抬上限，`timeoutMS` 在不在范围内
  spec 明写不在。

### 配置被 Stryker 接受的复核方式（dryRunOnly 被门禁拦下）

`bunx stryker run stryker.got.conf.json --dryRunOnly` 被 worker 面的资源闸拒掉（变异只能由 merge 触发），
所以改用等价的两步核对：

1. JSON 可解析：`node` 逐份 `require` 过，三份都出 `concurrency` 值。
2. 未知键可被接受：读 `node_modules/@stryker-mutator/core/schema/stryker-schema.json`，其根对象
   `additionalProperties` 为 `undefined`（未设 `false`，即允许额外键），`properties` 里没有 `_comment`；
   每份配置的「不在 schema 里的键」清单是：

   ```
   got    concurrency=2 unknownKeys=["$schema","_comment","thresholds_comment"]
   shell  concurrency=2 unknownKeys=["$schema","_comment","thresholds_comment"]
   mutate concurrency=2 unknownKeys=["$schema","_comment","break_todo_comment"]
   ```

   即 `_comment` 与已经在跑的 `thresholds_comment` / `break_todo_comment`、以及每份都有的 `$schema`
   属于同一类（根对象额外键），不触发 `ConfigError`。

3. 兜底证据：`packages/mutate/src/run.ts` 的 `readStrykerConfig()` 只读 `thresholds` / `mutate` /
   `incrementalFile` 等已知键，额外键被忽略；`packages/mutate/test/stryker-configs.test.ts` 全绿。

### 没做成的事与原因

- 没跑 dry run，也就没有拿到 Stryker 自己打印的「配置被接受」回执：worker 面不许跑变异命令，
  `bunx stryker ...` 被门禁拦下（拒因见上）。已按上面第 1、2 条做等价核对。
- 没有单配置跑完全程的耗时 / 峰值 RSS：那是 spec 验收第 2、3 条，跑在编排面，worker 不跑变异。
  shell / mutate 是否需要进一步降到 1，等 got 单配置的实测数出来再定。

### 门禁与测试

| 命令                                                                         | 结果                                               |
| ---------------------------------------------------------------------------- | -------------------------------------------------- |
| `bun run gates:fast`（`bun install && bun run example:install && bun test`） | 绿，1128 pass / 0 fail / 86 files / 21.75s         |
| `bun run test packages/mutate/test/stryker-configs.test.ts`                  | 绿，20 pass / 0 fail                               |
| `bunx stryker run stryker.got.conf.json --dryRunOnly`                        | 被资源闸拦下，未执行                               |
| `bun run gates:fast`（写 worklog 之后复跑）                                  | 绿，exit 0，1128 pass / 0 fail / 86 files / 21.66s |

### 交付 HEAD 短 sha

`488a3e9` 起是本轮的交付提交（worklog 落盘后无源码改动，复跑门禁仍 exit 0）；压成一条后的最终短 sha 见
worktree 根的 `.delivered`。

（`488a3e9` 是同一份内容的前一次 amend 前 sha；本轮收尾把 worklog 的退出码行与 prettier 格式一起 amend 进同一提交，
最终 sha 以 `.delivered` 为准。）
