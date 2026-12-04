/**
 * Turn an uploaded document or ZIP of supported documents into plain text.
 *
 * The gateway's provider adapters only understand text and images — a raw PDF
 * or spreadsheet forwarded as a file part would reach the model as garbage.
 * So documents are extracted to text here (server-side) and sent as text,
 * which is also what the gateway's own playground and OpenClaw do.
 */

/** Cap extracted text so one spreadsheet can't blow the model's context. */
export const MAX_EXTRACTED_CHARS = 100_000;

const TEXT_EXTENSION = /\.(txt|csv|md|markdown|json|ya?ml|tsv|log|html?|xml|ts|tsx|js|jsx|py|sql|sh|css)$/;
const DOCUMENT_EXTENSION = /\.(pdf|docx|xlsx)$/;

export type ExtractedDoc = {
  filename: string;
  mediaType: string;
  text: string;
  chars: number;
  truncated: boolean;
};

function isType(name: string, contentType: string, ext: string, ...mimeHints: string[]) {
  return name.endsWith(ext) || mimeHints.some((h) => contentType.includes(h));
}

async function extractPdf(data: Uint8Array): Promise<string> {
  const { extractPdfText } = await import("./pdf-text");
  return extractPdfText(data);
}

async function extractDocx(buffer: Buffer): Promise<string> {
  const mammoth = (await import("mammoth")).default;
  const { value } = await mammoth.extractRawText({ buffer });
  return value;
}

async function extractXlsx(buffer: Buffer): Promise<string> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const out: string[] = [];
  workbook.eachSheet((sheet) => {
    out.push(`# Sheet: ${sheet.name}`);
    sheet.eachRow({ includeEmpty: false }, (row) => {
      // row.values is 1-indexed with a leading hole.
      const cells = (row.values as unknown[]).slice(1).map((v) => {
        if (v === null || v === undefined) return "";
        if (typeof v === "object") {
          const o = v as { text?: string; result?: unknown; richText?: { text: string }[] };
          if (typeof o.text === "string") return o.text;
          if (o.richText) return o.richText.map((r) => r.text).join("");
          if (o.result !== undefined) return String(o.result);
          return "";
        }
        return String(v);
      });
      if (cells.some((c) => c !== "")) out.push(cells.join("\t"));
    });
  });
  return out.join("\n");
}

/** Extract text from a supported document. Throws with a readable message. */
async function extractSingleDocument(
  filename: string,
  contentType: string,
  buffer: Buffer,
): Promise<{ text: string; mediaType: string }> {
  const name = filename.toLowerCase();
  // Recognized extensions win over misleading browser MIME hints.
  const ct = DOCUMENT_EXTENSION.test(name) ? "" : (contentType || "").toLowerCase();

  let text: string;
  let mediaType: string;

  if (isType(name, ct, ".pdf", "pdf")) {
    mediaType = "application/pdf";
    text = await extractPdf(new Uint8Array(buffer));
  } else if (isType(name, ct, ".docx", "wordprocessingml")) {
    mediaType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    text = await extractDocx(buffer);
  } else if (isType(name, ct, ".xlsx", "spreadsheetml")) {
    mediaType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    text = await extractXlsx(buffer);
  } else if (/\.(doc|xls|ppt)$/.test(name)) {
    throw new Error("Legacy Office format — please save as .docx or .xlsx and try again");
  } else if (TEXT_EXTENSION.test(name)) {
    mediaType = "text/plain";
    text = buffer.toString("utf8");
  } else {
    throw new Error(`Unsupported file type: ${filename}`);
  }

  return { text, mediaType };
}

/** Extract text from one upload, combining ZIP entries before the usual cap. */
export async function extractDocument(
  filename: string,
  contentType: string,
  buffer: Buffer,
): Promise<ExtractedDoc> {
  const name = filename.toLowerCase();
  let result: { text: string; mediaType: string };
  if (DOCUMENT_EXTENSION.test(name)) {
    result = await extractSingleDocument(filename, "", buffer);
  } else if (name.endsWith(".zip") || (contentType || "").toLowerCase().includes("zip")) {
    const { extractZip } = await import("./zip-extract");
    result = {
      mediaType: "application/zip",
      text: await extractZip(buffer, filename, MAX_EXTRACTED_CHARS, (path) =>
        DOCUMENT_EXTENSION.test(path.toLowerCase()) || TEXT_EXTENSION.test(path.toLowerCase()),
      async (path, data) => (await extractSingleDocument(path, "", data)).text),
    };
  } else {
    result = await extractSingleDocument(filename, contentType, buffer);
  }
  const { mediaType } = result;
  const text = result.text.replace(/\n{4,}/g, "\n\n\n").trim();
  if (!text) throw new Error(`No readable text found in ${filename}`);

  const truncated = text.length > MAX_EXTRACTED_CHARS;
  return {
    filename,
    mediaType,
    text: truncated ? text.slice(0, MAX_EXTRACTED_CHARS) : text,
    chars: text.length,
    truncated,
  };
}
