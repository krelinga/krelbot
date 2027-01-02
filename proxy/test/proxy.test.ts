import assert from "node:assert/strict";
import { test } from "node:test";
import { Response } from "miniflare";
import { createWorld, identity, strangerKey, WORKFLOW } from "./world.ts";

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

test("starts a session for a requested review", async (t) => {
  const world = await createWorld(t);
  const response = await world.post("/v1/sessions", identity());
  assert.equal(response.status, 200);
  const session = (await response.json()) as Record<string, string>;
  assert.match(session.token, /^42-1000-1-[0-9a-f]{64}$/);
  assert.equal(session.commit, "c0ffee");
  assert.equal(session.base, "ba5e");
});

const refusals: [string, Record<string, unknown>, RegExp][] = [
  ["another owner", { repository_owner_id: "1" }, /owner/],
  ["a workflow in the reviewed repository", { job_workflow_ref: "krelinga/example/.github/workflows/review.yml@refs/tags/v1" }, /workflow/],
  ["an unapproved version of the workflow", { job_workflow_ref: WORKFLOW.replace("tags/v1", "pull/7/merge") }, /workflow/],
  ["a run without a reusable workflow", { job_workflow_ref: undefined }, /workflow/],
  ["another event", { event_name: "pull_request_target" }, /event/],
  ["a self-hosted runner", { runner_environment: "self-hosted" }, /self-hosted/],
  ["a ref that is not a pull request", { ref: "refs/heads/main" }, /pull request/],
  ["a run ID that is not a number", { run_id: "1/../2" }, /pull request/],
];
const forgeries: [string, string | undefined][] = [
  ["no token", undefined],
  ["a token that is not a JWT", "nonsense"],
  ["a JWT that is not JSON", "a.b.c"],
  ["an expired token", identity({ exp: Math.floor(Date.now() / 1000) - 1 })],
  ["a token without an expiry", identity({ exp: undefined })],
  ["a token that is not valid yet", identity({ nbf: Math.floor(Date.now() / 1000) + 600 })],
  ["a token for another audience", identity({ aud: "https://github.com/krelinga" })],
  ["a token from another issuer", identity({ iss: "https://example.com" })],
  ["a token signed with another key", identity({}, { key: strangerKey })],
  ["a token with an unknown key ID", identity({}, { key: strangerKey, kid: "key-2" })],
  ["an unsigned token", identity({}, { alg: "none" })],
  ["a token whose claims were changed", identity().replace(/\.[^.]+\./, `.${identity({ run_id: "5" }).split(".")[1]}.`)],
];

for (const endpoint of ["/v1/sessions", "/v1/gh/reviews"]) {
  test(`${endpoint} refuses other callers`, async (t) => {
    const world = await createWorld(t);
    await world.start();
    const before = world.to("api.github.com").length;
    for (const [name, claims, reason] of refusals) {
      const response = await world.post(endpoint, identity(claims), clean);
      assert.equal(response.status, 403, name);
      assert.match(await message(response), reason, name);
    }
    for (const [name, token] of forgeries) {
      const expected = name.includes("unknown key ID") ? 503 : 401;
      assert.equal((await world.post(endpoint, token, clean)).status, expected, name);
    }
    assert.equal(world.to("api.github.com").length, before, "GitHub was called for a refused run");
    // Unknown key IDs do not make the proxy fetch the keys over and over.
    assert.equal(world.to("jwks").length, 1);
  });
}

test("refuses pull requests that krelbot should not review", async (t) => {
  const world = await createWorld(t);
  const original = world.pull;
  for (const [name, changes, reason] of [
    ["closed", { state: "closed" }, /not open/],
    ["from a fork", { head: { sha: "c0ffee", repo: { id: 43 } } }, /forks/],
    ["in another repository", { base: { ...original.base, repo: { ...original.base.repo, id: 43 } } }, /forks/],
    ["from a deleted fork", { head: { sha: "c0ffee", repo: null } }, /forks/],
    ["not requested", { requested_reviewers: [{ login: "someone" }] }, /requested/],
  ] as const) {
    world.pull = { ...original, ...(changes as object) };
    const response = await world.post("/v1/sessions", identity());
    assert.equal(response.status, 403, name);
    assert.match(await message(response), reason, name);
  }
});

test("gives each attempt of a run one session", async (t) => {
  const world = await createWorld(t);
  const first = await world.start();
  assert.equal((await world.post("/v1/sessions", identity())).status, 409);
  const retry = await world.start({ run_attempt: "2" });
  assert.notEqual(retry.token, first.token);
});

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
  for (const wrong of [undefined, "", "nonsense", `42-1000-1-${zeros}`, `42-9999-1-${zeros}`, token.replace("1000", "1001"), `${token}0`, identity(), "real-claude-token"]) {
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
  assert.equal((await world.post("/v1/gh/reviews", identity(), { failed: "it ran out of time" })).status, 200);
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

test("approves when nothing blocks, and requests changes when something does", async (t) => {
  const world = await createWorld(t);
  const cases: [object, string][] = [
    [clean, "APPROVE"],
    [{ ...clean, findings: [finding({ blocking: false })] }, "APPROVE"],
    [{ ...clean, findings: [finding({ blocking: false }), finding()] }, "REQUEST_CHANGES"],
    [{ ...clean, event: "APPROVE", findings: [finding()] }, "REQUEST_CHANGES"],
  ];
  for (const [index, [submission, event]] of cases.entries()) {
    const claims = { run_id: String(index) };
    await world.start(claims);
    const statesBefore = world.states().length;
    const response = await world.post("/v1/gh/reviews", identity(claims), submission);
    assert.deepEqual(await response.json(), { event });
    const review = world.reviews().at(-1);
    assert.equal(review.event, event);
    assert.equal(review.commit_id, "c0ffee");
    assert.deepEqual(world.states().splice(statesBefore), event === "APPROVE" ? ["in_progress", "success"] : ["failure"]);
    const { id, output, ...check } = world.checks.at(-1) as Record<string, any>;
    assert.equal(world.checks.length, index + 1, "left another check behind");
    assert.ok(output.title && output.summary);
    assert.deepEqual(check, {
      name: "krelbot/review",
      head_sha: "c0ffee",
      status: "completed",
      conclusion: event === "APPROVE" ? "success" : "failure",
      details_url: "https://github.com/krelinga/example/pull/7",
    });
  }
});

test("posts no approval if an old check cannot be cleared", async (t) => {
  const world = await createWorld(t);
  await world.start();
  for (const code of [403, 0]) {
    world.checkStatuses = [code];
    const response = await world.post("/v1/gh/reviews", identity(), clean);
    assert.equal(response.status, 502);
    assert.match(await message(response), /could not clear the check/);
  }
  assert.equal(world.reviews().length, 0);
  assert.equal((await world.post("/v1/gh/reviews", identity(), clean)).status, 200, "could not try again");
});

test("still requests changes if the check cannot be set", async (t) => {
  const world = await createWorld(t);
  const blocking = { ...clean, findings: [finding()] };
  // The check is tried again once the review is posted.
  for (const [run_id, codes, expected] of [["1", [500], 200], ["2", [403, 403], 502], ["3", [0, 0], 502]] as const) {
    await world.start({ run_id });
    world.checkStatuses = [...codes];
    const response = await world.post("/v1/gh/reviews", identity({ run_id }), blocking);
    assert.equal(response.status, expected);
    if (expected === 502) assert.match(await message(response), /could not mark the commit as not approved/);
    assert.equal(world.reviews().length, Number(run_id));
    assert.equal(world.reviews().at(-1).event, "REQUEST_CHANGES");
    assert.equal((await world.post("/v1/gh/reviews", identity({ run_id }), blocking)).status, 409);
  }
});

test("says so if an approved commit cannot be marked", async (t) => {
  const world = await createWorld(t);
  await world.start();
  world.checkStatuses = [201, 500];
  const response = await world.post("/v1/gh/reviews", identity(), clean);
  assert.equal(response.status, 502);
  assert.match(await message(response), /could not mark the commit as approved/);
  assert.equal((await world.post("/v1/gh/reviews", identity(), clean)).status, 409);
});

test("never leaves an old pass on a commit that it stops approving", async (t) => {
  const world = await createWorld(t);
  const original = world.pull;
  const blocking = { ...clean, findings: [finding({ line: null })] };
  const retarget = () => void (world.pull = { ...original, base: { ...original.base, ref: "release" } });
  const cases: [string, object, () => void][] = [
    ["changes requested", blocking, () => {}],
    ["GitHub fails to post the review", blocking, () => (world.reviewStatuses = [500])],
    ["GitHub refuses the review", blocking, () => (world.reviewStatuses = [403])],
    ["approved, then withdrawn", clean, () => (world.onReview = retarget)],
    ["the withdrawal fails", clean, () => { world.onReview = retarget; world.reviewStatuses = [200, 500]; }],
    ["the withdrawal gets no reply", clean, () => { world.onReview = retarget; world.withdrawalLost = true; }],
  ];
  for (const [index, [name, submission, arrange]] of cases.entries()) {
    Object.assign(world, { pull: original, onReview: () => {}, reviewStatuses: [], withdrawalLost: false });
    const [first, second] = [{ run_id: `${index}1` }, { run_id: `${index}2` }];
    await world.start(first);
    await world.start(second);
    await world.post("/v1/gh/reviews", identity(first), clean);
    assert.equal(world.states().at(-1), "success", name);
    arrange();
    await world.post("/v1/gh/reviews", identity(second), submission);
    assert.notEqual(world.states().at(-1), "success", name);
  }
});

test("puts findings on their lines, and the others in the summary", async (t) => {
  const world = await createWorld(t);
  await world.start();
  await world.post("/v1/gh/reviews", identity(), { ...clean, findings: [finding(), finding({ line: null, title: "No line" })] });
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
  assert.equal((await world.post("/v1/gh/reviews", identity(), { ...clean, findings: [finding()] })).status, 200);
  const review = world.reviews()[1];
  assert.equal(review.event, "REQUEST_CHANGES");
  assert.equal(review.commit_id, "c0ffee");
  assert.equal(review.comments, undefined);
  assert.ok(review.body.includes("a.sh:3") && review.body.includes("Wrong total"));
});

test("gives no verdict if the pull request changed during the review", async (t) => {
  const world = await createWorld(t);
  const original = world.pull;
  const changed = [
    { ...original, head: { ...original.head, sha: "newer" } },
    { ...original, base: { ...original.base, ref: "release" } },
    // Also when the pull request could not have been approved anyway.
    { ...original, head: { ...original.head, sha: "newer" }, base: { ...original.base, repo: { ...original.base.repo, default_branch: "trunk" } } },
  ];
  for (const [index, pull] of changed.entries()) {
    const claims = { run_id: String(index) };
    world.pull = original;
    await world.start(claims);
    world.pull = pull;
    world.reviewStatuses = [422, 200];
    assert.equal((await world.post("/v1/gh/reviews", identity(claims), clean)).status, 200);
    const [first, second] = world.reviews().slice(-2);
    for (const review of [first, second]) {
      assert.equal(review.event, "COMMENT");
      assert.ok(review.body.includes("not a verdict") && review.body.includes("c0ffee"));
      assert.ok(!review.body.includes("not an approval"));
    }
    assert.equal(first.commit_id, "c0ffee");
    assert.equal(second.commit_id, undefined);
  }
  assert.equal(world.checks.length, 0);
});

test("approves only pull requests that target the default branch", async (t) => {
  const world = await createWorld(t);
  const { base } = world.pull;
  // The default branch is not always called main.
  for (const [index, [ref, default_branch]] of [["feature", "main"], ["main", "trunk"]].entries()) {
    world.pull.base = { ...base, ref, repo: { ...base.repo, default_branch } };
    for (const findings of [[], [finding({ blocking: false })]]) {
      const claims = { run_id: `${index}${findings.length}` };
      await world.start(claims);
      const response = await world.post("/v1/gh/reviews", identity(claims), { ...clean, findings });
      assert.deepEqual(await response.json(), { event: "COMMENT" });
      const review = world.reviews().at(-1);
      assert.equal(review.event, "COMMENT");
      assert.equal(review.commit_id, "c0ffee");
      assert.equal(review.comments.length, findings.length);
      for (const text of ["no blocking problems", "not an approval", `\`${default_branch}\``, "Everything"]) assert.ok(review.body.includes(text), text);
      assert.ok(!review.body.includes("changed during the review"));
    }
  }
  assert.equal(world.checkCalls().length, 0);

  world.pull.base = { ...base, ref: "trunk", repo: { ...base.repo, default_branch: "trunk" } };
  await world.start();
  assert.deepEqual(await (await world.post("/v1/gh/reviews", identity(), clean)).json(), { event: "APPROVE" });
  assert.equal(world.states().at(-1), "success");
});

test("requests changes whatever branch a pull request targets", async (t) => {
  const world = await createWorld(t);
  world.pull.base.ref = "feature";
  await world.start();
  const response = await world.post("/v1/gh/reviews", identity(), { ...clean, findings: [finding()] });
  assert.deepEqual(await response.json(), { event: "REQUEST_CHANGES" });
  assert.ok(!world.reviews()[0].body.includes("not an approval"));
  assert.deepEqual(world.states(), ["failure"]);
});

test("does not approve a pull request that moved to the default branch during the review", async (t) => {
  const world = await createWorld(t);
  world.pull.base.ref = "feature";
  await world.start();
  world.pull.base.ref = "main";
  await world.post("/v1/gh/reviews", identity(), clean);
  const [review] = world.reviews();
  assert.equal(review.event, "COMMENT");
  assert.ok(review.body.includes("changed during the review") && !review.body.includes("not an approval"));
  assert.equal(world.checkCalls().length, 0);
});

test("reports a failed review without a verdict", async (t) => {
  const world = await createWorld(t);
  await world.start();
  await world.post("/v1/gh/reviews", identity(), { failed: "usage limit reached", checked: "x", findings: [] });
  const [review] = world.reviews();
  assert.equal(world.checks.length, 0);
  assert.equal(review.event, "COMMENT");
  assert.ok(review.body.includes("usage limit reached") && review.body.includes("not a verdict"));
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
  for (const body of bad) assert.equal((await world.post("/v1/gh/reviews", identity(), body)).status, 400, JSON.stringify(body)?.slice(0, 80));
  assert.equal(world.reviews().length, 0);
  assert.equal((await world.post("/v1/gh/reviews", identity(), clean)).status, 200, "a refused submission used up the review");
});

test("posts one review for each session", async (t) => {
  const world = await createWorld(t);
  assert.equal((await world.post("/v1/gh/reviews", identity(), clean)).status, 403, "posted without a session");
  await world.start();
  const statuses = (await Promise.all([1, 2, 3].map(() => world.post("/v1/gh/reviews", identity(), clean)))).map(({ status }) => status);
  assert.deepEqual(statuses.sort(), [200, 409, 409]);
  assert.equal(world.reviews().length, 1);
});

test("can post again after GitHub refuses a review", async (t) => {
  const world = await createWorld(t);
  await world.start();
  world.reviewStatuses = [403];
  assert.equal((await world.post("/v1/gh/reviews", identity(), clean)).status, 502);
  assert.equal((await world.post("/v1/gh/reviews", identity(), clean)).status, 200);
});

test("withdraws an approval if a push arrives just before it", async (t) => {
  const world = await createWorld(t);
  const original = world.pull;
  const push = () => (world.pull = { ...original, head: { ...original.head, sha: "newer" } });
  for (const [run_id, status, onReview] of [
    ["1", 200, push],
    // The pull request cannot be read to check.
    ["2", 200, () => (world.pullAvailable = false)],
    // Another run replaced the GitHub token. The proxy's own is due to be replaced.
    ["3", 200, () => { push(); world.accessToken = "replaced"; }],
    // Withdrawing fails, and the caller hears about it.
    ["4", 502, () => { push(); world.reviewStatuses = [500]; }],
    ["5", 502, () => { push(); world.withdrawalLost = true; }],
  ] as const) {
    world.accessLifetime = run_id === "3" ? 60 : 28800;
    if (run_id === "3") await world.setSettings({ GITHUB_REFRESH_TOKEN: world.refreshToken });
    world.pull = original;
    world.pullAvailable = true;
    world.reviewStatuses = [];
    world.onReview = () => {};
    await world.start({ run_id });
    world.onReview = onReview;
    const response = await world.post("/v1/gh/reviews", identity({ run_id }), clean);
    const events = world.reviews().slice(-2).map(({ event }) => event);
    assert.deepEqual(events, ["APPROVE", "REQUEST_CHANGES"]);
    assert.equal(response.status, status, run_id);
    if (status === 502) assert.match(await message(response), /could not withdraw/);
    assert.equal(world.states().filter((state) => state === "success").length, 0);
    if (status === 200) assert.equal(world.states().at(-1), "failure");
    if (status === 200) assert.equal(world.checks.at(-1)!.conclusion, "failure");
  }
});

test("keeps a good approval when another run replaces the GitHub token", async (t) => {
  const world = await createWorld(t);
  world.accessLifetime = 60;
  await world.start();
  world.onReview = () => (world.accessToken = "replaced");
  assert.deepEqual(await (await world.post("/v1/gh/reviews", identity(), clean)).json(), { event: "APPROVE" });
  assert.equal(world.reviews().length, 1);
  assert.equal(world.states().at(-1), "success");
});

test("posts nothing on a pull request that was closed", async (t) => {
  const world = await createWorld(t);
  await world.start();
  world.pull = { ...world.pull, state: "closed" };
  assert.equal((await world.post("/v1/gh/reviews", identity(), clean)).status, 403);
  assert.equal(world.reviews().length, 0);
});

test("keeps blocking findings when the text is too long", async (t) => {
  const world = await createWorld(t);
  await world.start();
  const long = "\u{1F600}".repeat(40_000);
  const minor = Array(99).fill(finding({ blocking: false, line: null, scenario: long }));
  await world.post("/v1/gh/reviews", identity(), { checked: `x${long}`, findings: [...minor, finding({ line: null, title: "The blocker" })] });
  const [review] = world.reviews();
  assert.equal(review.event, "REQUEST_CHANGES");
  assert.ok(review.body.includes("The blocker") && review.body.length < 65_536);
  assert.ok(review.body.isWellFormed());
});

test("says so when GitHub's keys are unavailable, and recovers", async (t) => {
  const world = await createWorld(t);
  world.keysAvailable = false;
  assert.equal((await world.post("/v1/sessions", identity())).status, 502);
  world.keysAvailable = true;
  assert.equal((await world.post("/v1/sessions", identity())).status, 200);
});

test("does not risk posting twice when GitHub fails", async (t) => {
  const world = await createWorld(t);
  await world.start();
  world.reviewStatuses = [500];
  assert.equal((await world.post("/v1/gh/reviews", identity(), { ...clean, findings: [finding()] })).status, 502);
  assert.equal((await world.post("/v1/gh/reviews", identity(), clean)).status, 409);
  assert.equal(world.reviews().length, 1);
});

test("logs in to GitHub once, even when several runs start together", async (t) => {
  const world = await createWorld(t);
  const ids = ["1", "2", "3", "4", "5"];
  const responses = await Promise.all(ids.map((run_id) => world.post("/v1/sessions", identity({ run_id }))));
  assert.deepEqual(responses.map(({ status }) => status), [200, 200, 200, 200, 200]);
  assert.equal(world.refreshes, 1);
  assert.equal(new URLSearchParams(world.to("oauth")[0].body).get("client_id"), "client-id");
});

test("replaces GitHub tokens that are about to expire", async (t) => {
  const world = await createWorld(t);
  world.accessLifetime = 60;
  for (const run_id of ["1", "2", "3"]) assert.equal((await world.post("/v1/sessions", identity({ run_id }))).status, 200);
  assert.equal(world.refreshes, 3);
});

test("uses a token that is about to expire if it cannot be replaced", async (t) => {
  const world = await createWorld(t);
  world.accessLifetime = 60;
  await world.start({ run_id: "1" });
  world.refreshToken = "revoked";
  assert.equal((await world.post("/v1/sessions", identity({ run_id: "2" }))).status, 200);
});

test("says so when krelbot must log in again, and recovers with a new secret", async (t) => {
  const world = await createWorld(t);
  world.refreshToken = "a new login";
  const response = await world.post("/v1/sessions", identity());
  assert.equal(response.status, 502);
  assert.match(await message(response), /authorize/);
  await world.setSettings({ GITHUB_REFRESH_TOKEN: "a new login" });
  assert.equal((await world.post("/v1/sessions", identity())).status, 200);
});

test("switches to a new secret while the old login still works", async (t) => {
  const world = await createWorld(t);
  await world.start({ run_id: "1" });
  world.refreshToken = "a new login";
  await world.setSettings({ GITHUB_REFRESH_TOKEN: "a new login" });
  await world.start({ run_id: "2" });
  assert.equal(world.refreshes, 2);
});
