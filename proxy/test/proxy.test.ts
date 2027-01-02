import assert from "node:assert/strict";
import { test } from "node:test";
import { Response } from "miniflare";
import { createWorld, SECRET } from "./world.ts";

const message = async (response: { json(): Promise<unknown> }) =>
  ((await response.json()) as { error: { message: string } }).error.message;

const finding = (changes = {}) => ({
  title: "Wrong total",
  path: "a.sh",
  line: 3,
  blocking: true,
  scenario: "With 11 items",
  evidence: "Ran it",
  resolution: "Round up",
  ...changes,
});
const clean = { checked: "Everything", findings: [] };

test("swaps the session token for the Claude token", async (t) => {
  const world = await createWorld(t);
  const { token } = await world.start();
  const response = await world.runtime.dispatchFetch("https://proxy.test/anthropic/v1/messages?beta=true", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "anthropic-beta": "a,b", "anthropic-version": "2023-06-01", "x-api-key": "leak" },
    body: "prompt",
  });
  assert.equal(await response.text(), "reply");
  const [call] = world.to("api.anthropic.com");
  assert.equal(call.url, "https://api.anthropic.com/v1/messages?beta=true");
  assert.equal(call.headers.get("authorization"), "Bearer real-claude-token");
  assert.equal(call.headers.get("anthropic-beta"), "a,b");
  assert.equal(call.headers.get("anthropic-version"), "2023-06-01");
  assert.equal(call.headers.get("x-api-key"), null);
  assert.equal(call.body, "prompt");
});

test("streams replies as they arrive", async (t) => {
  const world = await createWorld(t);
  const { token } = await world.start();
  let push!: (text: string) => void;
  world.anthropic = async () =>
    new Response(new ReadableStream({ start: (controller) => void (push = (text) => controller.enqueue(new TextEncoder().encode(text))) }));
  const reply = world.post("/anthropic/v1/messages", token);
  while (!push) await new Promise((resolve) => setTimeout(resolve, 5));
  push("first");
  const reader = (await reply).body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value as Uint8Array), "first");
  await reader.cancel();
});

test("refuses model calls without a valid session token", async (t) => {
  const world = await createWorld(t);
  const { token } = await world.start();
  const zeros = "0".repeat(64);
  for (const wrong of [undefined, "", "nonsense", `42-1000-1-${zeros}`, `42-9999-1-${zeros}`, token.replace("1000", "1001"), `${token}0`, `42-1000-1.${SECRET}`, "real-claude-token"]) {
    assert.equal((await world.post("/anthropic/v1/messages", wrong)).status, 401, wrong);
  }
  assert.equal(world.to("api.anthropic.com").length, 0);
});

test("stops at the cap on model calls, even when they arrive together", async (t) => {
  const world = await createWorld(t, { MAX_REQUESTS: 5 });
  const { token } = await world.start();
  const responses = await Promise.all(Array.from({ length: 12 }, () => world.post("/anthropic/v1/messages", token)));
  assert.equal(responses.filter(({ status }) => status === 200).length, 5);
  assert.equal(responses.filter(({ status }) => status === 403).length, 7);
  assert.equal(world.to("api.anthropic.com").length, 5);
});

test("stops model calls when the session expires, but still accepts the result", async (t) => {
  const world = await createWorld(t, { SESSION_MINUTES: 0.0001 });
  const { token } = await world.start();
  const response = await world.post("/anthropic/v1/messages", token);
  assert.equal(response.status, 401);
  assert.match(await message(response), /expired/);
  assert.equal((await world.review({ failed: "it ran out of time" })).status, 200);
});

test("offers no other endpoints", async (t) => {
  const world = await createWorld(t);
  const { token } = await world.start();
  for (const path of ["/", "/v1/messages", "/anthropic/v1/files", "/anthropic/v1/messages/", "/anthropic/v1/messages/../models", "/toString", "/v1/gh/reviews/1"]) {
    assert.equal((await world.post(path, token)).status, 404, path);
  }
  assert.equal((await world.runtime.dispatchFetch("https://proxy.test/v1/sessions")).status, 404);
  assert.equal((await world.post("/v1/gh/reviews", token, clean)).status, 401, "a session token can post a review");
});

test("puts findings on their lines, and the others in the summary", async (t) => {
  const world = await createWorld(t);
  await world.start();
  await world.review({ ...clean, findings: [finding(), finding({ line: null, title: "No line" })] });
  const [review] = world.reviews();
  assert.equal(review.comments.length, 1);
  assert.equal(review.comments[0].path, "a.sh");
  assert.equal(review.comments[0].line, 3);
  assert.equal(review.comments[0].side, "RIGHT");
  for (const text of ["Wrong total", "With 11 items", "Ran it", "Round up"]) assert.ok(review.comments[0].body.includes(text), text);
  assert.ok(review.body.includes("No line") && review.body.includes("Everything"));
  assert.ok(!review.body.includes("Wrong total"));
});

test("moves every finding to the summary if GitHub refuses the comments", async (t) => {
  const world = await createWorld(t);
  world.reviewStatuses = [422, 200];
  await world.start();
  assert.equal((await world.review({ ...clean, findings: [finding()] })).status, 200);
  const review = world.reviews()[1];
  assert.equal(review.event, "REQUEST_CHANGES");
  assert.equal(review.commit_id, "c0ffee");
  assert.equal(review.comments, undefined);
  assert.ok(review.body.includes("a.sh:3") && review.body.includes("Wrong total"));
});

test("requests changes whatever branch a pull request targets", async (t) => {
  const world = await createWorld(t);
  world.pull.base.ref = "feature";
  await world.start();
  const response = await world.review({ ...clean, findings: [finding()] });
  assert.deepEqual(await response.json(), { event: "REQUEST_CHANGES" });
  assert.ok(!world.reviews()[0].body.includes("not an approval"));
  assert.equal(world.states().at(-1), "failure");
});

test("does not approve a pull request that moved to the default branch during the review", async (t) => {
  const world = await createWorld(t);
  world.pull.base.ref = "feature";
  await world.start();
  world.pull.base.ref = "main";
  await world.review(clean);
  const [review] = world.reviews();
  assert.equal(review.event, "COMMENT");
  assert.ok(review.body.includes("changed during the review") && !review.body.includes("not an approval"));
  assert.equal(world.states().at(-1), "cancelled");
});

test("refuses incomplete submissions", async (t) => {
  const world = await createWorld(t);
  await world.start();
  const bad = [
    "not json",
    "null",
    [],
    {},
    { failed: "" },
    { checked: "x" },
    { findings: [] },
    { ...clean, findings: [null] },
    { ...clean, findings: [finding({ blocking: undefined })] },
    { ...clean, findings: [finding({ blocking: "false" })] },
    { ...clean, findings: [finding({ line: 0 })] },
    { ...clean, findings: [finding({ line: undefined })] },
    { ...clean, findings: Array(101).fill(finding()) },
  ];
  for (const body of bad) assert.equal((await world.review(body)).status, 400, JSON.stringify(body)?.slice(0, 80));
  assert.equal(world.reviews().length, 0);
  assert.equal((await world.review(clean)).status, 200, "a refused submission used up the review");
});

test("posts one review for each session", async (t) => {
  const world = await createWorld(t);
  assert.equal((await world.review(clean)).status, 401, "posted without a session");
  await world.start();
  const statuses = (await Promise.all([1, 2, 3].map(() => world.review(clean)))).map(({ status }) => status);
  assert.deepEqual(statuses.sort(), [200, 409, 409]);
  assert.equal(world.reviews().length, 1);
});

test("keeps blocking findings when the text is too long", async (t) => {
  const world = await createWorld(t);
  await world.start();
  const long = "\u{1F600}".repeat(40_000);
  const minor = Array(99).fill(finding({ blocking: false, line: null, scenario: long }));
  await world.review({ checked: `x${long}`, findings: [...minor, finding({ line: null, title: "The blocker" })] });
  const [review] = world.reviews();
  assert.equal(review.event, "REQUEST_CHANGES");
  assert.ok(review.body.includes("The blocker") && review.body.length < 65_536);
  assert.ok(review.body.isWellFormed());
});

