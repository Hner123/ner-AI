import assert from "node:assert/strict";
import test from "node:test";
import { streamText } from "ai";

// gateway.ts builds its URL at import time, before the mock fetch is called.
async function loadGateway() {
  const original = process.env.GDS_GATEWAY_URL;
  process.env.GDS_GATEWAY_URL = "https://gateway.invalid";
  try {
    return await import("../src/lib/gateway");
  } finally {
    if (original === undefined) delete process.env.GDS_GATEWAY_URL;
    else process.env.GDS_GATEWAY_URL = original;
  }
}

test("only explicit supported levels override the gateway default", async () => {
  const { reasoningOptions } = await loadGateway();
  for (const level of [undefined, null, "auto", "High", "max", 1, true, ["low"], { high: true }]) {
    assert.equal(reasoningOptions(level, false), undefined);
  }
});

test("the SDK sends reasoning_effort alongside search, except on Auto and image turns", async (t) => {
  const { gatewayFor, reasoningOptions } = await loadGateway();
  const bodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const chunk = { choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "Content-Type": "text/event-stream" },
    });
  });

  for (const webSearch of [false, true]) {
    for (const imageMode of [false, true]) {
      let baseline: Record<string, unknown> | undefined;
      for (const level of [undefined, "auto", "invalid", "low", "medium", "high"]) {
        const result = streamText({
          model: gatewayFor(webSearch)(webSearch ? "claude-test" : "gpt-test"),
          providerOptions: reasoningOptions(level, imageMode),
          prompt: "Hello",
          maxRetries: 0,
        });
        assert.equal(await result.text, "ok");
        assert.equal(bodies.length, 1);
        const body = bodies.pop()!;
        assert.equal(body.image_generation, true);
        assert.deepEqual(body.web_search_options, webSearch ? {} : undefined);
        if (level === undefined) baseline = body;
        if (imageMode || !level || level === "auto" || level === "invalid") {
          assert.ok(!("reasoning_effort" in body));
          assert.deepEqual(body, baseline);
        } else {
          assert.deepEqual(body, { ...baseline, reasoning_effort: level });
        }
      }
    }
  }
});
