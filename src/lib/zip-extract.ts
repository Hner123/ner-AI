import type { JSZipObject, JSZipStreamHelper } from "jszip";

const MAX_FILES = 200;
const MAX_ENTRY_BYTES = 100 * 1024 * 1024;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;

class ZipBudgetError extends Error {}

// Labels only: never interpret archive names as filesystem paths. Escape control
// characters so a filename or parser error cannot inject extra report lines.
function label(value: string) {
  return value.replace(/[\x00-\x1f\x7f]/g, (c) => JSON.stringify(c).slice(1, -1));
}

function readEntry(entry: JSZipObject, budget: { bytes: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let stopped = false;
    // JSZip implements this API but omits it from JSZipObject's declarations.
    const stream = (entry as JSZipObject & {
      internalStream(type: "nodebuffer"): JSZipStreamHelper<Buffer>;
    }).internalStream("nodebuffer");
    stream.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      budget.bytes += chunk.length;
      if (stopped) return;
      if (bytes > MAX_ENTRY_BYTES || budget.bytes > MAX_TOTAL_BYTES) {
        stopped = true;
        // Pause propagates upstream. The inflater may finish its current input
        // chunk synchronously; discard that output and never resume this stream.
        stream.pause();
        chunks.length = 0;
        reject(new ZipBudgetError(bytes > MAX_ENTRY_BYTES
          ? `ZIP entry exceeds the 100MB uncompressed limit: ${label(entry.name)}`
          : "ZIP exceeds the 200MB total uncompressed limit"));
        return;
      }
      chunks.push(chunk);
    });
    stream.on("error", (error: Error) => {
      stopped = true;
      chunks.length = 0;
      reject(error);
    });
    stream.on("end", () => {
      if (!stopped) resolve(Buffer.concat(chunks, bytes));
    });
    stream.resume();
  });
}

export async function extractZip(
  buffer: Buffer,
  filename: string,
  maxChars: number,
  supports: (path: string) => boolean,
  extract: (path: string, data: Buffer) => Promise<string>,
): Promise<string> {
  const JSZip = (await import("jszip")).default;
  let zip;
  try {
    // CRC checking would eagerly inflate every entry, bypassing our budgets.
    zip = await JSZip.loadAsync(buffer, { checkCRC32: false });
  } catch (error) {
    if (error instanceof Error && /encrypt|password/i.test(error.message)) {
      throw new Error("Password-protected or encrypted ZIP archives are not supported");
    }
    throw new Error(`Could not read ZIP archive: ${filename}`);
  }

  const parts: string[] = [];
  const skipped: string[] = [];
  let skippedCount = 0;
  let considered = 0;
  let chars = 0;
  const budget = { bytes: 0 };
  function skip(path: string, reason: string) {
    skippedCount++;
    if (skipped.length < 50) skipped.push(`- ${label(path)}: ${label(reason).slice(0, 240)}`);
  }

  const entries = Object.values(zip.files).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const entry of entries) {
    if (entry.dir) continue;
    const path = entry.unsafeOriginalName ?? entry.name;
    if (path.split(/[\\/]/).some((part) => part === "__MACOSX" || part.startsWith("."))) {
      continue;
    }
    if (++considered > MAX_FILES) {
      skip(path, "200-file limit");
      continue;
    }
    if (chars > maxChars) {
      skip(path, "combined text limit reached");
      continue;
    }
    if (!supports(path)) {
      skip(path, "unsupported file type");
      continue;
    }
    try {
      const data = await readEntry(entry, budget);
      const text = (await extract(path, data)).replace(/\n{4,}/g, "\n\n\n").trim();
      if (!text) {
        skip(path, "no readable text");
        continue;
      }
      const section = `# File: ${label(path)}\n${text}`;
      chars += section.length + (parts.length ? 2 : 0);
      parts.push(section);
    } catch (error) {
      if (error instanceof ZipBudgetError) throw error;
      skip(path, error instanceof Error ? error.message : "could not extract text");
    }
  }
  if (!parts.length) throw new Error(`No readable documents found in ${filename}`);
  if (skippedCount) {
    if (skippedCount > skipped.length) skipped.push(`...and ${skippedCount - skipped.length} more`);
    parts.push(`# Not included\n${skipped.join("\n")}`);
  }
  return parts.join("\n\n");
}
