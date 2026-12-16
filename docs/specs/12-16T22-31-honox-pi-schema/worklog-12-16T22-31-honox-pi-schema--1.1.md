# worklog：12-16T22-31-honox-pi-schema / 1.1

## 第 1 轮

### 本轮做了什么

按 spec 与 tasks 全部落完：根、`packages/honox`、`examples/honox-app` 三处 `package.json`
把 `@sinclair/typebox` 换成 `@earendil-works/pi-schema@^1.10.0` 并刷新两份 `bun.lock`；
`packages/honox/src/{model,parse}.ts` 改用 pi-schema；`scripts/gen-models.ts` 改用
`obj/opt/num/str/bool/arr` builders 并重新生成 `examples/honox-app/app/beans/*.generated.ts`；
相关测试与注释同步更新，`packages/honox/dist` 重新构建提交。

### 关键判断与理由

1. **pi-schema 错误摘要与 TypeBox 文案不同，测试断言按实际输出改。**
   pi-schema 的错误是 `expected number, got string` / `expected object, got null` /
   `unknown field`，路径是 JSON Pointer；`messageOf` 形状保持 `<label> <path> <原因>[（另有 N 处）]`
   与根路径 `/` 不变。`parseBody` 与 `parseQuery` 的中文外层文案、400 `bad_request` 不变。
2. **默认值回填自实现为 `withDefaults`。** pi-schema 只把 `default` 当 annotation，不填值。
   递归处理对象属性与数组元素，只在缺失（`undefined`）时用 `structuredClone(default)` 补入，
   不覆盖传入值，也不给无默认值的缺失可选字段塞 `undefined` 键。
3. **body 严格校验、query 用 coerce。** `parseBody` 只用 `compile(schema).errors` 不做类型转换；
   `parseQuery` 先按原规则收集原始字符串（只认声明键、空串视为未传、数组键收集重复值否则取最后
   一个），再用 `compile(schema, { coerce: true }).coerce(raw)` 转换，随后回填默认值并校验。
4. **生成器保留漂移断言，reserved names 改为 pi-schema 产物里实际用到的标识符**
   （`arr/bool/num/obj/opt/str/Static/Equals/Assert/registerModel`）；`obj()` 默认 closed，
   等价原生成器的 `{ additionalProperties: false }`。生成物 import 全部 builders，
   因为 `examples/honox-app` 的 tsconfig 未开 `noUnusedLocals`，与既有 `Type` 常驻导入一致。
5. **`dist` 一并重建提交。** `test/gen-models.test.ts` 的漂移 tsc 经由
   `@needle/honox` 的 `dist` 声明取 `registerModel` 类型；若仍留旧 `TSchema` 声明会报
   `missing properties from type 'TSchema'`。重建后 `packages/honox/dist` 仅
   `model.d.ts`、`parse.d.ts` 与 `parse.js` 及其 map 变化。

### 没做成的事与原因

- 没跑任何变异命令（`merge` 的 kick 轮负责验证）。
- 没动 `tasks.md`、没动 `package.json` 的 version（归编排者 / merge）。
- `docs/01.memory.md` 第 47 行仍有旧 `TypeBox schema` 措辞；该文件是 worker 受保护路径
  （`ask_bash` 拒绝写入），需编排者或人类同步改成 pi-schema。
- `docs/specs/12-16T22-31-honox-pi-schema/{spec,tasks}.md` 是本变更说明，保留迁移前后的
  TypeBox 描述，未修改。

### 门禁与测试结果

- 相关单测：`bun run test packages/honox/test/model.test.ts packages/honox/test/parse.test.ts
packages/honox/test/route.test.ts test/gen-models.test.ts` → 46 pass / 0 fail，退出码 0。
- `bun run gates`（完整全档）→ 退出码 0；`1198 pass / 0 fail`；覆盖率：
  got 93.07% / honox 99.41% / logo 95.72% / mutate 98.01% / shell 91.03%；
  `example:typecheck` 与 `node test/smoke/node.mjs`（`node smoke ok`）通过。
- 写完本 worklog 后的 `bun run gates:fast` → 退出码 0；`1198 pass / 0 fail`。
- 全仓排查：源码 / package.json / lockfile / 生成物 / dist 不含 `@sinclair/typebox`；
  非归档 docs 中仅 `docs/01.memory.md` 受保护文件残留旧措辞与变更 spec/tasks 的迁移说明。

### 交付 HEAD 短 sha

本文件所在提交，即 `.delivered` 里的值（工作区与 `main` 之间只有一个提交）。
校验：`git log -1 --format=%h`。
