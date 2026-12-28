# worklog：12-28T21-41-mutate-infra-stability

## 2026-12-28 第 1 轮

### 本轮做了什么

- `scripts/mutate-host.ts`：新增 `DEFAULT_RSS_MB = 12288`。`guardPlanOf` 在 `NEEDLE_MUTATE_RSS_MB`
  未设时给出 `rssMb: 12288`，设了仍按 `Number(...)` 透传（坏值交给包里的校验抛）；`stallMs` 一字未动。
- `test/mutate-host.test.ts`：更新 `guardPlanOf` 与 `makeHost` 的断言，钉住新默认值 `12288`、
  设了只带设置字段的环境变量覆盖，以及只设 `stallMs` 时 `rssMb` 仍为默认 `12288`。
- `packages/mutate/test/guard-stall.test.ts`：`KILL_DEADLINE_MS` 从 `4000` 放宽到 `6000`（1.5 倍）；
  同步把静默基线 `SILENT` 从 8 秒加长到 12 秒、管道持有基线 `PIPE_HOLDER_SECONDS` 从 6 秒加长到 10 秒，
  保持「耗时在上界内只能是看护真的杀了树 / 拆了管道」的判据。只改测试，未改包源码与配置。

### 关键判断与理由

- **默认值放在宿主而不是包**：spec 明确不改包本身默认 8192，只改 needle 宿主的覆盖值；包侧
  `GuardPlanOverride` 的可选字段语义不变（不传走包默认）。
- **`rssMb` 总是返回、`stallMs` 仍按需返回**：spec 只要求 `rssMb` 缺省 12288，`stallMs` 保持
  「未设不传字段走包里 1200000」。坏值仍不在这里判，避免两处校验各修一半。
- **时限断言取 6000 / 基线 12 秒 / 管道 10 秒**：4 秒在负载下实测到 4.3 秒；6 秒给负载留余量，
  又明显小于 12 秒静默基线与 10 秒管道持有基线，假子进程自己退出仍会撞红上界。
- **不改 `stryker*.conf.json`、不改 `packages/mutate/src`、不改 version / AGENTS.md**：均在范围外。

### 没做成的事与原因

- 没有跑任何变异命令（worker 禁止）：时限断言放宽对变异体的影响由 merge 的 kick 轮验证。
- 没有重建 `packages/mutate/dist`：本轮只改包测试文件，未改包源码，dist 内容无需变化。

### 门禁与测试结果

| 命令                                                                             | 退出码 | 结果                                                                                                                     |
| -------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------ |
| `bun run test test/mutate-host.test.ts packages/mutate/test/guard-stall.test.ts` | 0      | 39 pass / 0 fail，134 expect，2 files                                                                                    |
| `bun run lint`                                                                   | 0      | 0 error（2 个既有 import 排序 warning，未改相关文件）                                                                    |
| `bun run gates:fast`                                                             | 0      | 1649 pass / 0 fail，111 files                                                                                            |
| `bun run gates`                                                                  | 0      | 1649 pass / 0 fail；覆盖率 ai 98.93 / got 94.81 / honox 99.78 / logo 98.07 / mutate 90.72 / shell 93.93；`node smoke ok` |

交付 `HEAD` 短 sha：本文件与代码同一次提交，sha 见 worktree 根的 `.delivered`。
