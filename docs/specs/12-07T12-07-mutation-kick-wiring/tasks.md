# 12-07T12-07-mutation-kick-wiring 任务清单

## 任务组 1（包补齐 + 本仓接入）

- [ ] 1.1 `packages/mutate` 支持 `inPlace` / 多配置 / 每配置独立 `incrementalFile`，并补单元测试；
      新增 `scripts/mutate-host.ts` + `scripts/mutate-kick.ts`，`package.json` 四个 mutate 脚本改走包

## 任务组 2（stryker 配置全覆盖）

- [ ] 2.1 补 `stryker.got.conf.json` / `stryker.shell.conf.json` / `stryker.mutate.conf.json`，
      三份都 `inPlace: true` + `incremental: true` + 独立 `incrementalFile`，`break` 按实测首轮分数定

## 任务组 3（文档）

- [ ] 3.1 `docs/01.memory.md` 追加多配置增量缓存与 `inPlace` 两条

## 交付前

- [ ] 五个 stryker 配置各跑一轮，报告齐全
- [ ] 第二轮命中增量（日志出现 `using incremental report`，耗时明显下降）
- [ ] `kick` 在主 worktree 返回 0，在 worker worktree 返回 0 且不跑
- [ ] `bun run gates` 绿
