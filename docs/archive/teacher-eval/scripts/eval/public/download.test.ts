import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, spyOn, test } from "bun:test";

import {
  DATA_ROOT,
  downloadCmrc,
  downloadDureader,
  downloadHotpot,
  downloadMmlongDoc,
  downloadMultiHopRag,
  downloadMusique,
  fetchBytes,
  fetchJson,
  main,
  MMLONGDOC_MAX_PDF_BYTES,
  parseArgs,
  rowsOf,
  SAMPLE_LIMIT,
  SAMPLE_SEED,
  totalRowsOf,
  writeJson,
} from "./download.ts";

async function inTemp(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "public-download-"));
  const old = process.cwd();
  process.chdir(dir);
  try {
    await fn(dir);
  } finally {
    process.chdir(old);
    rmSync(dir, { recursive: true, force: true });
  }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function captureOutput(): { readonly text: () => string; readonly restore: () => void } {
  let out = "";
  const spy = spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    out += String(chunk);
    return true;
  });
  return {
    text: () => out,
    restore: () => spy.mockRestore(),
  };
}

describe("命令行参数与响应解析", () => {
  test("parseArgs 默认值、显式值与校验", () => {
    expect(parseArgs([])).toStrictEqual({
      limit: SAMPLE_LIMIT,
      seed: SAMPLE_SEED,
      skipHotpot: false,
      skipMultiHop: false,
      skipMmlong: false,
      skipCmrc: false,
      skipDureader: false,
      skipMusique: false,
    });
    expect(
      parseArgs([
        "--limit",
        "5",
        "--seed",
        "0",
        "--skip-hotpot",
        "--skip-multihop",
        "--skip-mmlong",
        "--skip-cmrc",
        "--skip-dureader",
        "--skip-musique",
      ]),
    ).toStrictEqual({
      limit: 5,
      seed: 0,
      skipHotpot: true,
      skipMultiHop: true,
      skipMmlong: true,
      skipCmrc: true,
      skipDureader: true,
      skipMusique: true,
    });
    expect(() => parseArgs(["--limit"])).toThrow("--limit 缺值");
    expect(() => parseArgs(["--limit", "--seed"])).toThrow("--limit 缺值");
    expect(() => parseArgs(["--limit", "1.5"])).toThrow(/--limit/);
    expect(() => parseArgs(["--limit", "0"])).toThrow(/--limit/);
    expect(() => parseArgs(["--seed", "-1"])).toThrow(/--seed/);
  });

  test("rowsOf 与 totalRowsOf 只认合法字段", () => {
    expect(rowsOf(null)).toStrictEqual([]);
    expect(rowsOf("x")).toStrictEqual([]);
    expect(rowsOf({ rows: [1, 2] })).toStrictEqual([1, 2]);
    expect(rowsOf({ rows: "x" })).toStrictEqual([]);
    expect(totalRowsOf(null)).toBe(0);
    expect(totalRowsOf([])).toBe(0);
    expect(totalRowsOf({ num_rows_total: 3 })).toBe(3);
    expect(totalRowsOf({ num_rows_total: "3" })).toBe(0);
  });

  test("writeJson 建父目录并写 2 空格缩进 JSON", () => {
    withTempDirSync((dir) => {
      const path = join(dir, "a", "b", "data.json");
      writeJson(path, { a: 1 });
      expect(readFileSync(path, "utf8")).toBe('{\n  "a": 1\n}\n');
    });
  });
});

function withTempDirSync(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "public-download-sync-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("fetchJson 与 fetchBytes", () => {
  test("成功解析与 HTTP 错误", async () => {
    const spy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("bad")) {
        return jsonResponse({ error: "x" }, 500);
      }

      if (url.includes("bytes")) {
        return new Response(new Uint8Array([1, 2, 3]));
      }

      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch);
    try {
      expect(await fetchJson("https://example.test/good")).toStrictEqual({ ok: true });
      await expect(fetchJson("https://example.test/bad")).rejects.toThrow(/HTTP 500/u);
      expect(await fetchBytes("https://example.test/bytes")).toStrictEqual(
        new Uint8Array([1, 2, 3]),
      );
      await expect(fetchBytes("https://example.test/bad")).rejects.toThrow(/HTTP 500/u);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("各数据集下载", () => {
  test("downloadHotpot 拉两页并落 rows/meta", async () => {
    await inTemp(async () => {
      const urls: string[] = [];
      const spy = spyOn(globalThis, "fetch").mockImplementation((async (
        input: RequestInfo | URL,
      ) => {
        const url = String(input);
        urls.push(url);
        const offset = new URL(url).searchParams.get("offset");
        return jsonResponse({ rows: offset === "0" ? [{ r: 1 }] : [{ r: 2 }] });
      }) as unknown as typeof fetch);
      const output = captureOutput();
      try {
        await downloadHotpot();
        expect(urls).toHaveLength(2);
        expect(urls[0]).toContain("offset=0&length=100");
        expect(urls[1]).toContain("offset=100&length=100");
        const rows = JSON.parse(readFileSync(join(DATA_ROOT, "hotpotqa", "rows.json"), "utf8"));
        expect(rows).toStrictEqual({ rows: [{ r: 1 }, { r: 2 }] });
        const meta = JSON.parse(readFileSync(join(DATA_ROOT, "hotpotqa", "meta.json"), "utf8"));
        expect(meta).toMatchObject({
          pages: 2,
          pageSize: 100,
          rows: 2,
          license: "CC BY-SA 4.0",
        });
        expect(output.text()).toContain("HotpotQA：2 行");
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });

  test("downloadMusique 写 dev.jsonl 与 meta", async () => {
    await inTemp(async () => {
      const spy = spyOn(globalThis, "fetch").mockImplementation(
        (async () => new Response('{"id":"m"}\n')) as unknown as typeof fetch,
      );
      const output = captureOutput();
      try {
        await downloadMusique();
        const file = join(DATA_ROOT, "musique", "dev.jsonl");
        expect(readFileSync(file, "utf8")).toBe('{"id":"m"}\n');
        const meta = JSON.parse(readFileSync(join(DATA_ROOT, "musique", "meta.json"), "utf8"));
        expect(meta).toMatchObject({ bytes: 11, license: "CC BY 4.0" });
        expect(output.text()).toContain("MuSiQue");
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });

  test("downloadMultiHopRag 写两文件与 meta，非数组计 0", async () => {
    await inTemp(async () => {
      let payloads: unknown[] = [[{ query: "q" }], [{ url: "u" }]];
      const spy = spyOn(globalThis, "fetch").mockImplementation((async () =>
        jsonResponse(payloads.shift())) as unknown as typeof fetch);
      const output = captureOutput();
      try {
        await downloadMultiHopRag();
        expect(
          JSON.parse(readFileSync(join(DATA_ROOT, "multihoprag", "queries.json"), "utf8")),
        ).toStrictEqual([{ query: "q" }]);
        expect(output.text()).toContain("1 题 / 1 篇");

        payloads = [{ not: "array" }, { not: "array" }];
        await downloadMultiHopRag();
        expect(output.text()).toContain("0 题 / 0 篇");
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });

  test("downloadCmrc 落 rows/meta", async () => {
    await inTemp(async () => {
      const spy = spyOn(globalThis, "fetch").mockImplementation((async () =>
        jsonResponse({ rows: [{ row: { id: "c" } }] })) as unknown as typeof fetch);
      const output = captureOutput();
      try {
        await downloadCmrc();
        expect(
          JSON.parse(readFileSync(join(DATA_ROOT, "cmrc2018", "rows.json"), "utf8")),
        ).toStrictEqual({ rows: [{ row: { id: "c" } }] });
        const meta = JSON.parse(readFileSync(join(DATA_ROOT, "cmrc2018", "meta.json"), "utf8"));
        expect(meta.rows).toBe(1);
        expect(output.text()).toContain("CMRC2018：1 行");
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });

  test("downloadMmlongDoc 分页、过滤大 PDF、抽样并下载", async () => {
    await inTemp(async () => {
      const urls: string[] = [];
      const pdfBytes = new Uint8Array(1024);
      const row = (docId: string, pages: string) => ({
        row: {
          doc_id: docId,
          doc_type: "pdf",
          question: "Q?",
          answer: "2",
          evidence_pages: pages,
          evidence_sources: "['s']",
          answer_format: "Int",
        },
      });
      const spy = spyOn(globalThis, "fetch").mockImplementation((async (
        input: RequestInfo | URL,
      ) => {
        const url = String(input);
        urls.push(url);
        if (url.includes("datasets-server")) {
          const offset = new URL(url).searchParams.get("offset");
          return jsonResponse(
            offset === "0"
              ? { num_rows_total: 2, rows: [row("doc-a.pdf", "[1]")] }
              : { num_rows_total: 2, rows: [row("doc-big.pdf", "[1]")] },
          );
        }

        if (url.includes("/tree/main/documents")) {
          return jsonResponse([
            { path: "documents/doc-a.pdf", size: 100 },
            { path: "documents/doc-big.pdf", size: MMLONGDOC_MAX_PDF_BYTES + 1 },
            { path: "other/x.pdf", size: 10 },
            { path: "documents/bad.pdf", size: "x" },
            null,
          ]);
        }

        if (url.includes("/resolve/main/documents/doc-a.pdf")) {
          return new Response(pdfBytes);
        }

        throw new Error(`unexpected url ${url}`);
      }) as unknown as typeof fetch);
      const output = captureOutput();
      try {
        await downloadMmlongDoc(parseArgs(["--limit", "2", "--seed", "1"]));
        expect(urls.some((url) => url.includes("offset=1&length=100"))).toBe(true);
        expect(existsSync(join(DATA_ROOT, "mmlongdoc", "documents", "doc-a.pdf"))).toBe(true);
        const selection = JSON.parse(
          readFileSync(join(DATA_ROOT, "mmlongdoc", "selection.json"), "utf8"),
        );
        expect(selection.allowedDocIds).toStrictEqual(["doc-a.pdf"]);
        expect(selection.docIds).toStrictEqual(["doc-a.pdf"]);
        expect(selection.limit).toBe(2);
        expect(selection.seed).toBe(1);
        expect(selection.sampleIds).toHaveLength(1);
        const meta = JSON.parse(readFileSync(join(DATA_ROOT, "mmlongdoc", "meta.json"), "utf8"));
        expect(meta).toMatchObject({
          rows: 2,
          sampledQuestions: 1,
          docCount: 1,
          maxPdfBytes: MMLONGDOC_MAX_PDF_BYTES,
        });
        expect(output.text()).toContain("PDF doc-a.pdf");
        expect(output.text()).toContain("MMLongBench-Doc：2 行");
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });

  test("downloadMmlongDoc 非数组 tree 按空处理", async () => {
    await inTemp(async () => {
      const spy = spyOn(globalThis, "fetch").mockImplementation((async (
        input: RequestInfo | URL,
      ) => {
        const url = String(input);
        if (url.includes("datasets-server")) {
          return jsonResponse({ num_rows_total: 0, rows: [] });
        }

        return jsonResponse({ not: "array" });
      }) as unknown as typeof fetch);
      const output = captureOutput();
      try {
        await downloadMmlongDoc(parseArgs(["--limit", "1", "--seed", "1"]));
        const selection = JSON.parse(
          readFileSync(join(DATA_ROOT, "mmlongdoc", "selection.json"), "utf8"),
        );
        expect(selection.allowedDocIds).toStrictEqual([]);
        expect(selection.sampleIds).toStrictEqual([]);
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });
});

describe("downloadDureader", () => {
  test("已有 dev.json 时不 fetch，只写 meta", async () => {
    await inTemp(async () => {
      const dir = join(DATA_ROOT, "dureader");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "dev.json"), "{}");
      let called = false;
      const spy = spyOn(globalThis, "fetch").mockImplementation((async () => {
        called = true;
        return new Response("nope", { status: 500 });
      }) as unknown as typeof fetch);
      const output = captureOutput();
      try {
        await downloadDureader();
        expect(called).toBe(false);
        expect(JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")).split).toBe("dev.json");
        expect(output.text()).toContain("DuReader_robust");
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });

  test("缺 dev.json 时下载解压并清理中间文件", async () => {
    await inTemp(async (root) => {
      const src = join(root, "src");
      mkdirSync(join(src, "dureader_robust-data"), { recursive: true });
      writeFileSync(join(src, "dureader_robust-data", "dev.json"), '{"data":[]}');
      const tarPath = join(root, "src.tar.gz");
      const built = Bun.spawnSync(["tar", "-czf", tarPath, "-C", src, "dureader_robust-data"]);
      expect(built.exitCode).toBe(0);
      const tarBytes = readFileSync(tarPath);
      const spy = spyOn(globalThis, "fetch").mockImplementation(
        (async () => new Response(tarBytes)) as unknown as typeof fetch,
      );
      const output = captureOutput();
      try {
        await downloadDureader();
        const target = join(DATA_ROOT, "dureader", "dev.json");
        expect(readFileSync(target, "utf8")).toBe('{"data":[]}');
        expect(existsSync(join(DATA_ROOT, "dureader", "dureader_robust-data"))).toBe(false);
        expect(existsSync(join(DATA_ROOT, "dureader", "dureader_robust-data.tar.gz"))).toBe(false);
        expect(output.text()).toContain(target);
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });

  test("坏压缩包报错；压缩包缺 dev.json 报错", async () => {
    await inTemp(async (root) => {
      let bytes = new TextEncoder().encode("not a tar");
      const spy = spyOn(globalThis, "fetch").mockImplementation(
        (async () => new Response(bytes)) as unknown as typeof fetch,
      );
      try {
        await expect(downloadDureader()).rejects.toThrow(/解压 DuReader_robust 失败/u);
        rmSync(join(DATA_ROOT, "dureader"), { recursive: true, force: true });

        const src = join(root, "src2");
        mkdirSync(join(src, "dureader_robust-data"), { recursive: true });
        writeFileSync(join(src, "dureader_robust-data", "other.txt"), "x");
        const tarPath = join(root, "src2.tar.gz");
        const built = Bun.spawnSync(["tar", "-czf", tarPath, "-C", src, "dureader_robust-data"]);
        expect(built.exitCode).toBe(0);
        bytes = new Uint8Array(readFileSync(tarPath));
        await expect(downloadDureader()).rejects.toThrow(/没有 dev\.json/u);
      } finally {
        spy.mockRestore();
      }
    });
  });
});

describe("main", () => {
  test("全部 skip 时不发请求", async () => {
    await inTemp(async () => {
      let called = false;
      const spy = spyOn(globalThis, "fetch").mockImplementation((async () => {
        called = true;
        return new Response("{}");
      }) as unknown as typeof fetch);
      const output = captureOutput();
      try {
        const code = await main([
          "--skip-hotpot",
          "--skip-multihop",
          "--skip-mmlong",
          "--skip-cmrc",
          "--skip-dureader",
          "--skip-musique",
        ]);
        expect(code).toBe(0);
        expect(called).toBe(false);
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });

  test("不传 skip 时跑完六集下载", async () => {
    await inTemp(async () => {
      mkdirSync(join(DATA_ROOT, "dureader"), { recursive: true });
      writeFileSync(join(DATA_ROOT, "dureader", "dev.json"), "{}");
      const calls: string[] = [];
      const spy = spyOn(globalThis, "fetch").mockImplementation((async (
        input: RequestInfo | URL,
      ) => {
        const url = String(input);
        calls.push(url);
        if (url.includes("hotpotqa")) {
          return jsonResponse({ rows: [] });
        }

        if (url.includes("MultiHopRAG")) {
          return jsonResponse([]);
        }

        if (url.includes("MMLongBench-Doc&") || url.includes("MMLongBench-Doc%2F")) {
          return jsonResponse({ num_rows_total: 0, rows: [] });
        }

        if (url.includes("/api/datasets/yubo2333/MMLongBench-Doc/tree")) {
          return jsonResponse([]);
        }

        if (url.includes("cmrc2018")) {
          return jsonResponse({ rows: [] });
        }

        if (url.includes("MuSiQue")) {
          return new Response("{}]\n");
        }

        throw new Error(`unexpected url ${url}`);
      }) as unknown as typeof fetch);
      const output = captureOutput();
      try {
        expect(await main([])).toBe(0);
        expect(calls.some((url) => url.includes("hotpotqa"))).toBe(true);
        expect(calls.some((url) => url.includes("MultiHopRAG"))).toBe(true);
        expect(calls.some((url) => url.includes("MMLongBench-Doc"))).toBe(true);
        expect(calls.some((url) => url.includes("cmrc2018"))).toBe(true);
        expect(calls.some((url) => url.includes("MuSiQue"))).toBe(true);
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });
});
