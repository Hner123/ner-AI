import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { extractText } from "unpdf";

import { fileTools } from "../src/lib/ai-tools";
import { prisma } from "../src/lib/db";
import type { DocBlock } from "../src/lib/documents";
import { buildPdf, MAX_PDF_CHARACTERS } from "../src/lib/pdf";

const title = "Philippines sales report";
const peso = "Total ₱12,345.67 — Señor Niño";
const blocks: DocBlock[] = [
  { type: "heading", level: 1, text: "Quarterly overview" },
  { type: "paragraph", text: `${peso}\n${"This long paragraph should wrap naturally within the page margins. ".repeat(20)}` },
  { type: "heading", level: 2, text: "Regional details" },
  { type: "bullets", items: ["Café in Manila – “approved”", "José in Cebu • payment received", "Łódź and Āland"] },
  { type: "heading", level: 3, text: "Sales ledger" },
  {
    type: "table",
    headers: ["Ledger reference", "Description", "Amount"],
    rows: Array.from({ length: 120 }, (_, i) => [
      `Row ${String(i + 1).padStart(3, "0")}`,
      "A detailed order description that must wrap within this table cell without clipping.",
      "₱123.45",
    ]),
  },
];

async function pages(data: Buffer) {
  // unpdf owns and disposes the document when it receives bytes directly.
  return extractText(new Uint8Array(data), { mergePages: false });
}

function mockStore(t: TestContext) {
  const original = prisma.generatedFile.create;
  const create = t.mock.fn(async (args: Parameters<typeof original>[0]) => {
    assert.ok(args);
    return { id: "pdf-test" };
  });
  // Prisma exposes methods through a proxy, so mock.method cannot discover
  // its property descriptor. Replace the method and restore it after the test.
  prisma.generatedFile.create = create as unknown as typeof original;
  t.after(() => { prisma.generatedFile.create = original; });
  return create;
}

test("embedded regular and bold fonts contain peso and Latin glyphs", () => {
  const fontkit = createRequire(import.meta.url)("fontkit") as {
    openSync(filename: string): {
      hasGlyphForCodePoint(cp: number): boolean;
      glyphForCodePoint(cp: number): { id: number; path: { commands: unknown[] } };
    };
  };
  for (const face of ["Regular", "Bold"]) {
    const font = fontkit.openSync(path.join(process.cwd(), `src/assets/fonts/NotoSans-${face}.ttf`));
    for (let cp = 0xa0; cp <= 0x17f; cp++) assert.ok(font.hasGlyphForCodePoint(cp), `${face}: U+${cp.toString(16)}`);
    const glyph = font.glyphForCodePoint(0x20b1);
    assert.notEqual(glyph.id, 0, `${face} peso must not be .notdef`);
    assert.ok(glyph.path.commands.length > 0, `${face} peso must have a drawable outline`);
  }
});

test("PDF preserves Unicode, ordered content, wrapping, repeated table headers and page numbers", async () => {
  const data = await buildPdf(title, blocks);
  assert.ok(Buffer.isBuffer(data));
  assert.equal(data.subarray(0, 4).toString(), "%PDF");
  const result = await pages(data);
  assert.ok(result.totalPages > 1);
  const text = result.text.join("\n");
  for (const expected of [title, peso, "Quarterly overview", "Regional details", "Sales ledger", "Row 120", "Łódź and Āland"]) {
    assert.ok(text.includes(expected), `Missing ${expected}`);
  }
  assert.ok(text.indexOf(title) < text.indexOf("Quarterly overview"));
  assert.ok(text.indexOf("Quarterly overview") < text.indexOf(peso));
  assert.ok(text.indexOf(peso) < text.indexOf("Regional details"));
  assert.ok(text.indexOf("Regional details") < text.indexOf("Sales ledger"));
  assert.ok(text.indexOf("Row 001") < text.indexOf("Row 120"));
  assert.ok(result.text.filter((page) => page.includes("Ledger reference")).length >= 2);
  result.text.forEach((page, i) => assert.ok(page.includes(`Page ${i + 1} of ${result.totalPages}`)));
  if (process.env.PDF_SAMPLE_PATH) {
    await writeFile(process.env.PDF_SAMPLE_PATH, data);
    console.log(`Sample PDF: ${process.env.PDF_SAMPLE_PATH} (${data.byteLength} bytes, ${result.totalPages} pages)`);
  }
});

test("PDF splits a cell taller than a page and preserves the end of its text", async () => {
  const data = await buildPdf("Long cell", [{
    type: "table", headers: ["Repeated tall-cell header"],
    rows: [["Wrapped cell content. ".repeat(1500) + "CELL END"], ["NEXT ROW"]],
  }]);
  assert.ok(Buffer.isBuffer(data));
  const result = await pages(data);
  assert.ok(result.totalPages > 1);
  assert.ok(result.text.every((page) => page.includes("Repeated tall-cell header")));
  const text = result.text.join("\n");
  const content = text.replace(/Repeated tall-cell header|Long cell|Page \d+ of \d+/g, "").replace(/\s+/g, " ").trim();
  assert.equal(content, "Wrapped cell content. ".repeat(1500) + "CELL END NEXT ROW");
  assert.ok(text.includes("CELL END"));
  assert.ok(text.indexOf("CELL END") < text.indexOf("NEXT ROW"));
});

test("PDF handles unsupported glyphs, long tokens, empty and ragged tables", async () => {
  const data = await buildPdf("", [
    { type: "paragraph", text: "Unsupported: 漢😀" },
    { type: "table", rows: [] },
    { type: "bullets", items: [] },
    { type: "table", rows: [["First", "Second"], ["RAGGED"], ["X".repeat(500), "TOKEN END"]] },
  ]);
  assert.ok(Buffer.isBuffer(data));
  const text = (await pages(data)).text.join("\n");
  assert.ok(text.includes("Unsupported: ??"));
  assert.ok(text.includes("RAGGED"));
  assert.ok(text.includes("TOKEN END"));
  assert.equal(text.match(/X/g)?.length, 500);
});

test("create_pdf stores owned PDF bytes and returns the exact download link", async (t) => {
  const create = mockStore(t);
  const tools = fileTools({ userId: "test-user", conversationId: "test-chat" });
  assert.equal(tools.create_pdf.inputSchema, tools.create_document.inputSchema);
  const result = await tools.create_pdf.execute!(
    { filename: "sales/report.docx", title: "PDF tool test", blocks: [{ type: "paragraph", text: peso }] },
    { toolCallId: "test", messages: [], context: {} },
  );
  assert.equal(create.mock.callCount(), 1);
  const args = create.mock.calls[0].arguments[0];
  assert.ok(args);
  const saved = args.data;
  assert.equal(saved.userId, "test-user");
  assert.equal(saved.conversationId, "test-chat");
  assert.equal(saved.mediaType, "application/pdf");
  assert.equal(saved.filename, "salesreport.pdf");
  assert.equal(Buffer.from(saved.data).subarray(0, 4).toString(), "%PDF");
  assert.deepEqual(result, {
    filename: "salesreport.pdf", sizeBytes: saved.data.byteLength,
    url: "/api/files/pdf-test", markdownLink: "[salesreport.pdf](/api/files/pdf-test)",
  });
});

test("create_pdf refuses excessive characters, cells, items, columns and headers without storing a file", async (t) => {
  const create = mockStore(t);
  const tool = fileTools({ userId: "test-user", conversationId: "test-chat" }).create_pdf;
  const cases: DocBlock[][] = [
    [{ type: "paragraph", text: "x".repeat(MAX_PDF_CHARACTERS + 1) }],
    [{ type: "table", rows: Array.from({ length: 1001 }, () => Array<string>(10).fill("")) }],
    [{ type: "bullets", items: Array<string>(5001).fill("") }],
    [{ type: "table", rows: [Array<string>(13).fill("column")] }],
    [{ type: "table", headers: ["Tall header ".repeat(2000)], rows: [["Body"]] }],
  ];
  for (const blocks of cases) {
    const result = await tool.execute!({ filename: "oversized", blocks }, { toolCallId: "test", messages: [], context: {} });
    assert.ok(result && "error" in result && typeof result.error === "string");
    assert.ok(!("url" in result));
  }
  assert.equal(create.mock.callCount(), 0);
});
