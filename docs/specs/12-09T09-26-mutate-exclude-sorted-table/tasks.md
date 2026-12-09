# 12-09T09-26-mutate-exclude-sorted-table 任务清单

## 任务组 1

- [ ] 1.1 `stryker.got.conf.json` 的 `mutate` 加 `!packages/got/src/collections/sorted-table.ts`，
      并在 `_comment` 写明排除理由与欠账

## 任务组 2

- [ ] 2.1 `docs/01.memory.md` 记一条：为什么排除 sorted-table、以后怎么补回来

## 交付前

- [ ] JSON 可解析，`mutate` 含排除项
- [ ] `bun run gates` 绿
