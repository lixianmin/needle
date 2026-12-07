# worklog 1.1 — 把完整验收链接成单条 `gates` 命令

## 第 1 轮（2026-11-29，`645e1ea`）

做了什么：根 `package.json` 新增 `gates` / `gates:fast` 两个脚本，版本 0.3.95 → 0.3.96 并 `bun run version:sync`。

关键判断与理由：

- 两个脚本与改动前的门禁链逐字一致（同一份链见 `docs/superpowers/specs/2026-10-30-id-generator-design.md:89`），不自造变体；
  `gates:fast` 只砍掉 build / tsc / coverage / example:typecheck / smoke，保留 `bun install && bun run example:install`
  （spec 背景里点明：新 worktree 没装过依赖时测试必红，快档正是给评审用的）。
- 脚本插在 `test` 之后，是「入口」位置；未动其它脚本，未新增依赖（spec 验收第 3 条）。
- `docs/01.memory.md` 的条目 worker 改不了：该路径受保护（memory 类），`edit` 直接拒写。留给编排者落盘。

门禁与测试结果：

| 命令                  | 退出码 | 耗时                                                                       |
| --------------------- | ------ | -------------------------------------------------------------------------- |
| `bun run gates:fast`  | 0      | 11s（720 pass / 0 fail）                                                   |
| `bun run gates`       | 0      | 27s（build + tsc + test + coverage + example:typecheck + `node smoke ok`） |

单测：`gates` 里的 `bun test` 即全量 720 个用例（本次改动不触及源码，没有需要单点的测试文件）。

注：`bun run build` 重建 dist 后 `git status` 里出现大量 `packages/*/dist/**` 条目，`git diff` 内容为空
（CRLF 归一化的 stat 脏），未纳入提交。

## 第 2 轮（2026-11-29）：评审 nit

- `a5a33ef`：编排者补写 `docs/01.memory.md:102`。不是绕闸——memory 路径编排者有写权限，worker 面没有。
- `e356337`：第一轮 3 条 nit。memory 的验收链收敛成「完整链见根 `package.json` 的 `gates` 脚本」，
  快档口令改成 `gates:fast`，并写明本机契约暂用 `.pi/gates.sh`。
- 本次文档修正（第二轮 5 条 nit）：memory 尾部压成一句、去掉本机路径；worklog 按轮次重排、写实际短 sha。
- 本轮门禁：`bun run gates:fast` rc 0（11s，720 pass / 0 fail，与第 1 轮相同；本轮只改文档）。

交付提交：`645e1ea`（脚本与版本）、`a5a33ef`（memory 补写）、`e356337`（第一轮 nit）、本次文档修正（仅文档）。
