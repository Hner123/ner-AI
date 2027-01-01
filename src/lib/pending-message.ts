import type { FileUIPart } from "ai";
import type { DocPart } from "./chat-message";
import type { ReasoningLevel } from "./gateway";

export type PendingMessage = {
  text: string;
  files: FileUIPart[];
  docs?: DocPart[];
  webSearch?: boolean;
  imageMode?: boolean;
  reasoningLevel?: ReasoningLevel;
};

const pending = new Map<string, PendingMessage>();
const taken = new Set<string>();

export function storePendingMessage(id: string, message: PendingMessage) {
  taken.delete(id);
  pending.set(id, message);
  try {
    sessionStorage.setItem(`pending:${id}`, JSON.stringify(message));
  } catch {
    // Large images exceed storage quotas; client navigation keeps memory alive.
  }
}

function isPendingMessage(value: unknown): value is PendingMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as PendingMessage;
  return typeof message.text === "string" &&
    Array.isArray(message.files) && message.files.every((file) =>
      file && file.type === "file" && typeof file.url === "string" &&
      typeof file.mediaType === "string" &&
      (file.filename === undefined || typeof file.filename === "string")) &&
    (message.docs === undefined || (Array.isArray(message.docs) && message.docs.every((doc) =>
      doc && typeof doc.filename === "string" && typeof doc.mediaType === "string" &&
      typeof doc.text === "string" && typeof doc.chars === "number" &&
      typeof doc.truncated === "boolean"))) &&
    (message.webSearch === undefined || typeof message.webSearch === "boolean") &&
    (message.reasoningLevel === undefined || message.reasoningLevel === "auto" ||
      message.reasoningLevel === "low" || message.reasoningLevel === "medium" ||
      message.reasoningLevel === "high") &&
    (message.imageMode === undefined || typeof message.imageMode === "boolean");
}

export function takePendingMessage(id: string): PendingMessage | undefined {
  const message = pending.get(id);
  pending.delete(id);
  let raw: string | null = null;
  try {
    if (!message && !taken.has(id)) raw = sessionStorage.getItem(`pending:${id}`);
  } catch {
    // Storage can be disabled even when the in-memory hand-off works.
  } finally {
    try {
      sessionStorage.removeItem(`pending:${id}`);
    } catch {
      // Remember only the id so failed cleanup cannot replay a StrictMode effect.
    }
  }
  if (taken.has(id)) return;
  taken.add(id);
  if (message) return message;
  if (raw) {
    try {
      const backup: unknown = JSON.parse(raw);
      if (isPendingMessage(backup)) return backup;
    } catch {
      // A damaged backup cannot be sent; both stores have already been cleared.
    }
  }
}
