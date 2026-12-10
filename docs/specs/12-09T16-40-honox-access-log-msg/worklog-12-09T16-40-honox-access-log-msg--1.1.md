# worklog — 12-09T16-40-honox-access-log-msg / 1.1

## 2026-12-10（第 1 轮，worker）

### 本轮做了什么

`packages/honox` 的访问日志统一带 `msg: "http.access"`；`createFallbackLog` 不再让
`RequestError` 的 4xx 完全静默，改成一条 `warn`（不带 error 参数）；401 / 404 保持
原有级别且不新增第二条。

### 关键判断与理由

1. **`msg` 不能写成对象里的键，必须作为字符串参数传。**
   `@needle/logo` 的 `packages/logo/src/record.ts`（`ENVELOPE_FIELDS`）把
   `time` / `level` / `msg` / `name` 当信封保留字段，纯对象里的同名键在 `mergeFields`
   里直接被丢掉。实测：`logger.warn({ msg: "http.access" })` 产出的记录里**没有**
   `msg`；`logger.warn({...}, "http.access")` 才有。所以本单按
   `logger.warn(ACCESS_MSG, { ...base(), ... })` 落地。改动只落在调用点，
   `@needle/logo` 的行格式与字段规则一行没动。
2. **`ACCESS_MSG` 单独放一个模块**（`packages/honox/src/access.ts`），由
   `middleware.ts` / `index.ts` / `auth.ts` 三处共用。放进 `middleware.ts` 再让
   `auth.ts` 反向 import 会形成 `auth ↔ middleware` 循环依赖（middleware 已经 import
   `createAuthGuard`），不值得为省一个文件冒这个险。
3. **4xx 的去重按响应 `status` 判**，沿用慢请求那条已有的
   `status !== 401 && status !== 404` 写法，两条路径规则一致：401 由 `auth.ts` 记、
   404 由 `notFound` / shell 记，兜底层不补第二条。新加的那条不带 error 参数，
   用例显式断言了「没有 `stack` 字段」。
4. **一条既有用例的断言改了**：`未 finalize 的错误消息点明原因` 原来用
   `record?.msg ?? JSON.stringify(record)` 兜底找「没有 finalize」。现在 `msg` 是访问
   日志的固定标签，原因写在 `Error` 展开出的 `message` 字段里，所以改成直接断言
   `record.message`（比原写法更精确，且不再依赖 JSON 全文匹配）。
5. **`dist/` 必须一起提交**：`test/build-fresh.test.ts` 要求 `packages/honox/dist`
   覆盖全部源码文件且不比源码旧。新增 `src/access.ts` 后跑了
   `bun run build:honox`，`dist/access.{js,d.ts,d.ts.map}` 随之新增。

### 没做成的事与原因

- 没跑任何变异命令（本单不需要，`merge` 落地时由 kick 轮验证）。

### 门禁与测试结果

- `bun run test packages/honox/test/middleware.test.ts`（实现前）：新增三条用例红，
  4xx 的 `msg` 记录数为 0，符合 TDD 预期。
- `bun run gates:fast` → `bun install` 0 / `example:install` 0 / `bun test`
  1131 pass，0 fail。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run coverage` → 全绿；`packages/honox` 行覆盖 99.40%（824/829），
  未覆盖的 5 行都在本单没碰的文件里（`excel.ts` / `node.ts` / `parse.ts` /
  `route.ts`）；本单改到的 `access.ts` / `auth.ts` / `index.ts` / `middleware.ts`
  行覆盖 100%。
- 写完本节后按约定再跑一次 `bun run gates:fast`（`bun install` / `example:install` /
  `bun test`）→ 退出码 0，1131 pass / 0 fail。

### 交付 HEAD 短 sha

本文件所在提交，即 `.delivered` 里的值（工作区与 `main` 之间只有一个提交）。
校验：`git log -1 --format=%h`。
