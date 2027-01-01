import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { extractDocument } from "@/lib/extract";

// Must stay in step with MAX_DOC_BYTES and proxyClientMaxBodySize.
const MAX_BYTES = 500 * 1024 * 1024; // 500MB

function logFailure(error: string, file?: File) {
  // Extractors include filenames, archive paths and sometimes document text in
  // errors. Keep known messages only; never log raw parser errors or stacks.
  const safeMessages = [
    "Your session has expired. Please sign in again.",
    "No file uploaded",
    "File too large (max 500MB)",
    "Legacy Office format — please save as .docx or .xlsx and try again",
    "Password-protected or encrypted ZIP archives are not supported",
    "ZIP exceeds the 200MB total uncompressed limit",
    "PDF exceeds 100 pages. Please split it into smaller files.",
    "PDF exceeds 10 scanned pages. Please split it into smaller files.",
    "Reading the scanned page took too long. Please upload a smaller or clearer scan.",
    "Invalid PDF structure.",
    "Could not read that file",
  ];
  const prefix = [
    "Unsupported file type:",
    "No readable text found in ",
    "No readable documents found in ",
    "Could not read ZIP archive:",
    "ZIP entry exceeds the 100MB uncompressed limit:",
  ].find((message) => error.startsWith(message));
  console.error("[extract] " + JSON.stringify({
    extension: file ? file.name.match(/\.[a-z0-9]{1,16}$/i)?.[0].toLowerCase() ?? "" : null,
    mimeType: file?.type ?? null,
    sizeBytes: file?.size ?? null,
    error: safeMessages.includes(error) ? error : prefix
      ? `${prefix.trim()} [redacted]` : "Could not read that file (parser details redacted)",
  }));
}

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user) {
    const error = "Your session has expired. Please sign in again.";
    logFailure(error);
    return NextResponse.json({ error }, { status: 401 });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    logFailure("No file uploaded");
    return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    logFailure("File too large (max 500MB)", file);
    return NextResponse.json({ error: "File too large (max 500MB)" }, { status: 413 });
  }

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const doc = await extractDocument(file.name, file.type, buffer);
    return NextResponse.json(doc);
  } catch (err) {
    const error = err instanceof Error ? err.message : "Could not read that file";
    logFailure(error, file);
    return NextResponse.json(
      { error },
      { status: 400 },
    );
  }
}
