<!-- change-id: 12-11T13-55-mutate-inplace-self-heal created: 2026-12-11T13:55:00.000+08:00 -->

# mutate in-place 启动前自愈：上次被强杀留下的变异源码先还原

## 出处

台账 `t-jpcg5c40`（P1）。现象两次：stryker 在 in-place 中途无声消失（2026-12-08 一次；2026-12-10 一次跑了 33 分钟后消失，日志停在 dry run），留下 31 个 `packages/shell/src/*.ts` 被 `strMutAct` 污染的源码；两次都靠人工 `git checkout` 还原。

根因：Stryker 的还原靠它在结束时读 `.stryker-tmp/backup-*`；进程被 OOM / `SIGKILL` 杀掉时不执行。

## 现状（已核）

- `packages/mutate/src/kick.ts` 的 `runRound` 在主 worktree 上以 in-place 跑 stryker（`stryker.*.conf.json` 全部 `"inPlace": true`）。
- 备份目录在 `<repo>/.stryker-tmp/backup-*`，结构与工作树同构（stryker 自己按路径复制）。
- 2026-12-11 实测：对副本发 `SIGTERM`（未进入变异阶段）后 `git status` 干净；进入变异阶段后被杀则可能留污染。
- 现在没有任何启动前检查：上一轮留下污染，下一轮 kick 直接在其上继续跑。

## 范围

### 1. 启动前自愈（唯一功能）

在 kick 真正跑轮之前（`kickMain` 完成主 worktree 判定与锁之后、`runRound` 之前）做一次检查：

- 找 `<repo>/.stryker-tmp/backup-*` 目录（可能有多个，取最新的一个）。
- 只对「工作树内容里带 stryker 污染标记」且「备份目录里有同相对路径文件」的文件做还原：用备份副本覆盖工作树文件。
- 污染标记不靠猜：用 stryker 自己写进变异代码的标记（`strMutAct` / `__stryker__` 一类，实现时先读实际备份与 stryker 产物确认，写进注释）。
- 没有备份目录、或备份里没有该路径 → **不还原、不 checkout**，只留一行痕（`kick.log`）：路径 + 「无备份，需人工核对」。
- 还原了哪些文件 → `kick.log` 记一行（数量 + 前若干个路径，避免整份刷屏）。
- 全程不调用 `git checkout` / `git restore`：只做备份副本覆盖，避免把未提交的真实改动冲掉。

### 2. 测试（先写失败用例）

- 造一个假仓库根：一个被污染的文件（含标记）+ 一个 backup 目录里有同名副本 → 还原后内容等于备份。
- 被污染但无 backup → 文件不动，返回「需人工核对」的清单。
- 干净工作树 + 有 backup（stryker 正常跑完后未清理）→ 不动任何文件。
- 三支都要有直接用例；判定逻辑抽纯函数，文件 IO 走注入。

### 3. 日志

- 三支各一行到 `kick.log`（复用现有 `note` 口子），措辞区分「已还原 N 个文件」「无备份需人工核对」「无需还原」。

## 不在范围

- 不改 guard 的信号路径（`killTree` 前触发还原）——本轮只做启动前兜底。
- 不改 stryker 配置、不改 `inPlace`。
- 不改 foreman、不改版本号（merge 写）。
- 不做自动 `git checkout`；不做「检测到污染就拒绝启动」——还原优先，失败才留痕。

## 验收

1. 人为造污染 + 备份 → kick 启动后源文件恢复为备份内容，`git status` 干净（除 `.stryker-tmp/` 本身）。
2. 污染但无备份 → 文件不动、`kick.log` 有「需人工核对」。
3. 干净树 → 不做任何写操作。
4. 三支单测先红后绿。
5. `bun run gates` 绿。
