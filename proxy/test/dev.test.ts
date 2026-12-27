import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../dev/index.ts";

const env = { SESSION_TOKEN: "session", CLAUDE_OAUTH_TOKEN: "real-token" };

type Sent = { url: string; init: RequestInit };

async function call(path: string, init: RequestInit, reply = new Response("ok"), environment = env) {
  const sent: Sent[] = [];
  const send = (async (url: string, options: RequestInit) => {
    sent.push({ url, init: options });
    return reply;
  }) as typeof fetch;
  const response = await handle(new Request(`https://proxy.test${path}`, init), environment, send);
  return { response, sent };
}

const messages = (headers: Record<string, string>): RequestInit => ({ method: "POST", headers, body: "{}" });

test("swaps the token and passes everything else through", async () => {
  const { response, sent } = await call(
    "/anthropic/v1/messages?beta=true",
    messages({
      authorization: "Bearer session",
      "anthropic-beta": "oauth-2025-04-20,new-beta",
      "anthropic-version": "2023-06-01",
      "x-api-key": "leak",
      "cf-connecting-ip": "192.0.2.1",
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://api.anthropic.com/v1/messages?beta=true");
  const headers = new Headers(sent[0].init.headers);
  assert.equal(headers.get("authorization"), "Bearer real-token");
  assert.equal(headers.get("anthropic-beta"), "oauth-2025-04-20,new-beta");
  assert.equal(headers.get("anthropic-version"), "2023-06-01");
  assert.equal(headers.get("x-api-key"), null);
  assert.equal(headers.get("cf-connecting-ip"), null);
  assert.equal(await new Response(sent[0].init.body).text(), "{}");
});

test("rejects callers without the session token", async () => {
  for (const authorization of ["", "Bearer", "Bearer wrong", "session", "Bearer real-token"]) {
    const { response, sent } = await call("/anthropic/v1/messages", messages({ authorization }));
    assert.equal(response.status, 401, authorization);
    assert.equal(sent.length, 0);
  }
});

test("rejects everyone when no session token is configured", async () => {
  const { response } = await call(
    "/anthropic/v1/messages",
    messages({ authorization: "Bearer " }),
    undefined,
    { ...env, SESSION_TOKEN: "" },
  );
  assert.equal(response.status, 401);
});

test("offers nothing but the messages endpoint", async () => {
  const authorization = "Bearer session";
  for (const path of ["/", "/v1/messages", "/anthropic/v1/files", "/anthropic/v1/messages/../models"]) {
    const { response, sent } = await call(path, messages({ authorization }));
    assert.equal(response.status, 404, path);
    assert.equal(sent.length, 0);
  }
  const { response } = await call("/anthropic/v1/messages", { headers: { authorization } });
  assert.equal(response.status, 404);
});

test("streams the response as it arrives, and keeps errors intact", async () => {
  let push!: (text: string) => void;
  const body = new ReadableStream({
    start(controller) {
      push = (text) => controller.enqueue(new TextEncoder().encode(text));
    },
  });
  const reply = new Response(body, { status: 429, headers: { "retry-after": "7" } });
  const { response } = await call("/anthropic/v1/messages", messages({ authorization: "Bearer session" }), reply);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "7");
  const reader = response.body!.getReader();
  push("event: ping\n\n");
  assert.equal(new TextDecoder().decode((await reader.read()).value), "event: ping\n\n");
});
