// Reviews that start when krelbot is assigned.

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createWorld, proof } from "./world.ts";

const message = async (response: { json(): Promise<unknown> }) =>
  ((await response.json()) as { error: { message: string } }).error.message;
const finding = { title: "Wrong total", path: "a.sh", line: 3, blocking: true, scenario: "s", evidence: "e", resolution: "r" };
const clean = { checked: "Everything", findings: [] };
const blocking = { ...clean, findings: [finding] };

async function open(t: TestContext, settings = {}) {
  const world = await createWorld(t, settings);
  return {
    world,
    start: () => world.send("/v1/sessions", proof(), { pull: 7 }),
    post: (body: unknown) => world.send("/v1/gh/reviews", proof(), body),
    conclusion: () => world.checks.at(-1)?.conclusion,
  };
}

test("posts each verdict as the app, and unassigns krelbot", async (t) => {
  for (const [submission, event, conclusion] of [
    [clean, "APPROVE", "success"],
    [{ ...clean, findings: [{ ...finding, blocking: false }] }, "APPROVE", "success"],
    [blocking, "REQUEST_CHANGES", "failure"],
    [{ failed: "usage limit reached" }, "COMMENT", "cancelled"],
  ] as const) {
    const { world, start, post } = await open(t);
    assert.equal((await start()).status, 200);
    assert.deepEqual(world.states(), ["in_progress"]);
    assert.equal(world.checkCalls()[0].head_sha, "c0ffee");
    assert.deepEqual(world.unassigned, []);
    assert.deepEqual(await (await post(submission)).json(), { event });
    assert.equal(world.reviews().length, 1);
    assert.equal(world.reviews()[0].event, event);
    assert.ok(!world.reviews()[0].body.includes("Request `krelbot`"));
    assert.equal(world.checks.length, 1);
    assert.equal(world.checks[0].conclusion, conclusion);
    assert.deepEqual(world.unassigned, ["krelbot"]);
    assert.ok(world.actors.every((actor) => actor === "app"), world.actors.join());
    assert.equal(world.refreshes, 0, "krelbot's login was used");
    assert.equal((await post(submission)).status, 409);
  }
});

test("reviews krelbot's own pull requests from its fork, and no others from forks", async (t) => {
  const { world, start, post } = await open(t);
  const original = world.pull;
  const from = (owner: string, author: string) => ({
    ...original,
    user: { login: author },
    head: { sha: "c0ffee", repo: { id: 43, owner: { login: owner } } },
  });
  world.job.run.head_repository = { id: 43 };
  for (const [name, pull, reason] of [
    ["a stranger's fork", from("stranger", "stranger"), /forks/],
    ["krelbot, from a stranger's fork", from("stranger", "krelbot"), /forks/],
    ["the owner, from krelbot's fork", from("krelbot", "krelinga"), /only krelbot/],
    ["a deleted account, from krelbot's fork", { ...from("krelbot", ""), user: null }, /only krelbot/],
    ["a deleted fork", { ...original, head: { sha: "c0ffee", repo: null } }, /forks/],
  ] as const) {
    world.pull = pull as typeof world.pull;
    const response = await start();
    assert.equal(response.status, 403, name);
    assert.match(await message(response), reason, name);
  }
  assert.equal(world.checks.length, 0);
  world.pull = from("krelbot", "krelbot");
  assert.equal((await start()).status, 200);
  assert.deepEqual(await (await post(clean)).json(), { event: "APPROVE" });
});

test("refuses pull requests that krelbot should not review", async (t) => {
  const { world, start } = await open(t);
  const original = world.pull;
  for (const [name, changes, reason] of [
    ["closed", { state: "closed" }, /not open/],
    ["not assigned", { assignees: [{ login: "someone" }] }, /not assigned/],
    ["in another repository", { base: { ...original.base, repo: { ...original.base.repo, id: 43 } } }, /another repository/],
    ["pushed since", { head: { ...original.head, sha: "newer" } }, /earlier commit/],
  ] as const) {
    world.pull = { ...original, ...(changes as object) };
    const response = await start();
    assert.equal(response.status, 403, name);
    assert.match(await message(response), reason, name);
  }
  assert.equal(world.checks.length, 0);
  world.pull = { ...original, requested_reviewers: [] };
  assert.equal((await start()).status, 200);
});

test("does not start if an earlier pass cannot be cleared, and can try again", async (t) => {
  const { world, start, post } = await open(t);
  for (const status of [500, 403, 0]) {
    world.checkStatuses = [status];
    const response = await start();
    assert.equal(response.status, 502);
    assert.match(await message(response), /could not clear the check/);
    assert.equal((await post(clean)).status, 401, "there is a session");
  }
  assert.equal((await start()).status, 200);
  assert.equal((await start()).status, 409);
  assert.equal(world.checks.length, 1, "the refused session left a check behind");
});

test("gives no pass if the pull request changed during the review", async (t) => {
  const pushed = (pull: any) => ({ ...pull, head: { ...pull.head, sha: "newer" } });
  const moved = (pull: any) => ({ ...pull, base: { ...pull.base, ref: "release" } });
  for (const change of [pushed, moved]) {
    const before = await open(t);
    await before.start();
    before.world.pull = change(before.world.pull);
    assert.deepEqual(await (await before.post(clean)).json(), { event: "COMMENT" });
    assert.match(before.world.reviews()[0].body, /not a verdict.*Assign `krelbot` again/s);
    assert.equal(before.conclusion(), "cancelled");

    // Just after the review was posted.
    const after = await open(t);
    await after.start();
    after.world.onReview = () => void (after.world.pull = change(after.world.pull));
    assert.deepEqual(await (await after.post(clean)).json(), { event: "COMMENT" });
    assert.equal(after.conclusion(), "cancelled");
  }
  const unreadable = await open(t);
  await unreadable.start();
  unreadable.world.onReview = () => void (unreadable.world.pullAvailable = false);
  await unreadable.post(clean);
  assert.equal(unreadable.conclusion(), "cancelled");
});

test("gives no pass to a pull request for another branch", async (t) => {
  const { world, start, post, conclusion } = await open(t);
  world.pull.base.ref = "feature";
  await start();
  assert.deepEqual(await (await post(clean)).json(), { event: "COMMENT" });
  const { body } = world.reviews()[0];
  assert.ok(body.includes("not an approval") && body.includes("assign `krelbot` again") && !body.includes("earlier request"));
  assert.equal(conclusion(), "cancelled");
});

test("a cancelled run posts nothing, and finishes its check", async (t) => {
  const { world, start, post, conclusion } = await open(t);
  await start();
  assert.deepEqual(await (await post({ cancelled: true })).json(), { event: null });
  assert.equal(world.reviews().length, 0);
  assert.equal(conclusion(), "cancelled");
  // Assigning krelbot again is what usually cancels a run.
  assert.deepEqual(world.unassigned, []);
});

test("finishes the check when the pull request was closed", async (t) => {
  const { world, start, post, conclusion } = await open(t);
  await start();
  world.pull = { ...world.pull, state: "closed" };
  assert.equal((await post(clean)).status, 403);
  assert.equal(world.reviews().length, 0);
  assert.equal(conclusion(), "cancelled");
  assert.deepEqual(world.unassigned, ["krelbot"]);
});

test("gives no pass when GitHub does not accept the review", async (t) => {
  // GitHub said no, so the job can still post why there is no review.
  const refused = await open(t);
  await refused.start();
  refused.world.reviewStatuses = [403];
  assert.equal((await refused.post(clean)).status, 502);
  assert.equal(refused.conclusion(), "cancelled");
  assert.deepEqual(refused.world.unassigned, []);
  assert.equal((await refused.post({ failed: "could not be posted" })).status, 200);
  assert.equal(refused.conclusion(), "cancelled");
  assert.deepEqual(refused.world.unassigned, ["krelbot"]);

  // The review may have been posted, so nothing is posted twice.
  for (const status of [500, 0]) {
    const unknown = await open(t);
    await unknown.start();
    unknown.world.reviewStatuses = [status];
    assert.equal((await unknown.post(clean)).status, 502);
    assert.equal(unknown.conclusion(), "cancelled");
    assert.deepEqual(unknown.world.unassigned, ["krelbot"]);
    assert.equal((await unknown.post(clean)).status, 409);
  }

  const comments = await open(t);
  await comments.start();
  comments.world.reviewStatuses = [422];
  assert.equal((await comments.post(blocking)).status, 200);
  assert.equal(comments.world.reviews()[1].comments, undefined);
  assert.equal(comments.conclusion(), "failure");
});

test("tries to finish the check twice, and says so if it cannot", async (t) => {
  const once = await open(t);
  await once.start();
  once.world.checkStatuses = [500];
  assert.equal((await once.post(clean)).status, 200);
  assert.equal(once.conclusion(), "success");

  const never = await open(t);
  await never.start();
  never.world.checkStatuses = [500, 0];
  const response = await never.post(clean);
  assert.equal(response.status, 502);
  assert.match(await message(response), /could not finish the check/);
  assert.equal(never.world.checks[0].status, "in_progress");
});

test("posts the verdict even if krelbot cannot be unassigned", async (t) => {
  const { world, start, post, conclusion } = await open(t);
  await start();
  world.unassignStatus = 500;
  assert.equal((await post(clean)).status, 200);
  assert.equal(conclusion(), "success");
});

test("the owner can change the limits, and a value that makes no sense is ignored", async (t) => {
  const minutes = async (SESSION_MINUTES?: unknown) => {
    const { start } = await open(t, SESSION_MINUTES === undefined ? {} : { SESSION_MINUTES });
    const { expires_at } = (await (await start()).json()) as { expires_at: string };
    return Math.round((Date.parse(expires_at) - Date.now()) / 60_000);
  };
  // The dashboard saves text.
  assert.equal(await minutes("90"), 90);
  for (const wrong of [undefined, "", "0", "-5", "an hour", "241", "1e9", "NaN"]) assert.equal(await minutes(wrong), 60, String(wrong));

  const { world, start } = await open(t, { MAX_REQUESTS: "2" });
  const { token } = (await (await start()).json()) as { token: string };
  const statuses = [];
  for (let call = 0; call < 3; call++) statuses.push((await world.post("/anthropic/v1/messages", token)).status);
  assert.deepEqual(statuses, [200, 200, 403]);
});

test("says so when the app's key does not work", async (t) => {
  const { start } = await open(t, { REVIEWS_KEY: "nonsense" });
  const response = await start();
  assert.equal(response.status, 500);
  assert.match(await message(response), /REVIEWS_KEY/);
});
