<!-- change-id: 12-16T22-31-honox-pi-schema created: 2026-12-16T22:31:49.756+08:00 -->

# honox 去掉 @sinclair/typebox，改用 @earendil-works/pi-schema

## 出处

人类指令（2026-12-16）：honox 里有一部分依赖 TypeBox，尝试改为依赖 pi-schema；可以就全改，删除对 TypeBox 的依赖。

## 现状（已核）

- `packages/honox/src/parse.ts`：`Value.Errors` 校验、`Value.Convert` 转 query、`Value.Default` 补默认值；`TSchema` 来自 `@sinclair/typebox`。
- `packages/honox/src/model.ts`：注册表存 `TSchema`。
- `scripts/gen-models.ts`：生成物 import `{ Type, type Static } from "@sinclair/typebox"`，用 `Type.Object / Type.Optional / Type.Array / Type.Number / Type.String / Type.Boolean`。
- `examples/honox-app/app/beans/bots.generated.ts`、`login.generated.ts`：由 generator 产出（pre-commit 重建）。
- 测试 `packages/honox/test/{model,parse,route}.test.ts` 直接 import `{ Type } from "@sinclair/typebox"`。
- `@sinclair/typebox` 出现在三处 package.json：根、`packages/honox`（dependencies）、`examples/honox-app`；以及两份 lockfile。
- pi-schema 是纯 JSON Schema 构建 + 校验库（`@earendil-works/pi-schema`，npm 最新 1.10.0）。差异：它**不自动回填 `default`**；校验错误文案与 TypeBox 不同（`path` 为 JSON Pointer、`message` 为英文短句）。

## 范围

1. **替换依赖**：三处 package.json 去掉 `@sinclair/typebox`，换成 `@earendil-works/pi-schema`（根与 honox 需要的位置）；两份 lockfile 用 `bun install` 刷新。源码 / 生成物 / 测试 / 脚本里不再出现 `@sinclair/typebox`。
2. **parse.ts / model.ts 改用 pi-schema**：
   - 校验用 `compile(schema)` 的 `errors()` / `check`。
   - query 的类型转换用 pi-schema 的 coerce（`compile(schema, { coerce: true }).coerce()` 或同等能力）。
   - body 仍**不做类型转换**（对外行为不变）。
   - 默认值回填在 parse 里自己实现（按 schema 的 `default` 给缺失字段补上）；body 与 query 都保持现在的「补默认值」行为。
   - 对外行为必须保持：query 只认 schema 声明的键、空串视为未传、数组键收集重复值否则取最后一个、缺失默认值被补上；错误仍是 400 `bad_request`，message 形状仍为 `<label> <path> <原因>[（另有 N 处）]`，根路径渲染成 `/`。
3. **gen-models.ts 改用 pi-schema builders**（`obj/opt/num/str/bool/arr`），重新生成 `examples/honox-app/app/beans/*.generated.ts`；漂移断言（`Static` 与 class 严格相等）保留并通过 tsc。同步更新脚本与 bean 注释里写死 TypeBox 的措辞。
4. **测试**：`packages/honox/test/{model,parse,route}.test.ts` 改用 pi-schema builders；断言随错误文案调整，但语义覆盖不得减少。
5. **门禁**：`bun run gates` 全绿；覆盖率与 honox 变异门限不降。

## 不做

- 不改 `parseBody` / `parseQuery` 的对外语义（只换实现与错误文案）。
- 不加新功能、不改生成器支持的字段类型。
- 不碰版本号（merge 写）。
