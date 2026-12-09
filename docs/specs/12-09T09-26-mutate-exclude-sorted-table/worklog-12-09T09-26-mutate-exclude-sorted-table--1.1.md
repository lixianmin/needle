# worklog 12-09T09-26-mutate-exclude-sorted-table--1.1

## 2026-12-09 第 1 轮

### 本轮做了什么

`stryker.got.conf.json`：`mutate` 末尾加 `"!packages/got/src/collections/sorted-table.ts"`，
并在现有 `_comment` 末尾追加排除理由与欠账指向（`docs/01.memory.md`）。
其余字段（`concurrency: 2`、`thresholds`、`timeoutMS`、`inPlace`、`incremental`）一个字没动，
其他四份 stryker 配置、`packages/got/test` 用例、任何 `package.json` 的 `version` 都没动。

### 关键判断与理由

- 排除项写在 `mutate` 数组**末尾**，与 `stryker.shell.conf.json` 的 `!packages/shell/src/ui/script.generated.ts`
  同一形态（基础 glob → 类型文件排除 → 具体文件排除），读起来是一条降序的收窄链，不插在中间打乱既有顺序。
- 理由写进**现有** `_comment` 而不是新开一个 `mutate_comment` 键：派单原文要求「在现有 `_comment` 里补一句」，
  而且 `concurrency` 那条注释和这条排除的理由同源（都是 guard 的 8192 MB 上限），放一处便于一起读。
  根对象上的未知键（`_comment` / `thresholds_comment`）已被 Stryker 正常加载过，不是新引入的风险。
- 注释里把「不是并发数的锅」写进去：否则下一个人看到 `concurrency: 2` 紧挨着 8 GB 记录，会误以为再降并发就能把它加回范围。

### 没做成的事与原因

- **`docs/01.memory.md` 的那条关键决策没写**：`edit` 被资源闸拒（受保护路径：memory 类文件归编排者 / 人类维护）。
  按闸的指路把要落的内容原文放这里，请编排者粘贴进「关键决策」段（建议插在 `2026-12-07 文档目录统一` 那条之前）：

  ```
  - **2026-12-09 `stryker.got.conf.json` 把 `sorted-table.ts` 排除出变异范围：该文件只做单元测试，不做变异。** 怎么发现的：2026-12-08 kick 跑到 52% 时相关进程 RSS 冲到 8247 MB，被 guard 的 8192 MB 阈值杀掉；2026-12-09 分段实测——`bun test packages/got/test` 峰值 70 MB、单跑 `stryker.got.conf.json`（并发 2）480–660 MB / 4m55s / 79.65%、经 guard 重放 kick 参数 2.1 GB 且正常跑完。所以内存不是并发数造成的，是**特定变异体**（把插入改成二次复杂度那一类）让 `sorted-table` 的性能用例自身炸内存；并发 2 时 2–3 个进程同时踩到就叠到 8 GB，命中窗口窄，复现率低。人类 2026-12-09 定：并发保持 2（不降到 1），该文件不做变异。**欠账与以后的补法**：给 `sorted-table.ts` 单开一份低并发（1）的 stryker 配置，或把性能用例与功能用例拆成两个文件、只让功能用例进变异范围，然后再并回 `stryker.got.conf.json`。补回来之前它的变异分数按 0 计，`thresholds.break` 不许因此下调（只涨不跌）。
  ```

- 分数变化没验：派单明写「分数变化由编排面跑一轮确认」，worker 面也不许跑变异。`thresholds.break` 保持 79.3 未动。

### 门禁与测试结果

| 命令                                                                                              | 结果                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun -e 'Bun.file("stryker.got.conf.json").json()'`                                               | JSON 可解析；`mutate` = `["packages/got/src/**/*.ts","!packages/got/src/types.ts","!packages/got/src/collections/sorted-table.ts"]`；`concurrency` 2；`thresholds.break` 79.3 |
| `bun run test packages/mutate/test/stryker-configs.test.ts`                                       | 20 pass / 0 fail，退出码 0                                                                                                                                                    |
| `bun run gates:fast`（改完源码、写 worklog 前）                                                   | 1128 pass / 0 fail，退出码 0                                                                                                                                                  |
| `bun run gates:fast`（写完 worklog 后复跑，`bun install && bun run example:install && bun test`） | 1128 pass / 0 fail，退出码 0（约 22 秒测试段）                                                                                                                                |
| 提交钩子 `.githooks/pre-commit`（`version:sync` + 重建 dist）                                     | 退出码 0，`version:sync 无需改动`，dist 无变化，`git diff main --stat` 只有两个写域文件                                                                                       |

### 交付 HEAD 短 sha

`build(mutate): got 配置排除 sorted-table，避开性能用例炸内存` 这一条提交；短 sha 见 `.delivered`（worklog 自身跟着 amend，写死 sha 必然过期）。
