import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { storePendingMessage, takePendingMessage, type PendingMessage } from "../src/lib/pending-message";

function mockStorage(t: TestContext) {
  const values = new Map<string, string>();
  const storage = {
    getItem: t.mock.fn((key: string) => values.get(key) ?? null),
    setItem: t.mock.fn((key: string, value: string) => { values.set(key, value); }),
    removeItem: t.mock.fn((key: string) => { values.delete(key); }),
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  });
  return { storage, values };
}

function message(text = "First message"): PendingMessage {
  return {
    text,
    files: [{ type: "file", mediaType: "image/png", url: "data:image/png;base64,AAAA" }],
    docs: [{ filename: "notes.txt", mediaType: "text/plain", text: "Notes", chars: 5, truncated: false }],
    webSearch: true,
    imageMode: true,
  };
}

test("delivers over 12MB of data URLs when sessionStorage exceeds its quota", (t) => {
  const { storage } = mockStorage(t);
  storage.setItem.mock.mockImplementation(() => { throw new DOMException("Full", "QuotaExceededError"); });
  const pending = message();
  // One full 8MB image and another 2MB image exceed the old storage ceiling.
  pending.files = [8, 2].map((mb) => ({
    type: "file", mediaType: "image/png",
    url: "data:image/png;base64," + "A".repeat(4 * Math.ceil(mb * 1024 * 1024 / 3)),
  }));
  assert.ok(pending.files.reduce((size, file) => size + file.url.length, 0) > 12 * 1024 * 1024);
  storePendingMessage("large", pending);
  assert.equal(storage.setItem.mock.callCount(), 1);
  assert.equal(takePendingMessage("large"), pending);
  assert.equal(takePendingMessage("large"), undefined);
});

test("prefers memory, removes the payload from its Map, and clears the backup before returning", (t) => {
  const { values } = mockStorage(t);
  const pending = message();
  storePendingMessage("memory", pending);
  values.set("pending:memory", JSON.stringify(message("Stale backup")));
  const remove = t.mock.method(Map.prototype, "delete");
  assert.equal(takePendingMessage("memory"), pending);
  const call = remove.mock.calls.find((call) => call.arguments[0] === "memory");
  assert.ok(call, "the payload must be deleted, not just marked consumed");
  assert.equal(call.result, true);
  assert.ok(call.this instanceof Map);
  assert.equal(call.this.has("memory"), false);
  assert.equal(values.has("pending:memory"), false);
  assert.equal(takePendingMessage("memory"), undefined);
});

test("uses the sessionStorage backup once when memory is empty after a reload", (t) => {
  const { values } = mockStorage(t);
  const pending = message();
  values.set("pending:reload", JSON.stringify(pending));
  assert.deepEqual(takePendingMessage("reload"), pending);
  assert.equal(values.has("pending:reload"), false);
  assert.equal(takePendingMessage("reload"), undefined);
});

test("reload accepts both legacy backups and the level selected before navigation", (t) => {
  const { values } = mockStorage(t);
  const legacy = { text: "Before the picker", files: [], webSearch: true };
  values.set("pending:legacy", JSON.stringify(legacy));
  assert.deepEqual(takePendingMessage("legacy"), legacy);
  const current = { ...legacy, reasoningLevel: "high" } as const;
  storePendingMessage("original", current);
  values.set("pending:restored", values.get("pending:original")!);
  assert.deepEqual(takePendingMessage("restored"), current);
  assert.equal(takePendingMessage("original"), current);
});

test("ignores and clears malformed backup JSON and invalid message shapes", (t) => {
  const { values } = mockStorage(t);
  for (const [index, raw] of ["{broken", "null", "{}", '{"text":"hi","files":[null]}',
    JSON.stringify({ ...message(), docs: [null] }),
    JSON.stringify({ ...message(), reasoningLevel: "extreme" }),
    JSON.stringify({ ...message(), webSearch: "yes" })].entries()) {
    const id = `malformed-${index}`;
    values.set(`pending:${id}`, raw);
    assert.equal(takePendingMessage(id), undefined);
    assert.equal(values.has(`pending:${id}`), false);
    assert.equal(takePendingMessage(id), undefined);
  }
});

test("storage access denied does not prevent delivery from memory", (t) => {
  mockStorage(t);
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get() { throw new DOMException("Denied", "SecurityError"); },
  });
  const pending = message();
  storePendingMessage("disabled", pending);
  assert.equal(takePendingMessage("disabled"), pending);
  assert.equal(takePendingMessage("disabled"), undefined);
  assert.equal(takePendingMessage("disabled-missing"), undefined);
});

test("a failed storage read still attempts cleanup", (t) => {
  const { storage } = mockStorage(t);
  storage.getItem.mock.mockImplementation(() => { throw new DOMException("Denied", "SecurityError"); });
  assert.equal(takePendingMessage("unreadable"), undefined);
  assert.equal(storage.removeItem.mock.callCount(), 1);
});

test("failed backup removal cannot replay a StrictMode effect", (t) => {
  const { storage, values } = mockStorage(t);
  storage.removeItem.mock.mockImplementation(() => { throw new DOMException("Denied", "SecurityError"); });
  const pending = message();
  values.set("pending:remove-failed", JSON.stringify(pending));
  assert.deepEqual(takePendingMessage("remove-failed"), pending);
  assert.equal(takePendingMessage("remove-failed"), undefined);
  assert.equal(storage.getItem.mock.callCount(), 1);
});

test("conversation ids are isolated and an explicit new hand-off can reuse an id", (t) => {
  mockStorage(t);
  storePendingMessage("first", message("One"));
  storePendingMessage("second", message("Two"));
  assert.equal(takePendingMessage("first")?.text, "One");
  assert.equal(takePendingMessage("second")?.text, "Two");
  storePendingMessage("first", message("Retry"));
  assert.equal(takePendingMessage("first")?.text, "Retry");
  assert.equal(takePendingMessage("first"), undefined);
});

test("unauthenticated API uploads receive JSON while chat pages still redirect", async (t) => {
  const secret = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = "upload-tests-only-not-a-deployment-secret";
  t.after(() => {
    if (secret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = secret;
  });
  // Invoke the real auth wrapper in-process; this check must not contact a server.
  t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected network request"); });
  const { default: proxy } = await import("../src/proxy");
  const { NextRequest } = await import("next/server");
  const context = {} as Parameters<typeof proxy>[1];
  const upload = await proxy(new NextRequest("http://localhost/api/extract", { method: "POST" }), context);
  assert.ok(upload instanceof Response);
  assert.equal(upload.status, 401);
  assert.match(upload.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(upload.headers.get("location"), null);
  assert.deepEqual(await upload.json(), { error: "Your session has expired. Please sign in again." });
  const page = await proxy(new NextRequest("http://localhost/chat"), context);
  assert.ok(page instanceof Response);
  assert.equal(page.status, 307);
  const location = new URL(page.headers.get("location")!);
  assert.equal(location.pathname, "/login");
  assert.equal(location.searchParams.get("callbackUrl"), "/chat");
});
