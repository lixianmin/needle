import { describe, expect, test } from "bun:test";

import { DRYRUN_DISCIPLINE } from "../src/mutation-discipline.js";

describe("DRYRUN_DISCIPLINE", () => {
  test("整句逐字钉住：开单正文与合并回执共用这一句", () => {
    expect(DRYRUN_DISCIPLINE).toBe(
      "没跑成的条目不许直接 cancel：要么给根因并修，要么并入同根因的既有条目，关闭理由里写清并入哪一条",
    );
  });
});
