# worklog：12-28T21-16-mutate-worktree-deps--1

## 本轮做了什么

- `scripts/mutate-host.ts`：新增 `prepareTree(root, run)`，worktree 根没有 `node_modules` 时在根上跑
  `bun install --frozen-lockfile`（失败抛原因，带 stderr 片段），随后调用 `prepareExampleDeps`；
  `makeHost` 的 `prepareTree` 从 `prepareExampleDeps` 改指新函数。
- `scripts/mutate-host.ts`：新增可注入的 `BunInstallRunner`（生产实现走 `spawnSync("bun", …)`），
  `prepareExampleDeps` 也改成接收同一个 runner，默认行为不变。
- `test/mutate-host.test.ts`：补三条用例（无 `node_modules` 在传入路径跑 install / 已有不重复跑且示例 app 照常装 /
  失败抛带 stderr 片段的原因），并更新 `makeHost` 里 `prepareTree` 的引用断言。

## 关键判断与理由

- 不在 worktree 根软链到主仓 `node_modules`：会改写主仓 `node_modules/@needle/*` 链接。
- 不真实跑 `bun install` 做单测：通过注入 runner 记录 `cwd` 与参数，验证两段准备与失败路径。

## 没做成的事与原因

- 未跑任何变异命令（交 `merge` 的 kick 轮验证）。

## 门禁与测试结果

- 相关单测：`bun run test test/mutate-host.test.ts` → 30 pass / 0 fail，退出码 0。
- `bun run lint` → 退出码 0（0 error，2 条既有 warning 在 `packages/ai`，与本单无关）。
- `bun run gates:fast` → 1649 pass / 0 fail（111 files），退出码 0。

## 写完 worklog 后的门禁

- `bun run gates:fast` → 1649 pass / 0 fail（111 files），退出码 0。

## 交付 HEAD 短 sha

见 `.delivered`。
