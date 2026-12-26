# worklog：12-26T18-10-agent-tools-lib-cleanup / 1

## 第 1 轮

### 本轮做了什么

按 spec 重建 `agent-tools/src/lib/`（`result` / `limits` / `http` / `text` / `html` / `page` / `url` /
`deepseek-search`，删除 `fetch-*.ts` 与 `fetch.ts` barrel）；新建同级 workspace 包
`packages/ai/providers`（`@needle/ai-providers`），迁出原 `sag/providers/` 六个文件与两个 provider 测试并删除原目录；
接线根 workspaces / build / 依赖 / build-fresh 表 / bun.lock；更新两包引用、重建两包 dist。

### 关键判断与理由

1. **`deepseek-search.ts` 只依赖 `result` / `limits` / `http` / `text`。** 不再借道 `html.ts` 的 `truncate`，
   `truncate` 独立成 `text.ts`；HTTP 请求/读体管线在 `http.ts`，既不碰 HTML 转文本也不碰 URL 与页面逻辑。
2. **精简内部导出。** 删除 `lib/fetch.ts` barrel；`url.ts` 的 `UrlCheck` / `HopDecision` 改成模块内部类型，
   `fetch-url.ts` 原本导出的其余名字全部保留在具体模块，`src/index.ts` 对外导出名单与行为未变。
3. **`sag/` 内核改从 `@needle/ai-providers` 取类型。** `sag/index.ts` 仍重导原来那批 providers 名字，
   `agent-tools/src/index.ts` 对外名字不变；provider 测试移到新包并改相对 import。
4. **`test/version-lock.test.ts` 按包名读 lock。** 原测试用目录名拼 `@needle/<目录名>`，新包目录 `providers`
   与包名 `@needle/ai-providers` 不同，改为从各包 `package.json` 读 `name` 再匹配 `bun.lock`。

### 没做成的事与原因

- 没跑任何变异命令（由 `merge` 的 kick 轮验证）。
- 没改 `tasks.md`、版本号、`sag` 内核行为与工具 schema / 文案。

### 门禁与测试结果

- `bun run test packages/ai/agent-tools/test packages/ai/providers/test test/build-fresh.test.ts` → 289 pass / 0 fail，退出码 0。
- `bunx tsc --noEmit` → 退出码 0。
- `bun run gates:fast`（写 worklog 前）→ 1482 pass / 0 fail，退出码 0。
- `bun run gates`（全档）→ 退出码 0；覆盖率 `agent-tools` 99.33%、`providers` 96.04%，其余包均 ≥ 90%；smoke ok。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1482 pass / 0 fail，退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。

## 第 2 轮

### 本轮做了什么

按 blocking 意见删掉 `agent-tools/src/index.ts` 新增的 `fetchPage` 对外导出，只保留 `clampMaxChars`；
重建 `packages/ai/agent-tools/dist`。顺手把 `web-fetch.test.ts` / `web-search.test.ts` 注释里的旧文件名
`lib/fetch.test.ts` 改为现名 `fetch.test.ts`。

### 关键判断与理由

1. **对外导出名单回到旧版。** 旧 `src/index.ts` 与旧 `dist/index.d.ts` 没有 `fetchPage`，删掉它后
   `export { clampMaxChars } from "./lib/page.js";`，并核对重建后的 `dist/index.d.ts` / `index.js` 不再含该名字。
2. **注释同步现名。** 两个工具层测试都只改注释中的测试文件名，不改断言。

### 没做成的事与原因

- 没跑任何变异命令（由 `merge` 的 kick 轮验证）。
- 没动 `tasks.md`、版本号、`sag` 内核行为与工具 schema / 文案。

### 门禁与测试结果

- `bun run test packages/ai/agent-tools/test/exports.test.ts packages/ai/agent-tools/test/web-fetch.test.ts packages/ai/agent-tools/test/web-search.test.ts packages/ai/agent-tools/test/fetch.test.ts test/build-fresh.test.ts` → 101 pass / 0 fail，退出码 0。
- 写完 worklog 后的 `bun run gates:fast` → 1482 pass / 0 fail，退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。

## nit

- 第 1 轮评审 nit（两个测试注释里的 `lib/fetch.test.ts`）已按本轮要求修正为 `fetch.test.ts`。
