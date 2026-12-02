export type OwnerMessage = { id: string; text: string | null };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

export function parseText(content: unknown): string {
  if (typeof content !== "string") return "";
  try {
    const text = record(JSON.parse(content))?.text;
    return typeof text === "string" ? text.trim().slice(0, 8000) : "";
  } catch {
    return "";
  }
}

// Authorize before deduplication, queue admission, replies, or database access.
export function ownerMessage(
  data: unknown,
  ownerOpenId: string,
  onRejected?: (reason: "ignored_not_owner" | "ignored_not_private") => void,
): OwnerMessage | null {
  const event = record(data);
  const message = record(event?.message);
  const sender = record(record(event?.sender)?.sender_id);
  if (message?.chat_type !== "p2p") {
    onRejected?.("ignored_not_private");
    return null;
  }
  if (sender?.open_id !== ownerOpenId) {
    onRejected?.("ignored_not_owner");
    return null;
  }
  if (typeof message.message_id !== "string" || !message.message_id) return null;
  const text = message.message_type === "text" ? parseText(message.content) : null;
  return text === "" ? null : { id: message.message_id, text };
}

export function messageId(id: string): string {
  return `feishu_${id}`;
}

export function isDuplicateInsert(error: unknown): boolean {
  return record(error)?.code === "P2002";
}

export class RollingLimit {
  private times: number[] = [];
  take(now = Date.now()): boolean {
    this.times = this.times.filter((time) => time > now - 3_600_000);
    if (this.times.length >= 30) return false;
    this.times.push(now);
    return true;
  }
}

export class Cooldown {
  private next = 0;
  constructor(private readonly interval: number) {}
  take(now = Date.now()): boolean {
    if (now < this.next) return false;
    this.next = now + this.interval;
    return true;
  }
}

// Supplements the durable Message primary key for queued work and notices.
// Bounded because an owner can continue sending even after hitting the limit.
export class RecentMessages {
  private seen = new Map<string, number>();
  claim(id: string, now = Date.now()): boolean {
    for (const [key, time] of this.seen) {
      if (time > now - 86_400_000) break;
      this.seen.delete(key);
    }
    if (this.seen.has(id)) return false;
    this.seen.set(id, now);
    if (this.seen.size > 10_000) this.seen.delete(this.seen.keys().next().value!);
    return true;
  }
}

export function splitReply(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length && parts.length < 5) {
    let end = Math.min(rest.length, 4000);
    if (rest.length > end) {
      const paragraph = rest.lastIndexOf("\n\n", end - 2);
      const line = rest.lastIndexOf("\n", end - 1);
      if (paragraph > 0) end = paragraph + 2;
      else if (line > 0) end = line + 1;
      // Do not split a UTF-16 surrogate pair at a hard character boundary.
      if (end > 0 && /[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
    }
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  if (rest) parts.push("(truncated; open Chatbot to read the full answer)");
  return parts;
}

export class SerialQueue {
  private waiting: Array<() => Promise<void>> = [];
  private running = false;
  private stopped = false;

  constructor(private readonly onError: () => void) {}

  enqueue(work: () => Promise<void>): boolean {
    if (this.stopped || this.waiting.length >= 5) return false;
    this.waiting.push(work);
    if (!this.running) void this.drain();
    return true;
  }

  stop() {
    this.stopped = true;
    this.waiting = [];
  }

  private async drain() {
    this.running = true;
    try {
      while (!this.stopped && this.waiting.length) {
        try { await this.waiting.shift()!(); } catch { this.onError(); }
      }
    } finally {
      this.running = false;
    }
  }
}
