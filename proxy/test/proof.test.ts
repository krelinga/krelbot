// The proof that a job gives when it has no identity token.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorld, identity, proof, WORKFLOW } from "./world.ts";

const message = async (response: { json(): Promise<unknown> }) =>
  ((await response.json()) as { error: { message: string } }).error.message;
const clean = { checked: "Everything", findings: [] };

test("a job without an identity token can start a session and post its review", async (t) => {
  const world = await createWorld(t);
  const response = await world.send("/v1/sessions", proof(), { pull: 7 });
  assert.equal(response.status, 200);
  const session = (await response.json()) as Record<string, string>;
  assert.match(session.token, /^42-1000-1-[0-9a-f]{64}$/);
  assert.equal(session.commit, "c0ffee");
  assert.equal((await world.post("/anthropic/v1/messages", session.token)).status, 200);
  assert.equal(world.to("token.actions").length, 0);

  const review = await world.send("/v1/gh/reviews", proof(), clean);
  assert.deepEqual(await review.json(), { event: "APPROVE" });
  assert.equal(world.reviews().length, 1);
  assert.equal((await world.send("/v1/gh/reviews", proof(), clean)).status, 409);
});

test("refuses a run that is not what it says", async (t) => {
  const world = await createWorld(t);
  const original = structuredClone(world.job);
  const [repository] = original.repositories;
  const run = (changes: object) => ({ run: { ...original.run, ...changes } });
  const calls = (path: string, ref?: string) => run({ referenced_workflows: [{ path, ref }] });
  const review = WORKFLOW.split("@")[0];
  const hosted = original.jobs[0];
  const cases: [string, object, RegExp][] = [
    ["another owner", { repositories: [{ ...repository, owner: { id: 1 } }] }, /owner/],
    ["another repository", { repositories: [{ ...repository, id: 43 }] }, /belong/],
    ["a token for several repositories", { repositories: [repository, { ...repository, id: 43 }] }, /belong/],
    ["a token for no repository", { repositories: [] }, /belong/],
    ["another app's token", { viewer: "krelbot-author[bot]" }, /GITHUB_TOKEN/],
    ["no artifact", { artifacts: [] }, /artifact/],
    ["an artifact for another secret", { artifacts: [{ name: "krelbot-123", expired: false }] }, /artifact/],
    ["an expired artifact", { artifacts: [{ ...original.artifacts[0], expired: true }] }, /artifact/],
    ["a finished run", run({ status: "completed" }), /in progress/],
    ["a later attempt", run({ run_attempt: 2 }), /in progress/],
    ["another event", run({ event: "pull_request_target" }), /event/],
    ["no reusable workflow", run({ referenced_workflows: [] }), /workflow/],
    ["a record without workflows", run({ referenced_workflows: undefined }), /workflow/],
    ["a workflow in the reviewed repository", calls("krelinga/example/.github/workflows/review.yml@v1", "refs/tags/v1"), /workflow/],
    ["an unapproved tag", calls(`${review}@v0`, "refs/tags/v0"), /workflow/],
    ["a branch named like the tag", calls(`${review}@v1`, "refs/heads/v1"), /workflow/],
    ["a workflow called by its commit", calls(`${review}@f5b84f5`), /workflow/],
    ["a self-hosted runner", { jobs: [{ ...hosted, runner_group_name: "Default" }] }, /self-hosted/],
    ["a self-hosted runner in another job", { jobs: [hosted, { ...hosted, runner_group_name: "Default" }] }, /self-hosted/],
    ["no job that has started", { jobs: [original.jobs[1]] }, /self-hosted/],
    ["more jobs than one reply lists", { jobs: Array(101).fill(hosted) }, /self-hosted/],
    ["another commit", run({ head_sha: "0ld" }), /another pull request/],
    ["another fork", run({ head_repository: { id: 43 } }), /another pull request/],
    ["a deleted fork", run({ head_repository: null }), /another pull request/],
  ];
  for (const [name, changes, reason] of cases) {
    world.job = { ...original, ...changes };
    const response = await world.send("/v1/sessions", proof(), { pull: 7 });
    assert.equal(response.status, 403, name);
    assert.match(await message(response), reason, name);
  }
  world.job = original;
  assert.equal((await world.send("/v1/sessions", proof(), { pull: 7 })).status, 200);
});

test("refuses requests without a usable proof, and spends none of krelbot's own limits on them", async (t) => {
  const world = await createWorld(t);
  for (const [name, headers, body, status] of [
    ["no GITHUB_TOKEN", proof({ token: "" }), { pull: 7 }, 401],
    ["a GITHUB_TOKEN that GitHub does not know", proof({ token: "nonsense" }), { pull: 7 }, 401],
    ["another secret", proof({ secret: "1".repeat(64) }), { pull: 7 }, 403],
    ["another run", proof({ id: "42-1001-1" }), { pull: 7 }, 403],
    ["another repository", proof({ id: "43-1000-1" }), { pull: 7 }, 403],
    ["a run ID that is not a number", proof({ id: "42-1/../2-1" }), { pull: 7 }, 401],
    ["a short secret", proof({ secret: "123" }), { pull: 7 }, 401],
    ["no pull request", proof(), {}, 400],
    ["no body", proof(), null, 400],
    ["a path as the pull request", proof(), { pull: "7/../8" }, 400],
  ] as const) {
    assert.equal((await world.send("/v1/sessions", headers, body)).status, status, name);
  }
  assert.equal(world.refreshes, 0, "krelbot's own login was used");
});

test("still requires a review request, and refuses pull requests from forks", async (t) => {
  const world = await createWorld(t);
  const { pull } = world;
  world.pull = { ...pull, requested_reviewers: [] };
  assert.equal((await world.send("/v1/sessions", proof(), { pull: 7 })).status, 403);
  world.pull = { ...pull, head: { sha: "c0ffee", repo: { id: 43 } } };
  world.job.run.head_repository = { id: 43 };
  assert.match(await message(await world.send("/v1/sessions", proof(), { pull: 7 })), /forks/);
});

test("a run gets one session, however it writes its ID", async (t) => {
  const world = await createWorld(t);
  assert.equal((await world.send("/v1/sessions", proof(), { pull: 7 })).status, 200);
  assert.equal((await world.send("/v1/sessions", proof(), { pull: 7 })).status, 409);
  const before = world.calls.length;
  for (const id of ["042-1000-1", "42-01000-1", "42-1000-01", "42-1000-001", "42-1000-1.0", "+42-1000-1", "42-1e3-1"]) {
    assert.equal((await world.send("/v1/sessions", proof({ id }), { pull: 7 })).status, 401, id);
    assert.equal((await world.send("/v1/gh/reviews", proof({ id }), clean)).status, 401, id);
  }
  assert.equal(world.calls.length, before);
});

test("a run's secret works only for its own session, and until the run ends", async (t) => {
  const world = await createWorld(t);
  const post = (headers = proof()) => world.send("/v1/gh/reviews", headers, clean);
  assert.equal((await post()).status, 401, "posted without a session");
  const { token } = (await (await world.send("/v1/sessions", proof(), { pull: 7 })).json()) as { token: string };

  assert.equal((await post(proof({ secret: "1".repeat(64) }))).status, 401, "another secret");
  assert.equal((await post(proof({ secret: token.split("-")[3] }))).status, 401, "the session token's secret");
  assert.equal((await post(proof({ token: "nonsense" }))).status, 401, "an expired GITHUB_TOKEN");
  for (const change of [{ status: "completed" }, { run_attempt: 2 }]) {
    const { run } = world.job;
    world.job.run = { ...run, ...change };
    assert.equal((await post()).status, 403, JSON.stringify(change));
    world.job.run = run;
  }
  assert.equal(world.reviews().length, 0);

  // A push during the review makes it outdated, but the job can still report it.
  world.pull = { ...world.pull, head: { ...world.pull.head, sha: "newer" } };
  assert.equal((await post()).status, 200);
});

test("a secret does not open a session that an identity token started", async (t) => {
  const world = await createWorld(t);
  await world.start();
  assert.equal((await world.send("/v1/gh/reviews", proof(), clean)).status, 401);
  assert.equal((await world.send("/v1/sessions", proof(), { pull: 7 })).status, 409);
  assert.equal((await world.post("/v1/gh/reviews", identity(), clean)).status, 200);
});

test("says so when GitHub fails, and the job can try again", async (t) => {
  const world = await createWorld(t);
  for (const [path, status, expected] of [
    ["/repositories", 500, 502],
    ["/graphql", 502, 502],
    ["/artifacts", 503, 502],
    ["/jobs", 403, 403],
    ["/runs/1000", 404, 403],
  ] as const) {
    world.job.failure = [path, status];
    const response = await world.send("/v1/sessions", proof(), { pull: 7 });
    assert.equal(response.status, expected, path);
    assert.match(await message(response), new RegExp(`HTTP ${status}`), path);
  }
  world.job.failure = undefined;
  assert.equal((await world.send("/v1/sessions", proof(), { pull: 7 })).status, 200);
});
