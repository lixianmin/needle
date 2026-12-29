import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, spyOn, test } from "bun:test";

import { migrate, openDb } from "../../../app/dao/db.ts";
import {
  buildHotpot,
  buildMusique,
  importDir,
  main,
  type ManifestFile,
  pdfPagesAsMarkdown,
  readJson,
  sha256Of,
  SUITE_CMRC,
  SUITE_HOTPOT,
  SUITE_MMLONGDOC,
  unitsByPathOf,
  writeCorpusDocs,
  writeSuite,
  writeText,
} from "./build.ts";
import { DATA_ROOT } from "./download.ts";

async function inTemp(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "public-build-"));
  const old = process.cwd();
  process.chdir(dir);
  try {
    await fn(dir);
  } finally {
    process.chdir(old);
    rmSync(dir, { recursive: true, force: true });
  }
}

function captureOutput(): {
  readonly restore: () => void;
  readonly err: () => string;
  readonly out: () => string;
} {
  let out = "";
  let err = "";
  const outSpy = spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    out += String(chunk);
    return true;
  });
  const errSpy = spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    err += String(chunk);
    return true;
  });
  return {
    out: () => out,
    err: () => err,
    restore: () => {
      outSpy.mockRestore();
      errSpy.mockRestore();
    },
  };
}

function makePdf(pageTexts: readonly string[]): Uint8Array {
  const objects: string[] = [];
  const pageCount = pageTexts.length;
  const pageIds = pageTexts.map((_, index) => 3 + index);
  const fontId = 3 + pageCount;
  const contentStartId = fontId + 1;
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`;
  for (let index = 0; index < pageCount; index += 1) {
    const contentId = contentStartId + index;
    objects[3 + index] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`;
    const escaped = (pageTexts[index] ?? "")
      .replaceAll("\\", "\\\\")
      .replaceAll("(", "\\(")
      .replaceAll(")", "\\)");
    const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
    objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  }

  objects[fontId] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = body.length;
    body += `${id} 0 obj\n${objects[id] ?? ""}\nendobj\n`;
  }

  const xrefOffset = body.length;
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    body += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }

  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

function writeFixtures(): void {
  writeJson("scripts/eval/datasets/benchmark/manifest.json", { versions: {} });
  writeJson(join(DATA_ROOT, "hotpotqa", "rows.json"), {
    rows: [
      {
        row: {
          id: "h1",
          question: "Q hotpot?",
          answer: "A1",
          supporting_facts: { title: ["Doc One", "Doc Two"] },
          context: {
            title: ["Doc One", "Doc Two"],
            sentences: [["First sentence about A1."], ["Second sentence about B."]],
          },
        },
      },
    ],
  });
  writeJson(join(DATA_ROOT, "cmrc2018", "rows.json"), {
    rows: [
      {
        row: {
          id: "c1",
          context: "甲。乙。",
          question: "问？",
          answers: { text: ["甲"], answer_start: [0] },
        },
      },
    ],
  });
  const musiquePath = join(DATA_ROOT, "musique", "dev.jsonl");
  mkdirSync(dirname(musiquePath), { recursive: true });
  writeFileSync(
    musiquePath,
    `${JSON.stringify({
      id: "m1",
      question: "Q musique?",
      answer: "A2",
      paragraphs: [
        { idx: 0, title: "Doc M1", paragraph_text: "First.", is_supporting: true },
        { idx: 1, title: "Doc M2", paragraph_text: "Second.", is_supporting: true },
      ],
    })}\n`,
  );
  writeJson(join(DATA_ROOT, "dureader", "dev.json"), {
    data: [
      {
        title: "t",
        paragraphs: [
          {
            context: "丙。丁。",
            qas: [
              {
                id: "d1",
                question: "问？",
                answers: [{ text: "丙", answer_start: -1 }],
              },
            ],
          },
        ],
      },
    ],
  });
  writeJson(join(DATA_ROOT, "mmlongdoc", "selection.json"), {
    limit: 2,
    seed: 1,
    allowedDocIds: ["doc-a.pdf"],
  });
  writeJson(join(DATA_ROOT, "mmlongdoc", "rows.json"), {
    rows: [
      {
        row: {
          doc_id: "doc-a.pdf",
          doc_type: "pdf",
          question: "Q mmlong?",
          answer: "2",
          evidence_pages: "[1]",
          evidence_sources: "['s1']",
          answer_format: "Int",
        },
      },
      {
        row: {
          doc_id: "doc-a.pdf",
          doc_type: "pdf",
          question: "Q skip?",
          answer: "3",
          evidence_pages: "[9]",
          evidence_sources: "['s2']",
          answer_format: "Int",
        },
      },
    ],
  });
  const pdfPath = join(DATA_ROOT, "mmlongdoc", "documents", "doc-a.pdf");
  mkdirSync(dirname(pdfPath), { recursive: true });
  writeFileSync(pdfPath, makePdf(["Hello page one", ""]));
}

describe("构建辅助函数", () => {
  test("readJson / writeText / sha256Of 可读写并建目录", async () => {
    await inTemp(() => {
      const path = join("nested", "dir", "value.json");
      writeText(path, '{"a":1}');
      expect(readJson(path)).toStrictEqual({ a: 1 });
      expect(sha256Of("abc")).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      );
      expect(Array.from(sha256Of(""))).toHaveLength(64);
      expect(existsSync(path)).toBe(true);
    });
  });

  test("writeCorpusDocs 清旧文件并写 trim / (empty)", async () => {
    await inTemp((root) => {
      const dir = join(root, "corpus");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "stale.md"), "stale");
      writeCorpusDocs(dir, [
        { path: "a.md", text: "  hello  " },
        { path: "b.md", text: "   \n " },
      ]);
      expect(existsSync(join(dir, "stale.md"))).toBe(false);
      expect(readFileSync(join(dir, "a.md"), "utf8")).toBe("hello\n");
      expect(readFileSync(join(dir, "b.md"), "utf8")).toBe("(empty)\n");
    });
  });

  test("unitsByPathOf 按 sourcePath 分组，null 归空串并保序", () => {
    const unit = (id: string, sourcePath: string | null) => ({
      id,
      sourcePath,
    });
    const map = unitsByPathOf([
      unit("u1", "a.md"),
      unit("u2", null),
      unit("u3", "a.md"),
      unit("u4", ""),
    ] as never);
    expect(map.get("a.md")?.map((item) => item.id)).toStrictEqual(["u1", "u3"]);
    expect(map.get("")?.map((item) => item.id)).toStrictEqual(["u2", "u4"]);
  });

  test("writeSuite 写 JSONL、更新 manifest 并对齐 sha256", async () => {
    await inTemp((root) => {
      const output = captureOutput();
      try {
        const manifest: ManifestFile = { versions: {} };
        const question = {
          id: "q1",
          version: "public-custom",
          bookId: "b1",
          scope: { kind: "book" as const },
          kind: "fact" as const,
          text: "Q?",
          expects: ["A"],
          answerType: "short",
          answerable: true,
          mustCite: true,
          goldUnitIds: ["u1"],
          costBudget: 12000,
          source: "custom",
          sourceRef: "custom#1",
          goldAnswers: ["A"],
        };
        writeSuite(manifest, "public-custom", [question], "src", "License");
        writeSuite(manifest, "plain", [], "src2", "License2");
        const file = join(
          root,
          "scripts",
          "eval",
          "datasets",
          "public",
          "custom",
          "questions.jsonl",
        );
        const text = readFileSync(file, "utf8");
        expect(text.endsWith("\n")).toBe(true);
        expect(JSON.parse(text.trim())).toStrictEqual(question);
        const entry = manifest.versions["public-custom"] as Record<string, unknown>;
        expect(entry).toMatchObject({
          file: "scripts/eval/datasets/public/custom/questions.jsonl",
          sha256: sha256Of(text),
          source: "src",
          questions: 1,
          baselineUsable: false,
          license: "License",
        });
        expect(typeof entry["createdAt"]).toBe("string");
        expect((manifest.versions["plain"] as Record<string, unknown>)["file"]).toBe(
          "scripts/eval/datasets/public/plain/questions.jsonl",
        );
        expect(output.out()).toContain("public-custom：1 题 →");
        expect(output.out()).toContain("plain：0 题 →");
      } finally {
        output.restore();
      }
    });
  });

  test("pdfPagesAsMarkdown 一页一文件并给空页占位", async () => {
    await inTemp(async (root) => {
      const pdfPath = join(root, "doc.pdf");
      writeFileSync(pdfPath, makePdf(["Hello", ""]));
      const outDir = join(root, "out");
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "stale.md"), "old");
      expect(await pdfPagesAsMarkdown(pdfPath, outDir)).toBe(2);
      expect(existsSync(join(outDir, "stale.md"))).toBe(false);
      expect(readFileSync(join(outDir, "page-0001.md"), "utf8")).toBe("Hello\n");
      expect(readFileSync(join(outDir, "page-0002.md"), "utf8")).toBe(
        "Page 2 has no extractable text.\n",
      );
    });
  });

  test("importDir 对空目录导入失败报错", async () => {
    await inTemp(async (root) => {
      const db = openDb(":memory:");
      migrate(db);
      try {
        const emptyDir = join(root, "empty");
        mkdirSync(emptyDir, { recursive: true });
        await expect(importDir(db, emptyDir, "bad")).rejects.toThrow(/导入失败 bad/u);
      } finally {
        db.close();
      }
    });
  });
});

describe("build 主流程", () => {
  test("主流程写入五集 questions 与 manifest", async () => {
    await inTemp(async () => {
      writeFixtures();
      const output = captureOutput();
      const code = await main([]).finally(() => output.restore());
      expect(code).toBe(0);
      const manifest = readJson("scripts/eval/datasets/benchmark/manifest.json") as {
        versions: Record<string, { file: string; questions: number; sha256: string }>;
      };
      for (const suite of [
        "public-hotpotqa",
        "public-musique",
        "public-cmrc2018",
        "public-dureader-robust",
        "public-mmlongdoc",
      ]) {
        expect(manifest.versions[suite]?.questions).toBe(1);
        expect(manifest.versions[suite]?.file).toContain(suite.replace("public-", ""));
      }

      const hotpot = JSON.parse(
        readFileSync("scripts/eval/datasets/public/hotpotqa/questions.jsonl", "utf8").trim(),
      );
      expect(hotpot).toMatchObject({
        id: "hotpot-h1",
        bookId: expect.any(String),
        goldUnitIds: [expect.any(String), expect.any(String)],
        answerType: "short",
        goldAnswers: ["A1"],
      });
      const musique = JSON.parse(
        readFileSync("scripts/eval/datasets/public/musique/questions.jsonl", "utf8").trim(),
      );
      expect(musique).toMatchObject({
        id: "musique-m1",
        bookId: expect.any(String),
        goldUnitIds: [expect.any(String), expect.any(String)],
        answerType: "short",
        goldAnswers: ["A2"],
      });
      const cmrc = JSON.parse(
        readFileSync("scripts/eval/datasets/public/cmrc2018/questions.jsonl", "utf8").trim(),
      );
      expect(cmrc).toMatchObject({ id: "cmrc2018-0001", answerType: "short", goldAnswers: ["甲"] });
      const dureader = JSON.parse(
        readFileSync("scripts/eval/datasets/public/dureader-robust/questions.jsonl", "utf8").trim(),
      );
      expect(dureader).toMatchObject({
        id: "dureader-robust-0001",
        answerType: "short",
        goldAnswers: ["丙"],
      });
      const mmlong = JSON.parse(
        readFileSync("scripts/eval/datasets/public/mmlongdoc/questions.jsonl", "utf8").trim(),
      );
      expect(mmlong).toMatchObject({
        id: "mmlong-0001",
        answerType: "Int",
        goldAnswers: ["2"],
        goldPages: [1],
      });
      expect(mmlong.goldUnitIds).toHaveLength(1);
      expect(output.out()).toContain("DB：");
    });
  });

  test("--only 只跑指定套件；未知套件不动 manifest", async () => {
    await inTemp(async () => {
      writeFixtures();
      const output = captureOutput();
      try {
        expect(await main(["--only", SUITE_CMRC])).toBe(0);
        const manifest = readJson("scripts/eval/datasets/benchmark/manifest.json") as {
          versions: Record<string, unknown>;
        };
        expect(Object.keys(manifest.versions)).toStrictEqual([SUITE_CMRC]);
        expect(await main(["--only", "unknown"])).toBe(0);
        expect(Object.keys(manifest.versions)).toStrictEqual([SUITE_CMRC]);
      } finally {
        output.restore();
      }
    });
  });

  test("空样本与缺 PDF 的错误路径", async () => {
    await inTemp(async () => {
      writeJson("scripts/eval/datasets/benchmark/manifest.json", { versions: {} });
      writeJson(join(DATA_ROOT, "hotpotqa", "rows.json"), { rows: [] });
      const output = captureOutput();
      try {
        await expect(main(["--only", SUITE_HOTPOT])).rejects.toThrow(/HotpotQA 抽样为空/u);
        writeJson(join(DATA_ROOT, "cmrc2018", "rows.json"), { rows: [] });
        await expect(main(["--only", SUITE_CMRC])).rejects.toThrow(/抽样为空/u);
        writeJson(join(DATA_ROOT, "mmlongdoc", "selection.json"), {
          limit: 1,
          seed: 1,
          allowedDocIds: ["missing.pdf"],
        });
        writeJson(join(DATA_ROOT, "mmlongdoc", "rows.json"), {
          rows: [
            {
              row: {
                doc_id: "missing.pdf",
                doc_type: "pdf",
                question: "Q?",
                answer: "1",
                evidence_pages: "[1]",
                evidence_sources: "['s']",
                answer_format: "Int",
              },
            },
          ],
        });
        await expect(main(["--only", SUITE_MMLONGDOC])).rejects.toThrow(/缺 PDF/u);
      } finally {
        output.restore();
      }
    });
  });

  test("buildHotpot 支持直接调用", async () => {
    await inTemp(async () => {
      writeFixtures();
      const db = openDb(":memory:");
      migrate(db);
      const output = captureOutput();
      try {
        const questions = await buildHotpot(db);
        expect(questions).toHaveLength(1);
        expect(questions[0]?.id).toBe("hotpot-h1");
      } finally {
        output.restore();
        db.close();
      }
    });
  });

  test("buildMusique 支持直接调用与空样本报错", async () => {
    await inTemp(async () => {
      writeFixtures();
      const db = openDb(":memory:");
      migrate(db);
      const output = captureOutput();
      try {
        const questions = await buildMusique(db);
        expect(questions).toHaveLength(1);
        expect(questions[0]?.id).toBe("musique-m1");
        writeFileSync(join(DATA_ROOT, "musique", "dev.jsonl"), "\n");
        await expect(buildMusique(db)).rejects.toThrow(/MuSiQue 抽样为空/u);
      } finally {
        output.restore();
        db.close();
      }
    });
  });
});
