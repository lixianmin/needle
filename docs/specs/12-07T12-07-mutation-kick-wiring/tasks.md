# 12-07T12-07-mutation-kick-wiring 任务清单

## 任务组 1（包补齐 + 本仓接入）

- [ ] 1.1 `packages/mutate` 支持 `inPlace` / 多配置 / 每配置独立 `incrementalFile`，并补单元测试；
      新增 `scripts/mutate-host.ts` + `scripts/mutate-kick.ts`，`package.json` 四个 mutate 脚本改走包

## 任务组 2（stryker 配置全覆盖）

- [ ] 2.1 补 `stryker.got.conf.json` / `stryker.shell.conf.json` / `stryker.mutate.conf.json`，
      三份都 `inPlace: true` + `incremental: true` + 独立 `incrementalFile`；`break` 用实测首轮分数
      （先 0 跑一轮拿分数，再改成略下方），首轮数字写进 worklog
- [ ] 2.2 补 `stryker.example.conf.json`（`examples/honox-app`），同上；示例没有测试就先补最小一条，
      若补不出来停下问人

## 任务组 3（文档）

- [ ] 3.1 `docs/01.memory.md` 追加多配置增量缓存与 `inPlace` 两条

## 交付前

- [ ] 六个 stryker 配置各跑一轮，报告齐全
- [ ] 第二轮命中增量（日志出现 `using incremental report`，耗时明显下降）
- [ ] `kick` 在主 worktree 返回 0，在 worker worktree 返回 0 且不跑
- [ ] `bun run gates` 绿

## 尾巴

- （defer，自动结转）1. in-spec / IMPL: `stryker.mutate.conf.json`:13-17 — `break 0 / low 0 / high 100` 是占位，而退出码只由 `thresholds.break` 定（`packages/mutate/src/run.ts:338` → `summarize()`），这份配置永远不会判失败，mutate 包的变异看护等于没接。修法：编排面给一次首轮 `mutationScore`，按 got/shell 口径改成首轮略下方并删掉 `break_todo_comment`，接手：12-07T12-07-mutation-kick-wiring（tasks.md 2.1 保持未勾，出数后补）（出处 HEAD f676c5c）
- （defer，自动结转）2. out-of-spec / IMPL: `stryker.got.conf.json`:10（shell / mutate 同）— `coverageAnalysis: "off"` 与收窄轮会拼的 `--ignoreStatic`（`packages/mutate/src/mutate-args.ts:126`）互斥：command runner 只能 off，而 `ignoreStatic + 非 perTest` 在 `options-validator.js:132` 直接抛 `ConfigError`，`kick` 的收窄轮一跑就起不来。修法：`strykerArgs()` 去掉 `--ignoreStatic`（AGENTS.md §11.2.8 那条同步改），接手：12-07T12-07-mutation-kick-wiring 1.1（出处 HEAD f676c5c）
- （defer，自动结转）3. out-of-spec / IMPL: `stryker.conf.json`:18-23 — 两份老配置的 `reporters` 没有 `json`，而 `runMutationOutcome()` 按 `jsonReporter.fileName`（缺省 `reports/mutation/mutation.json`）找报告，缺文件即 `code 1 / tally null`（`run.ts:289-312`）。多配置循环接上后 honox / logo 每轮都会被念成「没跑成」。修法：1.1 给两份老配置补 `json` reporter + `jsonReporter.fileName`，接手：12-07T12-07-mutation-kick-wiring 1.1（出处 HEAD f676c5c）
- （defer，自动结转）4. out-of-spec / DESIGN: 三份配置的 `inPlace: true` 与 `AGENTS.md:196`「`--inPlace` 现在是 false……不要开回来」正面冲突；spec A.1 的理由（TS 7 无 `parseConfigFileTextToJson`）只在 spec 里，AGENTS.md 未改。修法：在 `docs/01.memory.md` 记一条 `[AGENTS.md 建议]`（把 §11.2.7 改成「inPlace 由配置决定，TS 7 必须 true」）交人类裁决，接手：12-07T12-07-mutation-kick-wiring 3.1（出处 HEAD f676c5c）
- （defer，自动结转）1. out-of-spec / IMPL: `AGENTS.md`:200 与 `docs/01.memory.md`:34 — `AGENTS.md` §11.2.8 仍写「`ignoreStatic` 只在 diff 车道开」，`docs/01.memory.md` 那条仍写「关掉 incremental」；代码已从 `strykerArgs()` 删掉 `--ignoreStatic`，五份配置全是 `incremental: true` + 独立 `incrementalFile`。`AGENTS.md` 人类维护、本单不能改是对的，但 memory 只有 §11.2.7 的 `[AGENTS.md 建议]`，缺 §11.2.8 那条，也没更正「关掉 incremental」——下一个 agent 照旧文就会把这两处行为改回去。修法：在 `docs/01.memory.md` 补一条 `[AGENTS.md 建议]` 指出 §11.2.8 作废，并把「关掉 incremental」改成「增量 + 每配置独立 `incrementalFile`，只改测试文件不新增用例时必须 `--force`」，接手：12-07T12-07-mutation-kick-wiring 3.1（出处 HEAD 0501067）
