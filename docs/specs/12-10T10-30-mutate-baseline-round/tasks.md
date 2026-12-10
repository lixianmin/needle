# 12-10T10-30-mutate-baseline-round 任务清单

## 任务组 1

- [ ] 1.1 `stryker.shell.conf.json` 的 `mutate` 加 `!packages/shell/src/ui/**` 与 `!packages/shell/src/web/responsex.ts`，
      注释写明依据（AGENTS §11.2.6 渲染胶水不进 mutate；`web/body.ts` 是安全边界，必须留在范围内）

## 任务组 2

- [ ] 2.1 逐配置实测（编排面执行）：五份配置的变异体数 / 耗时 / 峰值 RSS / 分数，写进 worklog 表格
- [ ] 2.2 按实测重定 `stryker.shell.conf.json` 的 thresholds（只涨不跌；下调需写明范围变了）
- [ ] 2.3 `stryker.mutate.conf.json` 若超 90 分钟，给出收窄建议

## 交付前

- [ ] 一整轮 `bun run mutate` 五份配置都出报告
- [ ] `mutation.base.p-3ea47dxr` 推进到当前 HEAD
- [ ] `bun run gates` 绿

## 尾巴

- （defer，自动结转）1. out-of-spec / DESIGN: `packages/shell/src/ui/fetch-adapter.ts:49`（`createFrameParser` 跨 chunk 分帧、`:14` token 存取）、`ui/resizer.ts:74`（夹取规则）、`ui/history.ts:17`（`slice(-HISTORY_LIMIT)`）— 这些是手写解析与边界判定，不是渲染胶水，`!packages/shell/src/ui/**` 整目录排除把它们一起拿出 mutate，spec「11 个 UI 文件 = 渲染胶水」的前提对这几个文件不成立。修法：把 `ui/**` 细化成按文件的 `!` 清单（只排 dom/style/layout/view/script.generated 一类纯 DOM 薄壳），接手：12-10T10-30-mutate-baseline-round 2.2（若上一轮已登账，把 specRef 从「按实测重定 thresholds」改成含按文件细化）。（出处 HEAD ce98a68）
- （defer，自动结转）2. out-of-spec / IMPL: `docs/specs/12-10T10-30-mutate-baseline-round/tasks.md:7` — 任务 1.1 仍写「加 `!packages/shell/src/web/**`」，与 spec.md 的 2026-12-10 更正和当前配置冲突；照 tasks.md 干活的下一单会把 `web/body.ts` 重新排出去。修法：把该行改成 `!packages/shell/src/web/responsex.ts`，接手：12-10T10-30-mutate-baseline-round（编排者改，非交付写域）。（出处 HEAD ce98a68）
