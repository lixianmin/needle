# worklog：12-27T08-58-pi-durable-1-12 / 1

## 第 1 轮

### 本轮做了什么

1. `packages/ai/package.json`：`@earendil-works/pi-durable` 从 `1.10.0` 改为 `1.12.0`；
   直接依赖 `@earendil-works/pi-ai` 在本 worktree 基线中不存在，未新增；`@earendil-works/pi-schema` 保持 `^1.12.0`。
2. `bun install` 刷新 `bun.lock`：顶层 `@earendil-works/pi-durable`、传递的 `pi-ai`、`pi-schema`、`pi-codemode`、
   `chord`、`pi-telemetry` 均解析到 `1.12.0`。
3. `bun run build:ai` 重建 `packages/ai/dist`；`dist` 未产生 git diff（API / 类型未变）。
4. `bunx tsc --noEmit`、相关单测、`bun run gates:fast` 与 `bun run gates` 均通过；源码无需适配。
5. 未改版本号、未改业务行为与 teacher、未改 `spec.md` / `tasks.md`。

### 关键判断与理由

1. **直接依赖 `pi-ai` 不存在，不主动新增。** 任务要求是「若存在直接依赖 … 一并改 1.12.0」；
   `providers-on-pi-ai` 尚未合入本分支，往 `packages/ai/package.json` 加依赖会超出本单范围且与在飞单冲突。
   根 lockfile 里 `pi-durable` 的传递依赖 `pi-ai` 已随 1.12.0 解析。
2. **1.12.0 无常驻 API / 类型变化需要适配。** `tsc --noEmit` 与全量测试通过，`dist` 无 diff。

### 没做成的事与原因

- 未跑任何变异命令（交 `merge` 的 kick 轮验证）。
- `packages/ai/package.json` 的 `@earendil-works/pi-ai` 直接依赖项待 `providers-on-pi-ai` 合入后确认/升级；
  当前基线不存在该项。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test` → 268 pass / 0 fail（17 files），退出码 0。
- `bun run gates:fast` → 1515 pass / 0 fail（106 files），退出码 0。
- `bun run build:ai` → 退出码 0；`bunx tsc --noEmit` → 退出码 0。
- `bun run gates`（install / example:install / build / tsc / test / coverage / example:typecheck / smoke）
  → 1515 pass / 0 fail，退出码 0；各包覆盖率 ≥ 90%；`node smoke ok`。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1515 pass / 0 fail（106 files），退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。

## 第 2 轮

### 本轮做了什么

1. rebase 到最新 `main`（`30c38c1`，含 `providers-on-pi-ai`）：解掉 `bun.lock` 与
   `packages/ai/package.json` 冲突。`packages/ai/package.json` 同时保留 `@earendil-works/pi-ai: 1.12.0`
   与 `@earendil-works/pi-durable: 1.12.0`，`@earendil-works/pi-schema` 仍为 `^1.12.0`，版本号 `0.3.132` 不动。
2. `bun install` 重生成 `bun.lock`：顶层 `pi-ai` / `pi-durable` 及传递依赖均为 `1.12.0`。
3. `bunx tsc --noEmit`、`bun run build:ai`、相关单测、`bun run gates:fast`、`bun run gates` 全通过；
   `dist` 无 diff，源码无需适配。

### 关键判断与理由

1. **冲突按合并后目标态解，不丢 `providers-on-pi-ai` 改动。** 保留主分支的版本号、导出与 provider 代码，
   只把两个直接依赖都设为 `1.12.0`；lockfile 交给 `bun install` 生成，避免手解。
2. **1.12.0 无 API / 类型变化需要适配。** `tsc --noEmit` 与全量测试通过，`dist` 无 diff。

### 没做成的事与原因

- 未跑任何变异命令（交 `merge` 的 kick 轮验证）。
- 未改 `tasks.md` / `spec.md`、版本号、业务行为与 teacher。

### 门禁与测试结果

- 相关单测：`bun run test packages/ai/test` → 269 pass / 0 fail（17 files），退出码 0。
- `bun run gates:fast` → 1516 pass / 0 fail（106 files），退出码 0。
- `bun run build:ai` → 退出码 0；`bunx tsc --noEmit` → 退出码 0。
- `bun run gates`（install / example:install / build / tsc / test / coverage / example:typecheck / smoke）
  → 1516 pass / 0 fail，退出码 0；各包覆盖率 ≥ 90%；`node smoke ok`。

### 写完 worklog 后的门禁

- `bun run gates:fast` → 1516 pass / 0 fail（106 files），退出码 0。

### 交付 HEAD 短 sha

见 `.delivered`。
