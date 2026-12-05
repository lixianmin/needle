/**
 * 时间格式（全仓唯一实现）：**存储一律东八区**（`AGENTS.md` §12：存储 / 统计用东 8 区）。
 *
 * 为什么不是 `toISOString()`：那个恒为 UTC，写进盘里再被人读出来时，`2026-11-16T14:53:08Z`
 * 会被当成 14:53 看（实际东八区是 22:53），「刚跑起来」和「卡了两小时」当场反着读。
 *
 * 形状：`2026-11-19T19:20:29.123+08:00`——带显式偏移，谁读都不用猜；同一偏移下**字典序 = 时间序**。
 *
 * 放在 `core/` 而不是 `orch/core/`：服务端的事件 sink（`app/logo.ts`）也要用它，
 * 而 `app/` 不依赖编排包。`orch/core/time.ts` 从这里转出，编排侧调用点不变。
 */

/** 东八区偏移：8 小时。写死而不是取系统时区——存储口径与设备时区无关。 */
const OFFSET_MS = 8 * 60 * 60 * 1000;

/** 东八区的 ISO 串（带 `+08:00` 偏移）。 */
export function isoIn8Timezone(ms: number): string {
  // 平移 8 小时后取 UTC 串，再把结尾的 `Z` 换成显式偏移：数值仍是同一个时刻，含义不再歧义。
  return `${new Date(ms + OFFSET_MS).toISOString().slice(0, -1)}+08:00`;
}

/** 短时间戳：`MM-DDTHH-MM`（东八区），给分支 / lane 名用（git ref 禁止 `:`）。 */
export function shortStampIn8(ms: number): string {
  return isoIn8Timezone(ms).slice(5, 16).replaceAll(":", "-");
}
