import { describe, expect, test } from "bun:test";

import {
  gateLogsToPrune,
  gatesLogFile,
  gatesLogNotice,
  latestGatesLog,
  newestToPrune,
  parseGatesLogName,
} from "../src/gate-log-files.js";

/** 一个固定的运行时刻（东八区 2026-11-23 20:15:00.123）。 */
const AT = Date.parse("2026-11-23T20:15:00.123+08:00");

describe("parseGatesLogName：门禁日志文件名的逆向解析", () => {
  test("与 gatesLogFile 同一份命名：写出来的名字能读回去（时间戳 + 结论）", () => {
    const files = [
      gatesLogFile({
        key: "11-23T10-00-x--1",
        phase: "review",
        head: "abcdef1234567890",
        at: AT,
        ok: true,
      }),
      gatesLogFile({
        key: "11-23T10-00-x--1",
        phase: "review",
        head: "abcdef1234567890",
        at: AT,
        ok: false,
      }),
    ];

    expect(parseGatesLogName(files[0]!)).toStrictEqual({
      stamp: "20261123-201500123",
      outcome: "pass",
    });
    expect(parseGatesLogName(files[1]!)?.outcome).toBe("fail");
  });

  test("不是门禁日志（没有时间戳 / 短 sha / 结论词不认识）：`null`", () => {
    for (const file of [
      "11-23T10-00-x--1--review.log",
      "11-23T10-00-x--1--review--20261123-201500123-abcdef12-maybe.log",
      "state.json",
    ]) {
      expect(parseGatesLogName(file)).toBeNull();
    }
  });

  test("`.log` 后面还有尾巴：`null`（结论词后面不许再跟东西）", () => {
    expect(parseGatesLogName("k--review--20261123-201500123-22222222-pass.log.bak")).toBeNull();
    expect(parseGatesLogName("k--review--20261123-201500123-22222222-fail.log.1")).toBeNull();
  });

  test("时间戳拆成 `日期-时刻`：字典序就是时间序", () => {
    const early = parseGatesLogName("k--review--20261123-100000000-11111111-fail.log")!;
    const late = parseGatesLogName("k--review--20261123-201500000-22222222-pass.log")!;

    expect(early.stamp < late.stamp).toBe(true);
  });
});

describe("latestGatesLog：清单里最新的一份", () => {
  const early = "k--1--review--20261123-100000000-11111111-fail.log";
  const late = "k--1--review--20261123-201500000-abcdef12-pass.log";

  test("与目录返回顺序无关：倒序喂入参仍然取到最新的那一份", () => {
    expect(latestGatesLog([late, "state.json", early])?.file).toBe(late);
    expect(latestGatesLog([early, late, "state.json"])?.file).toBe(late);
  });

  test("同毫秒的两份按文件名定序（比较器相等不倒序）", () => {
    // 同一 stamp 的两份：一份 pass 一份 fail，报哪一份必须确定。
    const later = "b--review--20261123-201500000-bbbbbbbb-pass.log";
    const earlier = "a--review--20261123-201500000-aaaaaaaa-fail.log";

    expect(latestGatesLog([later, earlier])?.file).toBe(earlier);
    expect(latestGatesLog([earlier, later])?.file).toBe(earlier);
  });

  test("没有门禁日志：`null`（调用方写「无」，不是「未知」）", () => {
    expect(latestGatesLog(["state.json", "k--1--review.log"])).toBeNull();
    expect(latestGatesLog([])).toBeNull();
  });
});

describe("gatesLogFile / gatesLogNotice", () => {
  test("文件名带东八区日期时刻与短 sha：一次运行一个文件", () => {
    expect(
      gatesLogFile({ key: "k", phase: "review", head: "abcdef1234567890", at: AT, ok: false }),
    ).toBe("k--review--20261123-201500123-abcdef12-fail.log");
    expect(
      gatesLogFile({ key: "k", phase: "merge", head: "abcdef1234567890", at: AT, ok: true }),
    ).toBe("k--merge--20261123-201500123-abcdef12-pass.log");
  });

  test("回执那句带上保留口径（只看回执的人也知道旧日志为何消失）", () => {
    expect(gatesLogNotice("/tmp/x.log")).toContain("完整日志：/tmp/x.log（失败日志全留");
  });
});

describe("gateLogsToPrune：只删超额的**成功**日志", () => {
  const passes = Array.from(
    { length: 4 },
    (_, index) => `k--review--2026112${String(index)}-100000000-11111111-pass.log`,
  );
  const fail = "k--review--20261123-200000000-22222222-fail.log";

  test("超出 keep 的部分：按文件名升序删最旧的，失败日志一份不删", () => {
    expect(
      gateLogsToPrune(
        [...passes, fail, "other--review--20261123-100000000-33333333-pass.log"],
        "k",
        {
          keep: 2,
        },
      ),
    ).toStrictEqual([passes[0]!, passes[1]!]);
  });

  test("刚写的那一份永远不进删除清单（即使它按文件名排在最旧）", () => {
    expect(gateLogsToPrune(passes, "k", { keep: 2, keepFile: passes[0] })).toStrictEqual([
      passes[1]!,
      passes[2]!,
    ]);
  });

  test("不超过 keep：不删", () => {
    expect(gateLogsToPrune(passes, "k", { keep: 4 })).toStrictEqual([]);
  });

  test("keep <= 0：留 1 份（刚写的那份是下界），其余 3 份照删", () => {
    expect(gateLogsToPrune(passes, "k", { keep: 0 })).toStrictEqual([
      passes[0]!,
      passes[1]!,
      passes[2]!,
    ]);
  });
});

/** 通用那一层：stryker 日志（`reports/<时刻>/stryker.log`）用的就是它，筛选由调用方做。 */
describe("newestToPrune：只数份数、按名字删最旧的", () => {
  test("超额的按名字升序删，缺省留 5 份", () => {
    const names = ["2026-11-24T10-00-00", "2026-11-24T11-00-00", "2026-11-24T12-00-00"];

    expect(newestToPrune(names, { keep: 2 })).toStrictEqual([names[0]!]);
    expect(newestToPrune([...names, "2026-11-24T13-00-00", "2026-11-24T14-00-00"])).toStrictEqual(
      [],
    );
  });

  test("刚写的那一份（keepFile）永不留删", () => {
    const names = ["a", "b", "c"];

    expect(newestToPrune(names, { keep: 2, keepFile: "a" })).toStrictEqual(["b"]);
  });

  test("入参乱序也按名字升序删最旧的（不能靠 readdirSync 的顺序）", () => {
    // 升序输入时 `.sort()` 删了也不红：这里故意乱序，钉住排序这一行。
    expect(newestToPrune(["c", "a", "b"], { keep: 2 })).toStrictEqual(["a"]);
  });

  test("文件数少于 keep：一份都不删（`slice(0, 负数)` 会从尾部数，不能靠它兜）", () => {
    // `keep: 5` 与 3 个名字 → overflow = -2。去掉 `overflow <= 0` 这条护栅就会落到
    // `slice(0, -2)`，返回 `["a"]`（把最旧的一份放进删除清单）。
    expect(newestToPrune(["a", "b", "c"], { keep: 5 })).toStrictEqual([]);
    expect(newestToPrune([], { keep: 5 })).toStrictEqual([]);
  });
});
