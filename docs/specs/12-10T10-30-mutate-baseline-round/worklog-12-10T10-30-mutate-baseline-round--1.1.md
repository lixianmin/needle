# 1.1 shell 变异范围收窄

## 本轮做了什么

`stryker.shell.conf.json` 的 `mutate` 数组末尾加两条排除：`!packages/shell/src/ui/**` 与
`!packages/shell/src/web/**`；`_comment` 补上依据（AGENTS §11.2.6：渲染胶水与生成代码不进 mutate，
shell 的 11 个 UI 文件贡献 2990 个变异体里的大部分，断言质量靠 DOM 用例）；另加一条
`mutate_comment` 写清楚两条排除各是什么、保留了什么。

## 关键判断与理由

- **保留 `!packages/shell/src/ui/script.generated.ts`**：它现在被 `ui/**` 覆盖而冗余，但删它属于顺带清理，
  与本单无关；留着不产生行为差异（glob 求交，后者更宽）。
- **两条排除写在数组末尾**：与既有排除项的位置一致，也与 `stryker.shell.conf.json` 原有写法一致
  （12-09 的 `mutate-exclude-sorted-table` 单同理）。
- **没动 thresholds / concurrency**：分数要按收窄后的实测重定，那是 2.2，编排面跑完一轮再改；
  本轮直接改 break 等于瞎猜。
- **web 只有两个文件**（`body.ts` / `responsex.ts`）：HTTP 响应构造与 body 解析的薄壳，
  和 ui 同一类，按 spec 的范围一起排除。

## 没做成的事与原因

无。变异实测不在本单（2.1–2.3 归编排面），本轮不跑任何 stryker 命令。

## 门禁与测试

- `node -e "require('./stryker.shell.conf.json')"`：JSON 可解析，`mutate` 五项按预期顺序（退出码 0）。
- `bun run gates:fast`（`bun install && bun run example:install && bun test`）：
  1131 pass / 0 fail，86 文件，21.97s（退出码 0）。写完本文件后重跑一次：1131 pass / 0 fail，
  22.07s（退出码 0）。
- `bun run test packages/mutate/test/mutation-diff.test.ts`：6 pass / 0 fail（退出码 0）。
  glob 语义（`!` 排除项与 diff 车道求交）是本次改动的唯一可能受影响路径。
- `bunx prettier --check` 本文件：通过（退出码 0）。
- `bunx prettier --check stryker.shell.conf.json`：**告警，但 main 上就有**。prettier 想把
  `reporters` 数组拆成多行，那块与本单无关（`git show main:stryker.shell.conf.json` 同样不通过）；
  按「只动该动的」不顺手格式化。

## 交付

HEAD 见 `.delivered`。

# 第 2 轮（评审 FAIL → 修 blocking）

## 本轮做了什么

把 `!packages/shell/src/web/**` 改成 `!packages/shell/src/web/responsex.ts`，`web/body.ts` 回到变异范围；
`mutate_comment` 重写：写清只排 responsex 的理由，以及 body.ts 为什么必须留着。`ui/**` 那条
按评审意见不动（defer，2.2 再按文件细化）。

## 关键判断与理由

- **body.ts 是安全边界，不是薄壳**：`readTextLimited` 的 `declared > maxBytes` 早退与
  `bytes > maxBytes` 边读边计数决定 OOM 防护，`exec.ts:32` 与 `authenticate.ts:25` 都以它为唯一入口；
  `>` ↔ `>=` 这类边界变异只有变异测试能抓，AGENTS §11.2.6 也要求解析进 mutate。上一轮把它
  和响应构造混为一类，是错的。
- **只排 responsex.ts**：它是纯状态码→响应映射表（无解析、无边界判断），排除它收益仍在、风险低。
- **没改 `_comment` 里「11 个 UI 文件」那句**：评审把它列为 nit（实际 18 个 `.ts`，除
  `script.generated.ts` 为 17 个），按规则 nit 不修，记在下面 `## nit`。
- **thresholds / concurrency 仍未动**：收窄后的分数只能实测，2.2 重定。

## 没做成的事与原因

无。变异实测仍不归本单，本轮不跑任何 stryker 命令。

## 门禁与测试

- `node -e "require('./stryker.shell.conf.json')"`：JSON 可解析，`mutate` 五项，末项为
  `!packages/shell/src/web/responsex.ts`（退出码 0）；`mutate_comment` 打印正常。
- `bun run test packages/shell/test/exec.test.ts packages/shell/test/auth.test.ts packages/shell/test/error-contract.test.ts`：
  37 pass / 0 fail（退出码 0）。这三个文件是 `readTextLimited` 与 `ResponseX` 的直接覆盖：
  `exec.test.ts` 的「声明长度超限时不必读完 body 就返回 413」「超大 body 返回 413」、
  `error-contract.test.ts` 的 `auth body 超长` / `exec body 超长`。
- `bun run gates:fast`：1131 pass / 0 fail，86 文件（退出码 0，见本次跑的总行数）。
- `bunx prettier --check` 本文件：通过（退出码 0）。

## nit

上一轮 `### nit` 三条，均按规则不修、只记录：

1. `worklog-…--1.1.md`:18「shell 的 11 个 UI 文件」与实际不符：`packages/shell/src/ui/*.ts` 共 18 个
   （除 `script.generated.ts` 为 17 个）。该句同样出现在 `stryker.shell.conf.json` 的 `_comment` 里，
   一并留给 2.2 改范围时顺手改。
2. 上一轮用 `bun run test packages/mutate/test/mutation-diff.test.ts` 当本改动的验证不成立：
   该测试用自己的 `PATTERNS` 常量（`packages/mutate/test/mutation-diff.test.ts`:6），不读
   `stryker.shell.conf.json`。本轮改用它不声称覆盖的关系：shell 侧直接用例 + JSON 可解析断言。
3. `stryker.shell.conf.json` 的 `mutate_comment` 保留清单里 `table` / `page` 与 `ui/table.ts` 同名，
   读起来像 ui 那个也留着；本轮未改（同一段已按 blocking 重写，保留清单照旧）。

## 交付

HEAD 见 `.delivered`。
