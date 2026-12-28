import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, mock, test } from "bun:test";

const require = createRequire(import.meta.url);
const realFsPromises = require("node:fs/promises") as typeof import("node:fs/promises");
let readdirOverride: { dir: string; names: string[] } | undefined;

mock.module("node:fs/promises", () => ({
  ...realFsPromises,
  readdir: async (path: unknown, options?: unknown) => {
    if (readdirOverride !== undefined && String(path) === readdirOverride.dir) {
      return readdirOverride.names;
    }

    return (realFsPromises.readdir as unknown as (p: unknown, o?: unknown) => Promise<string[]>)(
      path,
      options,
    );
  },
}));

const { createLogFiles } = await import("../src/log-files.js");

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "logo-log-files-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("createLogFiles sample", () => {
  test("list 返回的 entry 带末尾 5 行 sample", async () => {
    const dir = tempDir();
    const lines = Array.from({ length: 10 }, (_, index) => `line-${index}`);
    writeFileSync(join(dir, "info.log"), `${lines.join("\n")}\n`);

    const files = await createLogFiles({ dir }).list();
    expect(files).toHaveLength(1);
    expect(files[0]?.sample?.split("\n")).toEqual(lines.slice(5));
  });

  test("文件不足 5 行时 sample 为全部行", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "info.log"), "a\nb\n");

    const files = await createLogFiles({ dir }).list();
    expect(files[0]?.sample).toBe("a\nb");
  });

  test("空文件 sample 为空字符串", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "info.log"), "");

    const files = await createLogFiles({ dir }).list();
    expect(files[0]?.sample).toBe("");
  });

  test("超长行截断到 200 字符", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "info.log"), `${"x".repeat(300)}\n`);

    const files = await createLogFiles({ dir }).list();
    expect(files[0]?.sample?.length).toBe(200);
  });

  test("末行无换行符也计入 sample", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "info.log"), "a\nb\nc");

    const files = await createLogFiles({ dir }).list();
    expect(files[0]?.sample).toBe("a\nb\nc");
  });

  test("空行不占 5 行名额，且内容为 Stryker was here! 的行照常保留", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "info.log"), "a\n\nb\nStryker was here!\nc\nd\ne\n");

    const files = await createLogFiles({ dir }).list();
    expect(files[0]?.sample).toBe("b\nStryker was here!\nc\nd\ne");
  });

  test("最后一行恰为 Stryker was here! 时不会被当成空尾行 pop 掉", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "info.log"), "a\nb\nc\nd\nStryker was here!");

    const files = await createLogFiles({ dir }).list();
    expect(files[0]?.sample).toBe("a\nb\nc\nd\nStryker was here!");
  });

  test("行长超过读取窗口时扩大窗口凑满 5 行", async () => {
    const dir = tempDir();
    // 每行 1000 字符：末尾 5 行共约 5KB，超过初始 4KB 窗口
    const lines = Array.from({ length: 10 }, (_, index) => `line-${index}-`.padEnd(1000, "y"));
    writeFileSync(join(dir, "info.log"), `${lines.join("\n")}\n`);

    const files = await createLogFiles({ dir }).list();
    // 每行会被 sample 的 200 字符截断规则剪短；本测试只钉「窗口扩大后凑满 5 行」
    expect(files[0]?.sample?.split("\n")).toEqual(lines.slice(5).map((line) => line.slice(0, 200)));
  });

  test("打不开的文件 sample 为空串而不是报错", async () => {
    const dir = tempDir();
    const path = join(dir, "secret.log");
    writeFileSync(path, "secret");
    chmodSync(path, 0o000);
    try {
      const files = await createLogFiles({ dir }).list();
      expect(files[0]?.sample).toBe("");
    } finally {
      chmodSync(path, 0o600);
    }
  });
});

type HandleProto = {
  close: (...args: unknown[]) => unknown;
  read: (...args: unknown[]) => unknown;
  stat: (...args: unknown[]) => unknown;
};

async function withHandleSpy(
  fail: "read" | "stat" | undefined,
  run: (calls: { close: number; readLengths: number[] }) => Promise<void>,
): Promise<void> {
  const probeDir = tempDir();
  const probePath = join(probeDir, "probe.tmp");
  writeFileSync(probePath, "x");
  const probe = await realFsPromises.open(probePath, "r");
  const proto = Object.getPrototypeOf(probe) as HandleProto;
  const originalClose = proto.close;
  const originalRead = proto.read;
  const originalStat = proto.stat;
  const calls = { close: 0, readLengths: [] as number[] };

  proto.close = function patchedClose(this: unknown, ...args: unknown[]) {
    calls.close += 1;
    return originalClose.apply(this, args);
  };

  proto.read = function patchedRead(this: unknown, ...args: unknown[]) {
    calls.readLengths.push(args[2] as number);
    if (fail === "read") {
      throw new Error("read boom");
    }

    return originalRead.apply(this, args);
  };

  if (fail === "stat") {
    proto.stat = function failingStat() {
      throw new Error("stat boom");
    };
  }

  try {
    await run(calls);
  } finally {
    proto.close = originalClose;
    proto.read = originalRead;
    proto.stat = originalStat;
    await probe.close();
  }
}

describe("createLogFiles list / read 边界", () => {
  test("list 按文件名排序，不依赖 readdir 返回顺序", async () => {
    const dir = tempDir();
    for (const name of ["z.log", "m.log", "a.log"]) {
      writeFileSync(join(dir, name), "x");
    }

    readdirOverride = { dir, names: ["z.log", "m.log", "a.log"] };
    try {
      const files = await createLogFiles({ dir }).list();
      expect(files.map((file) => file.name)).toEqual(["a.log", "m.log", "z.log"]);
    } finally {
      readdirOverride = undefined;
    }
  });

  test("list / read 正常路径都会关闭 FileHandle", async () => {
    await withHandleSpy(undefined, async (calls) => {
      const dir = tempDir();
      writeFileSync(join(dir, "info.log"), "a\nb\n");
      const logFiles = createLogFiles({ dir });

      const files = await logFiles.list();
      expect(files[0]?.sample).toBe("a\nb");
      expect(calls.close).toBe(1);

      expect(await logFiles.read("info.log")).toBe("a\nb\n");
      expect(calls.close).toBe(2);
    });
  });

  test("list / read 异常路径也关闭 FileHandle", async () => {
    await withHandleSpy("read", async (calls) => {
      const dir = tempDir();
      writeFileSync(join(dir, "info.log"), "a\nb\n");

      const files = await createLogFiles({ dir }).list();
      expect(files[0]?.sample).toBe("");
      expect(calls.close).toBe(1);
    });

    await withHandleSpy("stat", async (calls) => {
      const dir = tempDir();
      writeFileSync(join(dir, "info.log"), "a\nb\n");

      expect(await createLogFiles({ dir }).read("info.log")).toBeNull();
      expect(calls.close).toBe(1);
    });
  });

  test("尾读窗口首轮只读取窗口大小的字节", async () => {
    await withHandleSpy(undefined, async (calls) => {
      const dir = tempDir();
      const lines = Array.from({ length: 10 }, (_, index) => `line-${index}-`.padEnd(1000, "y"));
      writeFileSync(join(dir, "info.log"), `${lines.join("\n")}\n`);

      const files = await createLogFiles({ dir }).list();
      expect(files[0]?.sample?.split("\n")).toEqual(lines.slice(5).map((line) => line.slice(0, 200)));
      expect(calls.readLengths[0]).toBe(4 * 1024);
    });
  });
  test("只列 .log 普通文件：非日志、符号链接、坏名字都跳过", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "info.log"), "x");
    writeFileSync(join(dir, "secret.txt"), "x");
    writeFileSync(join(dir, "a\\b.log"), "x");
    symlinkSync(join(dir, "info.log"), join(dir, "link.log"));
    mkdirSync(join(dir, "dir.log"));

    const files = await createLogFiles({ dir }).list();
    expect(files.map((file) => file.name)).toEqual(["info.log"]);
    expect(await createLogFiles({ dir }).read("secret.txt")).toBeNull();
    expect(await createLogFiles({ dir }).read("a\\b.log")).toBeNull();
    expect(await createLogFiles({ dir }).read("link.log")).toBeNull();
    expect(await createLogFiles({ dir }).read("dir.log")).toBeNull();
  });

  test("目录不存在时 list 返回空数组", async () => {
    const dir = tempDir();
    expect(await createLogFiles({ dir }).list()).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });

  test("read 拒绝路径分隔符、不存在文件；正常文件返回内容", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "info.log"), "ok");
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "nested.log"), "nested");
    const logFiles = createLogFiles({ dir });

    expect(await logFiles.read("info.log")).toBe("ok");
    expect(await logFiles.read("missing.log")).toBeNull();
    expect(await logFiles.read("sub/nested.log")).toBeNull();
    expect(await logFiles.read("..log")).toBeNull();
    expect(await logFiles.read("info.log\0x")).toBeNull();
  });

  test("maxFileBytes 边界：相等可读，超出返回 null；默认上限 8MB", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "exact.log"), "12345");
    writeFileSync(join(dir, "big.log"), "123456");
    const small = createLogFiles({ dir, maxFileBytes: 5 });
    expect(await small.read("exact.log")).toBe("12345");
    expect(await small.read("big.log")).toBeNull();

    const hugeDir = tempDir();
    writeFileSync(join(hugeDir, "huge.log"), Buffer.alloc(8 * 1024 * 1024 + 1, 120));
    expect(await createLogFiles({ dir: hugeDir }).read("huge.log")).toBeNull();
  });

  test("目录可读但不可进入时 lstat 失败被当作跳过", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "info.log"), "x");
    chmodSync(dir, 0o400);
    try {
      expect(await createLogFiles({ dir }).list()).toEqual([]);
    } finally {
      chmodSync(dir, 0o700);
    }
  });
});
