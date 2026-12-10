# worklog：12-10T11-20-honox-access-dedupe / 1.1

## 第 1 轮

### 本轮做了什么

把 4xx 去重从「按响应状态码近似」改成「按已记过标记」：`HonoxEnv.Variables` 加可选布尔
`accessLogged`，门禁 401（`auth.ts`）、`notFound` 404（`index.ts`）、shell 子树 404
（`index.ts`）三处置 `true`；`createFallbackLog` 的 `RequestError` 4xx 分支改成
`ctx.get("accessLogged") !== true` 才记一条 warn。慢请求那条条件（`status !== 401 && status !== 404`）
按 spec 要求保持现状。

### 关键判断与理由

1. **标记类型用 `accessLogged?: boolean`，不用 `accessLogged: boolean`。**
   三处置位之外，绝大多数请求从来没 `set` 过它，运行时读出来是 `undefined`；写成必填布尔
   会让 `ctx.get()` 的返回类型撒谎（`undefined` 被标成 `boolean`）。判据写成
   `!== true`（而不是 `=== false` / `!flag`），未置位与置 `false` 等价处理。
2. **只改 4xx 那一条分支，5xx 与「没 finalize」「非 Error 抛出」都不动。** 这几条路径
   本来就不会先被门禁 / notFound 记过（门禁只回 401），保持原样最小化 diff。
3. **慢请求条件不改成查标记。** spec 明确「保持在现状」：它防的是同一请求两条慢日志，
   与 4xx 去重是两件事；且 401 / 404 的慢请求在标记生效后也已提前 `return`，不会到那里。
4. **用例 3 / 4 复用并拆开了既有用例**，没有新写一份等价断言。原
   `401 与 404：各只有一条，且都带 msg` 一条用例同时盖两个场景，拆成
   `门禁 401：仍只有一条，且带 msg` 与 `notFound 404：仍只有一条，且带 msg`，
   与本单 spec 的四条用例一一对应，不产生重复断言。这两条同时就是标记的回归护栏：
   标记没置位时兜底层会补一条，`records` 长度断言会从 1 变 2 而变红。
5. **`msg` 仍作为字符串参数传**（`logger.warn(ACCESS_MSG, {...})`），新增的那条
   warn 也照此写：`@needle/logo` 会把对象里的 `msg` 当信封字段丢掉。
6. **`dist/` 一起重建提交。** `test/build-fresh.test.ts` 要求 `packages/honox/dist`
   不比源码新，改完 `src` 后跑 `bun run build:honox`，提交里带上 8 个 dist 产物。

### 没做成的事与原因

- 没跑任何变异命令（`merge` 的 kick 轮负责验证）。
- 没动 `tasks.md`（归编排者）、没动 `package.json` 的 version（本单不涉及发版粒度）。

### 门禁与测试结果

- 先写用例后实现，实现前 `bun run test packages/honox/test/middleware.test.ts`：
  `业务抛 RequestError(404)` 与 `业务抛 RequestError(401)` 两条红，
  `records` 长度为 0（`Expected length: 1, Received length: 0`）——反证成立：
  旧实现按状态码把这两条都吞掉。
- 实现后同命令：25 pass / 0 fail。
- 相关单测：`bun run test packages/honox/test/middleware.test.ts
packages/honox/test/create-honox.test.ts packages/honox/test/auth.test.ts
packages/honox/test/entry.test.ts` → 69 pass / 0 fail。
- `bun run gates:fast`（`bun install` → `example:install` → `bun test`）：
  首次 1133 pass / 1 fail，唯一红是 `packages/honox/dist 不比源码旧`；
  `bun run build:honox` 后复跑 1134 pass / 0 fail。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run coverage` → 全绿；`packages/honox` 行覆盖 99.40%（827/832），
  未覆盖的 5 行都在本单没碰的文件里（`excel.ts` / `node.ts` / `parse.ts` / `route.ts`）；
  本单改到的 `types.ts` / `auth.ts` / `index.ts` / `middleware.ts` 行覆盖 100%。

### 交付 HEAD 短 sha

本文件所在提交，即 `.delivered` 里的值（工作区与 `main` 之间只有一个提交）。
校验：`git log -1 --format=%h`。

## 第 2 轮（评审 FAIL：方案错误，按更正后的 spec 重做）

### 本轮做了什么

删除 `accessLogged` 标记方案：`types.ts` 的字段、`auth.ts` 与 `index.ts` 两处三处
`ctx.set` 全部撤掉（`src/auth.ts` / `src/index.ts` / `src/types.ts` 现与 `main` 逐字相同）。
`createFallbackLog` 的 `RequestError` 4xx 分支去掉按 `status === 401 || 404` 的近似判断，
直接 `logger.warn(ACCESS_MSG, { ...base(), status, durationMs, uid })`。
慢请求那段注释与测试里「标记置位」的注释同步改成按「是否带 `ctx.error`」解释。
四条用例保留（业务 404 / 业务 401 / 门禁 401 / notFound 404）。

### 关键判断与理由

1. **评审的 blocking 成立，接受。** 唯一的 `ctx.get("accessLogged")` 读取点在
   `ctx.error !== undefined` 的 4xx 分支里，而三处置位路径都不写 `ctx.error`，
   永远到不了那分支——标记恒 `undefined`、条件恒真，三处 `ctx.set` 是死写入。
   第 1 轮 worklog 第 4 条说「标记没置位时门禁 401 / notFound 404 用例会变红」是**错的**，
   那两条用例不经过读取点，删掉全部 `ctx.set` 仍绿。保留原文不改（worklog 只追加），在此更正。
2. **去重的真实依据是「有没有 `ctx.error`」，不是状态码也不是标记。**
   门禁 401（`auth.ts` 直接 `return ResponseX.unauthorized`）、`notFound` 404、shell 404
   都不写 `ctx.error`，进不到这条分支，本来就记不上第二条；业务自己
   `throw new RequestError(401/404)` 一定带 `ctx.error`，原来被状态码判断吞掉，现在无条件记。
   因此这一支不需要任何额外条件，多加一层判断只会造出死代码。
3. **反证照做**：先把 `packages/honox/src` 整体 checkout 回 `main`（= 状态码近似判断版本），
   重建 `dist` 后跑单测，`业务抛 RequestError(404)` 与 `业务抛 RequestError(401)` 两条红
   （`Expected length: 1, Received length: 0`），`门禁 401` / `notFound 404` 两条绿。
   写完实现再跑，25 pass / 0 fail。
4. **慢请求条件仍保持 `status !== 401 && status !== 404`**（spec 不要求改），只把注释
   从「已经由门禁 / notFound 记过一行」改成按「是否带 `ctx.error`」解释——旧注释是
   状态码去重的口径，与本单的新判据并存会误导读者（上一轮 nit 3）。
5. **`dist/` 重建后只有 `middleware.js` / `middleware.d.ts.map` 变化**，其余
   `auth` / `index` / `types` 产物回到与 `main` 相同的字节，diff 面因此缩到 1 个源文件。

### 没做成的事与原因

- 没跑任何变异命令（`merge` 的 kick 轮负责）。
- 没动 `tasks.md`、没动 `package.json` 的 version、没提交本单 `spec.md`（`main` 已带更正版）。

### 门禁与测试结果

- 实现前（`src` 回到 `main` 版本 + 重建 `dist`）：
  `bun run test packages/honox/test/middleware.test.ts` → 23 pass / 2 fail，
  失败恰是 `业务抛 RequestError(404)` 与 `业务抛 RequestError(401)`，均为记录数 0。
- 实现后相关单测：`bun run test packages/honox/test/middleware.test.ts
packages/honox/test/create-honox.test.ts packages/honox/test/auth.test.ts
packages/honox/test/entry.test.ts` → 69 pass / 0 fail。
- `bun run gates:fast`（`bun install` → `example:install` → `bun test`）→ 1134 pass / 0 fail，
  退出码 0。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run coverage` → 全绿；`packages/honox` 行覆盖 99.40%（823/828）。

### 交付 HEAD 短 sha

本文件所在提交，即 `.delivered` 里的值（已 rebase 到 `main` `1bd7589`，与 `main` 之间只有一个提交）。
校验：`git log -1 --format=%h`。

## nit

1. `worklog ...--1.1.md` 第 4 条把门禁 401 / notFound 404 两条用例当成标记的回归护栏——
   已在本轮「关键判断与理由」第 1 条更正（原文按「只追加」规则保留，不改写）。
2. `middleware.ts` 慢请求注释仍写「401 / 404 已经由门禁 / notFound 记过一行」的旧口径——
   本轮已按「是否带 `ctx.error`」重写（属任务第 3 条要求的注释同步，非新开范围）。
