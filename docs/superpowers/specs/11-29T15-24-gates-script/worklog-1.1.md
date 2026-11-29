# worklog 1.1 — 把完整验收链接成单条 `gates` 命令

## 第 1 轮（2026-11-29）

做了什么：根 `package.json` 新增 `gates` / `gates:fast` 两个脚本，版本 0.3.95 → 0.3.96 并 `bun run version:sync`。

关键判断与理由：

- 两个脚本逐字复制 `docs/01.memory.md:102` 的验收链，不自造变体；`gates:fast` 只砍掉 build / tsc / coverage / example:typecheck / smoke，
  保留 `bun install && bun run example:install`（spec 背景里点明：新 worktree 没装过依赖时测试必红，快档正是给评审用的）。
- 脚本插在 `test` 之后，是「入口」位置；未动其它脚本，未新增依赖（spec 验收第 3 条）。
- `docs/01.memory.md` 的条目标注**没改成**：`docs/01.memory.md` 是受保护路径（memory 类），worker 面的 `edit` 拒写。
  补的那句「编排门禁入口改为 `bun run gates` / `bun run gates --fast`」留给编排者/人类落盘，原文见交付汇报。
  其余方案（把 docs 改动塞进 worklog 之外的别处）都是绕闸，没做。

没做成的事与原因：`docs/01.memory.md` 的条目未补（上述受保护路径），需要在主仓手工加一句。

补充（评审 nit 3）：这句已由编排者在同一分支的第 2 笔提交 `a5a33ef docs(memory): 编排门禁入口改为 bun run gates / gates:fast` 写入，
不是 worker 绕过保护路径——编排者对该路径有写权限，worker 面没有。此后评审 nit 1/2 又修正了这句的措辞：
快档口令是 `gates:fast`，且本机契约暂用 `.pi/gates.sh` 包装（契约入口尚未切到 `bun run gates`）。

门禁与测试结果：

| 命令                                                  | 退出码 | 耗时                                                                       |
| ----------------------------------------------------- | ------ | -------------------------------------------------------------------------- |
| `bun run gates:fast`                                  | 0      | 11s（720 pass / 0 fail）                                                   |
| `bun run gates`                                       | 0      | 27s（build + tsc + test + coverage + example:typecheck + `node smoke ok`） |
| `bash /Users/xmli/me/code/needle/.pi/gates.sh --fast` | 0      | 约 11s（720 pass / 0 fail）                                                |

单测：`gates:fast` / `gates` 里的 `bun test` 即全量 720 个用例（本次改动不触及源码，没有需要单点的测试文件）。

注：`bun run build` 重建 dist 后 `git status` 里出现大量 `packages/*/dist/**` 条目，`git diff` 内容为空（只是 CRLF 归一化
的 stat 脏），未纳入提交。

交付 `HEAD` 短 sha：见 `.delivered`。
