import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { DocBlock } from "@/lib/documents";

export const PDF_MEDIA_TYPE = "application/pdf";
export const MAX_PDF_CHARACTERS = 200_000;
const MAX_PDF_CELLS = 10_000;
const MAX_PDF_ITEMS = 5_000;
const MAX_PDF_COLUMNS = 12;

/** Count empty structures too, and count the padding required for ragged tables. */
function sizeError(title: string, blocks: DocBlock[]): string | undefined {
  let characters = title.length;
  let cells = 0;
  let items = blocks.length;
  for (const block of blocks) {
    if (block.type === "table") {
      const columns = block.rows.reduce((n, row) => Math.max(n, row.length), block.headers?.length ?? 0);
      if (columns > MAX_PDF_COLUMNS) return `PDF tables support at most ${MAX_PDF_COLUMNS} columns. Split this table across files.`;
      cells += columns * (block.rows.length + (block.headers?.length ? 1 : 0));
      items += block.rows.length;
      for (const row of block.rows) for (const cell of row) characters += cell.length;
      for (const header of block.headers ?? []) characters += header.length;
    } else if (block.type === "bullets") {
      items += block.items.length;
      for (const item of block.items) characters += item.length;
    } else {
      characters += block.text.length;
    }
  }
  if (characters > MAX_PDF_CHARACTERS || cells > MAX_PDF_CELLS || items > MAX_PDF_ITEMS) {
    return `This PDF has ${characters} characters, ${cells} table cells and ${items} content items; the limits are ${MAX_PDF_CHARACTERS}, ${MAX_PDF_CELLS} and ${MAX_PDF_ITEMS}. Ask for less content or split it across files.`;
  }
}

async function loadFonts() {
  // Docker runs next start from the project root and copies src/assets intact.
  const directory = path.join(process.cwd(), "src/assets/fonts");
  const [regular, bold] = await Promise.all([
    readFile(path.join(directory, "NotoSans-Regular.ttf")),
    readFile(path.join(directory, "NotoSans-Bold.ttf")),
  ]);
  // fontkit has no bundled TS declarations. Keep this small typed boundary lazy.
  const fontkit = createRequire(path.join(process.cwd(), "package.json"))("fontkit") as {
    create(data: Buffer): { characterSet: number[] };
  };
  const regularGlyphs = new Set(fontkit.create(regular).characterSet);
  const supported = new Set(fontkit.create(bold).characterSet.filter((cp) => regularGlyphs.has(cp)));
  return { regular, bold, supported };
}

let fonts: ReturnType<typeof loadFonts> | undefined;

/** A4 PDF with embedded fonts; oversized requests return an error, never a partial file. */
export async function buildPdf(title: string, blocks: DocBlock[]): Promise<Buffer | { error: string }> {
  const error = sizeError(title, blocks);
  if (error) return { error };

  const PDFDocument = (await import("pdfkit")).default;
  const { regular, bold, supported } = await (fonts ??= loadFonts().catch((error) => {
    fonts = undefined;
    throw error;
  }));
  // Noto Sans covers Latin, Greek and Cyrillic, not every Unicode script or emoji.
  // Replace unsupported code points with '?' so they cannot crash font encoding.
  const text = (value: string) => Array.from(value.normalize("NFC").replace(/\r\n?/g, "\n").replace(/\t/g, "    "))
    .map((char) => char === "\n" || supported.has(char.codePointAt(0)!) ? char : "?").join("");

  const margin = 48;
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: margin, left: margin, right: margin, bottom: 56 },
    bufferPages: true,
    info: { Title: text(title), Creator: "Chatbot" },
  });
  doc.registerFont("body", regular).registerFont("bold", bold).font("body");
  const width = doc.page.width - margin * 2;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const body = () => doc.font("body").fontSize(10.5).fillColor("#202020");

  // Table cells are measured with the same embedded font used to paint them.
  // Break long tokens by Unicode code point as well as wrapping at whitespace.
  function wrap(value: string, available: number): string[] {
    const lines: string[] = [];
    for (const paragraph of value.split("\n")) {
      let line = "";
      for (const token of paragraph.match(/\S+\s*|\s+/g) ?? []) {
        if (doc.widthOfString(line + token.trimEnd()) <= available) {
          line += token;
          continue;
        }
        if (line.trim()) lines.push(line.trimEnd());
        line = "";
        for (const char of token) {
          if (doc.widthOfString(line + char) > available && line) {
            lines.push(line.trimEnd());
            line = "";
          }
          line += char;
        }
      }
      lines.push(line.trimEnd());
    }
    return lines;
  }

  function table(block: Extract<DocBlock, { type: "table" }>): string | undefined {
    const columns = block.rows.reduce((n, row) => Math.max(n, row.length), block.headers?.length ?? 0);
    if (!columns) return;
    const cellWidth = width / columns;
    const padding = 5;
    body();
    const lineHeight = doc.currentLineHeight(true) + 2;
    const linesFor = (row: string[]) => Array.from({ length: columns }, (_, i) => wrap(text(row[i] ?? ""), cellWidth - padding * 2));
    doc.font("bold");
    const headers = block.headers?.length ? linesFor(block.headers) : undefined;
    const lineCount = (row: string[][]) => Math.max(1, ...row.map((cell) => cell.length));
    const headerHeight = headers ? lineCount(headers) * lineHeight + padding * 2 : 0;
    const pageHeight = bottom() - margin;
    if (headerHeight > pageHeight / 2) {
      return "The PDF table header is too tall to repeat on each page. Shorten the headers or use fewer columns.";
    }

    function draw(row: string[][], offset: number, count: number, header = false) {
      const y = doc.y;
      const height = count * lineHeight + padding * 2;
      doc.font(header ? "bold" : "body");
      row.forEach((cell, column) => {
        const x = margin + column * cellWidth;
        doc.rect(x, y, cellWidth, height).lineWidth(0.5);
        if (header) doc.fillAndStroke("#eef1f5", "#bcc3cc");
        else doc.stroke("#bcc3cc");
        doc.fillColor("#202020");
        cell.slice(offset, offset + count).forEach((line, index) => {
          doc.text(line, x + padding, y + padding + index * lineHeight, { lineBreak: false });
        });
      });
      doc.x = margin;
      doc.y = y + height;
    }
    const drawHeader = () => { if (headers) draw(headers, 0, lineCount(headers), true); };
    const nextPage = () => { doc.addPage(); drawHeader(); };
    if (doc.y + headerHeight + lineHeight + padding * 2 > bottom()) doc.addPage();
    drawHeader();
    for (const row of block.rows) {
      body();
      const wrapped = linesFor(row);
      const count = lineCount(wrapped);
      const height = count * lineHeight + padding * 2;
      // Keep ordinary rows together. A row taller than a page is split into
      // line slices, with the header repeated before each continuation.
      if (height <= pageHeight - headerHeight && doc.y + height > bottom()) nextPage();
      let offset = 0;
      while (offset < count) {
        const capacity = Math.floor((bottom() - doc.y - padding * 2) / lineHeight);
        if (capacity < 1) { nextPage(); continue; }
        const take = Math.min(capacity, count - offset);
        draw(wrapped, offset, take);
        offset += take;
        if (offset < count) nextPage();
      }
    }
    doc.y += 12;
  }

  try {
    if (title) {
      doc.font("bold").fontSize(22).text(text(title), { width, lineGap: 2 }).moveDown(0.5);
    }
    // Match Word's treatment of a model repeating the title as its first heading.
    const content = title && blocks[0]?.type === "heading" && blocks[0].text.trim() === title.trim()
      ? blocks.slice(1) : blocks;
    for (const block of content) {
      body();
      if (block.type === "heading") {
        doc.font("bold").fontSize({ 1: 17, 2: 14, 3: 12 }[block.level ?? 2]);
        const heading = text(block.text);
        if (doc.y + doc.heightOfString(heading, { width }) + 30 > bottom()) doc.addPage();
        doc.text(heading, margin, doc.y, { width, lineGap: 2 }).moveDown(0.5);
      } else if (block.type === "paragraph") {
        doc.text(text(block.text), margin, doc.y, { width, lineGap: 2 }).moveDown(0.6);
      } else if (block.type === "bullets") {
        if (block.items.length) doc.list(block.items.map(text), margin, doc.y, { width, lineGap: 2, paragraphGap: 4 });
        doc.moveDown(0.5);
      } else {
        const error = table(block);
        if (error) { doc.destroy(); return { error }; }
      }
    }
    const { count } = doc.bufferedPageRange();
    for (let page = 0; page < count; page++) {
      doc.switchToPage(page);
      doc.font("body").fontSize(9).fillColor("#626b75");
      const footer = `Page ${page + 1} of ${count}`;
      doc.text(footer, (doc.page.width - doc.widthOfString(footer)) / 2, doc.page.height - 34, { lineBreak: false });
    }
    doc.end();
    const chunks: Buffer[] = [];
    for await (const chunk of doc) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  } catch (error) {
    doc.destroy();
    throw error;
  }
}
