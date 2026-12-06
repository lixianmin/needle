import { describe, expect, test } from "bun:test";

import { SHANGHAI_OFFSET_MS } from "../src/mutation-tally.js";

/**
 * 这张表只有常量与类型，但它在 `mutate` 范围里（台账 `t-m5hym13w`）：没有直接用例的文件等于
 * 靠别人间接覆盖。偏移量被改坏时，报告目录名与开单时刻会一起错 8 小时，却不会有任何用例红。
 */
describe("SHANGHAI_OFFSET_MS", () => {
  test("东八区固定 +8 小时（28800000 毫秒），没有夏令时", () => {
    expect(SHANGHAI_OFFSET_MS).toBe(8 * 60 * 60 * 1_000);
    expect(new Date(Date.UTC(2026, 10, 24, 3, 30) + SHANGHAI_OFFSET_MS).getUTCHours()).toBe(11);
  });
});
