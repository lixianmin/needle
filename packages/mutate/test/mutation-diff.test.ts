import { describe, expect, test } from "bun:test";

import { diffReceipt, selectScopedFiles } from "../src/mutation-diff.js";

/** 与仓库 `stryker.conf.json` 同形状的一份：`!` 开头是排除项。 */
const PATTERNS = [
  "core/**/*.ts",
  "orch/core/**/*.ts",
  "orch/host/**/*.ts",
  "orch/net/**/*.ts",
  "orch/ledger/**/*.ts",
  "!**/*.test.ts",
  "!**/*.generated.ts",
];

describe("selectScopedFiles", () => {
  test("交集非空：只留落在 mutate 范围内的改动", () => {
    const changed = ["core/a.ts", "docs/x.md", "orch/core/b.ts", "scripts/c.ts"];

    expect(selectScopedFiles(changed, PATTERNS)).toStrictEqual(["core/a.ts", "orch/core/b.ts"]);
  });

  test("交集为空：改动全在范围外", () => {
    expect(selectScopedFiles(["docs/x.md", "scripts/mutate.ts"], PATTERNS)).toStrictEqual([]);
  });

  test("全被排除：范围目录里的测试与生成代码不算改动", () => {
    const changed = ["core/a.test.ts", "orch/core/b.generated.ts"];

    expect(selectScopedFiles(changed, PATTERNS)).toStrictEqual([]);
  });

  test("orch/ 下的三个目录与 core/：改动同样进 diff 车道", () => {
    const changed = [
      "orch/host/logs.ts",
      "orch/net/kv.ts",
      "orch/ledger/sync.ts",
      "orch/host/logs.test.ts",
    ];

    expect(selectScopedFiles(changed, PATTERNS)).toStrictEqual([
      "orch/host/logs.ts",
      "orch/net/kv.ts",
      "orch/ledger/sync.ts",
    ]);
  });
});

describe("diffReceipt", () => {
  test("四件事都写明：基线、交集文件数、锁、报告路径", () => {
    const lines = diffReceipt({
      base: "main",
      files: ["core/a.ts", "orch/core/b.ts"],
      reportPath: "reports/mutation/mutation.json",
      leaseUrl: "http://127.0.0.1:5011/api/v1/kv_get?key=mutation.lock",
      waitedMs: 0,
    });
    const text = lines.join("\n");

    expect(text).toContain("基线：main");
    expect(text).toContain("交集：2 个文件");
    expect(text).toContain("锁：已拿到（KV ");
    expect(text).toContain("报告：reports/mutation/mutation.json");
    expect(text).toContain("未提交的工作区改动不覆盖");
  });

  test("等过锁就写等了多少：不把「等了 2 秒」念成「立刻拿到」", () => {
    const lines = diffReceipt({
      base: "develop",
      files: ["core/a.ts"],
      reportPath: "reports/mutation/mutation.json",
      leaseUrl: "http://127.0.0.1:5011/api/v1/kv_get?key=mutation.lock",
      waitedMs: 2_000,
    });

    expect(lines.join("\n")).toContain("锁：等了 2 秒后拿到");
  });
});
