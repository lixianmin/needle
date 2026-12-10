<!-- change-id: 12-10T10-30-mutate-baseline-round created: 2026-12-10T10:30:00.000+08:00 -->

# 让变异全量轮次真正跑通并建立基线

## 现状

变异看护接进本仓后，**从未跑成过一整轮**：

- 每次 merge 后自动 kick 都被别的仓持有的 `mutation.lock` 挡掉（2026-12-09 两次都是「已有作业在跑」）。
- 手动补跑时 `shell`（2990 变异体）与 `mutate`（2705）在并发 2 下预计数小时，期间 main 工作树被 in-place 占用，合并全停。
- 已有分数：honox 93.86（门槛 93.7）、logo 93.24（85.5）、got 86.63（门槛 2026-12-09 抬到 86.3，**尚未在真链路验证**）。

## 目标

一整轮 `needle-mutate mutate` 能在可接受时间内跑完五个配置，并推进 `mutation.base.<project>` 基线。

## 范围

### 1. shell 的变异范围收窄（主要手段）

`stryker.shell.conf.json` 的 `mutate` 加两条排除：

- `!packages/shell/src/ui/**` —— 渲染胶水。AGENTS §11.2.6 明确「生成代码与渲染胶水不进 mutate」，
  现在这 11 个 UI 文件贡献了绝大部分变异体，而它们的断言质量靠 DOM 用例，变异收益低。
- `!packages/shell/src/web/**` —— HTTP 响应构造与 body 解析的薄壳，同理。

  2026-12-10 评审更正：`web/**` 整目录排除是错的。`web/body.ts` 的 `readTextLimited` 是手写的限额读取器，
  `declared > maxBytes` 早退与 `bytes > maxBytes` 计数是安全边界（`exec.ts:32`、`authenticate.ts:25` 的唯一入口），
  边界变异正是变异测试唯一能抓到的东西；AGENTS §11.2.6 也要求解析必须进范围。
  只排除 `!packages/shell/src/web/responsex.ts`（纯状态码→响应映射表）。

保留：`auth` / `authenticate` / `builtins` / `commands` / `exec` / `index` / `metrics` / `node` /
`page` / `router` / `source` / `sse` / `table`（核心逻辑）。

**这一步会改分数**：收窄后 `thresholds.break` 必须按实测重定（大概率上升）。规则同 got：先跑一轮拿分数，
再把 break 定在略下方；只涨不跌。旧的 63.4 若高于新分数，按实测下调一次并在 worklog 写明原因（范围变了，
不是放水）。

### 2. mutate 包确认耗时

`stryker.mutate.conf.json` 保持全量（2705 个变异体），但要在 worklog 记录：
- 单配置耗时与峰值 RSS（并发 2）；
- 若超过 90 分钟，给出「是否也收窄」的判断与理由（例如排除 `dist` 相关、`tickets` 之外的口子）。

### 3. 记录与验证

- 五份配置各自的：变异体数、耗时、峰值 RSS、分数、门槛 → 写进 worklog 表格。
- 编排面跑一整轮 `bun run mutate`（在锁空闲时），确认 `mutation.base.p-3ea47dxr` 被推进。
- 若某个配置仍会撞 guard 的 8192 MB，记录峰值并给出「再降并发 / 收窄范围 / 抬阈值」三选一的建议。

## 不在范围

- 不改 guard 的 RSS 阈值与 stall 阈值。
- 不改 honox / logo / got 三份配置（它们已有基线）。
- 不动 `mutate:kick` 的触发逻辑。
- 不动版本号（merge 写）。

## 验收

1. `stryker.shell.conf.json` 收窄后跑一轮：无 `RSS 超阈值`、产出报告、分数与门槛按实测重定并记录。
2. `stryker.mutate.conf.json` 跑一轮：记录耗时/峰值；若超 90 分钟给出建议。
3. 一整轮 `bun run mutate` 通过（五份配置都出报告），`mutation.base.p-3ea47dxr` 推进到当前 HEAD。
4. `bun run gates` 绿。
