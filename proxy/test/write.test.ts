// What a run for an issue may do on GitHub, through /v1/gh/work.

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Response } from "miniflare";
import { createWorld, ISSUE_WORKFLOW, proof } from "./world.ts";

const message = async (response: { json(): Promise<unknown> }) =>
  ((await response.json()) as { error: { message: string } }).error.message;
const SEARCH = "GET /repos/krelinga/example/pulls?state=open&head=krelbot%3Akrelbot%2Fissue-12";

// A run that works on issue 12, and a stand-in for its issue and pull request.
async function open(t: TestContext, settings = {}) {
  const world = await createWorld(t, settings);
  const run = { ...world.job.run, event: "issues", referenced_workflows: [{ path: ISSUE_WORKFLOW.replace("refs/tags/", ""), ref: "refs/tags/v2" }] };
  world.job.run = run;
  world.forks["krelbot/example"] = { id: 77, fork: true, parent: { id: 42 }, actions: false };
  world.branch = async (_, branch) => (branch === "main" ? "ba5e" : undefined);
  const pull = {
    ...world.pull,
    number: 7,
    node_id: "PR_7",
    draft: true,
    title: "",
    body: "",
    user: { login: "krelbot" },
    head: { ref: "krelbot/issue-12", sha: "c0ffee", repo: { id: 77, owner: { login: "krelbot" } } },
  };
  const hub = {
    pulls: [] as (typeof pull)[],
    comments: {} as Record<string, string>,
    replies: [] as unknown[],
    assigned: { "12": ["krelbot"], "7": ["krelbot"] } as Record<string, string[]>,
    // Every change, with who made it.
    changes: [] as string[],
    // Answers to the next request that matches, instead of the usual one.
    failures: [] as [string, number][],
  };
  world.onWrite = (who, request, body) => {
    if (!request.startsWith("GET")) hub.changes.push(`${who}: ${request.replace("/repos/krelinga/example/", "")}`);
    const at = hub.failures.findIndex(([part]) => request.includes(part));
    if (at >= 0) {
      const [[, status]] = hub.failures.splice(at, 1);
      if (!status) throw new Error("connection lost");
      return Response.json({ message: "no luck", errors: [{ message: "a reason" }] }, { status });
    }
    const [method, path] = request.replace("/repos/krelinga/example", "").split(" ");
    if (request === SEARCH) return Response.json(hub.pulls);
    if (request === "GET /repos/krelinga/example") return Response.json({ default_branch: "main" });
    if (request === "POST /graphql" && who === "krelbot" && body.variables.id === "PR_7") {
      hub.pulls[0].draft = false;
      return Response.json({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
    }
    if (request.endsWith(" /repos/krelinga/example/pulls") && who === "krelbot") {
      assert.deepEqual([body.head, body.base, body.draft], ["krelbot:krelbot/issue-12", "main", true]);
      hub.pulls.push({ ...pull, title: body.title, body: body.body });
      return Response.json(hub.pulls[0], { status: 201 });
    }
    if (who !== "author") return Response.json({}, { status: 403 });
    if (method === "PATCH" && path === "/pulls/7") return Response.json(Object.assign(hub.pulls[0], body));
    if (method === "POST" && path === "/issues/12/comments") {
      const id = Object.keys(hub.comments).length + 501;
      hub.comments[id] = body.body;
      return Response.json({ id }, { status: 201 });
    }
    const [, comment] = /^\/issues\/comments\/(\d+)$/.exec(path) ?? [];
    if (method === "PATCH" && comment in hub.comments) return Response.json({ id: (hub.comments[comment] = body.body) });
    if (method === "POST" && path === "/pulls/7/comments/90/replies") return Response.json({ id: hub.replies.push(body.body) }, { status: 201 });
    const [, issue] = /^\/issues\/(7|12)\/assignees$/.exec(path) ?? [];
    if (issue) {
      const others = hub.assigned[issue].filter((login) => !body.assignees.includes(login));
      hub.assigned[issue] = method === "POST" ? [...others, ...body.assignees] : others;
      return Response.json({});
    }
    return Response.json({}, { status: 404 });
  };
  const start = (body: object = { issue: 12 }, id?: string) => world.send("/v1/sessions", proof({ id }), body);
  const work = (action: string, input: object = {}, id?: string) => world.send("/v1/gh/work", proof({ id }), { action, ...input });
  return { world, hub, pull, run, start, work };
}

const ok = async (response: Promise<{ status: number; json(): Promise<unknown> }>) => {
  const { status, json } = await response.then(async (reply) => ({ status: reply.status, json: await reply.json() }));
  assert.equal(status, 200, JSON.stringify(json));
  return json as Record<string, unknown>;
};

test("does the work of an issue, from the first comment to handing it back", async (t) => {
  const { world, hub, start, work } = await open(t);
  const { token } = await ok(start());
  await ok(work("progress", { text: "Started" }));
  await ok(work("progress", { text: "Halfway" }));
  assert.deepEqual(hub.comments, { 501: "Halfway" });

  assert.deepEqual(await ok(work("pull", { title: "Fix\nit", text: "What changed" })), { pull: 7 });
  assert.deepEqual([hub.pulls[0].title, hub.pulls[0].body], ["Fix it", "What changed\n\nCloses #12"]);
  assert.deepEqual(await ok(work("pull", { title: "Fix it all", text: "More" })), { pull: 7 });
  assert.deepEqual([hub.pulls.length, hub.pulls[0].title, hub.pulls[0].body], [1, "Fix it all", "More\n\nCloses #12"]);

  await ok(work("reply", { comment: 90, text: "Done" }));
  assert.deepEqual(hub.replies, ["Done"]);
  hub.changes = [];
  assert.deepEqual(await ok(work("review")), { pull: 7 });
  assert.deepEqual(hub.changes, ["author: DELETE issues/7/assignees", "author: POST issues/7/assignees"]);

  await ok(work("finish", { text: "Ready for you", ready: true }));
  assert.equal(hub.pulls[0].draft, false);
  assert.deepEqual(hub.comments, { 501: "Halfway", 502: "Ready for you" });
  assert.deepEqual(hub.assigned["12"], ["krelinga"]);

  // Everything ends with that.
  const before = hub.changes.length;
  for (const action of ["progress", "pull", "reply", "review", "finish"]) {
    const response = await work(action, { title: "x", text: "x", comment: 90 });
    assert.equal(response.status, 403, action);
    assert.match(await message(response), /handed its issue back/);
  }
  assert.match(await message(await start()), /handed its issue back/);
  assert.equal((await world.post("/anthropic/v1/messages", token as string)).status, 401);
  const git = await world.runtime.dispatchFetch("https://proxy.test/v1/git/info/refs?service=git-receive-pack", { headers: proof() });
  assert.equal(git.status, 403);
  assert.equal(hub.changes.length, before);
});

test("refuses what does not belong to the run's issue", async (t) => {
  const { world, hub, pull, start, work } = await open(t);
  assert.equal((await work("progress", { text: "x" })).status, 401, "without a session");
  await ok(start());
  for (const [action, input] of [
    ["merge", {}],
    ["constructor", {}],
    ["progress", {}],
    ["progress", { text: " " }],
    ["progress", { text: 5 }],
    ["pull", { text: "x" }],
    ["pull", { title: "x" }],
    ["reply", { text: "x" }],
    ["reply", { text: "x", comment: "90/../91" }],
    ["reply", { text: "x", comment: 0 }],
    ["finish", {}],
    ["finish", { text: "x", ready: "yes" }],
  ] as const) {
    assert.equal((await work(action, input)).status, 400, `${action} ${JSON.stringify(input)}`);
  }
  // None of these is the run's own pull request.
  for (const other of [
    undefined,
    { ...pull, user: { login: "krelinga" } },
    { ...pull, head: { ...pull.head, ref: "krelbot/issue-1" } },
    { ...pull, head: { ...pull.head, repo: { id: 1, owner: { login: "stranger" } } } },
    { ...pull, head: { ...pull.head, repo: null } },
  ]) {
    hub.pulls = other ? [other as typeof pull] : [];
    for (const [action, input] of [["reply", { comment: 90, text: "x" }], ["review", {}], ["finish", { text: "x", ready: true }]] as const) {
      const response = await work(action, input);
      assert.equal(response.status, 403, action);
      assert.match(await message(response), /no open pull request/);
    }
  }
  assert.deepEqual(hub.changes, []);
  hub.pulls = [pull];
  assert.equal((await work("reply", { comment: 91, text: "x" })).status, 502, "a comment that GitHub does not find there");

  // A newer run has the issue now.
  await ok(start({ issue: 12 }, "42-2000-1"));
  const late = await work("finish", { text: "x" });
  assert.match(await message(late), /newer run/);
  assert.deepEqual(hub.assigned["12"], ["krelbot"]);
  await ok(work("finish", { text: "x" }, "42-2000-1"));
  assert.ok(world.to("/graphql").every(({ body }) => !body.includes("markPull")));
});

test("a review's run cannot do any of it", async (t) => {
  const world = await createWorld(t);
  await world.start();
  const response = await world.send("/v1/gh/work", proof(), { action: "progress", text: "x" });
  assert.equal(response.status, 403);
  assert.match(await message(response), /does not work on an issue/);
});

test("limits how many reviews a run may ask for", async (t) => {
  const { hub, pull, start, work } = await open(t, { ISSUE_REVIEWS: 2 });
  hub.pulls = [pull];
  await ok(start());
  // These start no review, so they do not count.
  for (const part of ["DELETE /repos/krelinga/example/issues/7", "POST /repos/krelinga/example/issues/7"]) {
    for (const _ of [1, 2]) {
      hub.failures.push([part, 502]);
      assert.equal((await work("review")).status, 502);
    }
  }
  await ok(work("review"));
  await ok(work("review"));
  const third = await work("review");
  assert.equal(third.status, 403);
  assert.match(await message(third), /all of its reviews/);
});

test("hands the issue back in full, even if GitHub fails on the way", async (t) => {
  for (const [name, part, status, comments] of [
    ["the comment is refused", "issues/12/comments", 403, 1],
    ["the reply to the comment is lost", "issues/12/comments", 0, 0],
    ["the owner cannot be assigned", "issues/12/assignees", 500, 1],
    ["the pull request cannot be marked", "graphql", 200, 1],
  ] as const) {
    const { hub, pull, start, work } = await open(t);
    hub.pulls = [{ ...pull }];
    await ok(start());
    hub.failures.push([part, status]);
    const response = await work("finish", { text: "Done", ready: true });
    assert.ok(response.status >= 500, name);
    assert.deepEqual(hub.assigned["12"], ["krelbot"], name);
    await ok(work("finish", { text: "Done", ready: true }));
    // A comment whose reply was lost may have been posted, so it is not sent again.
    assert.equal(Object.keys(hub.comments).length, comments, name);
    assert.deepEqual(hub.assigned["12"], ["krelinga"], name);
    assert.equal(hub.pulls[0].draft, false, name);
  }
});

test("posts the closing comment once, even for two requests at the same time", async (t) => {
  const { hub, start, work } = await open(t);
  await ok(start());
  await Promise.all([1, 2].map(() => work("finish", { text: "Done" })));
  assert.deepEqual(Object.values(hub.comments), ["Done"]);
  assert.deepEqual(hub.assigned["12"], ["krelinga"]);
});

test("says what GitHub did not like, and replaces a deleted progress comment", async (t) => {
  const { hub, start, work } = await open(t);
  await ok(start());
  hub.failures.push(["POST /repos/krelinga/example/pulls", 422]);
  const response = await work("pull", { title: "x", text: "x" });
  assert.equal(response.status, 502);
  assert.match(await message(response), /HTTP 422 no luck\. a reason/);

  await ok(work("progress", { text: "one" }));
  delete hub.comments["501"];
  hub.comments["400"] = "somebody else's";
  await ok(work("progress", { text: "two" }));
  assert.equal(Object.values(hub.comments).filter((text) => text === "two").length, 1);
  assert.equal(hub.comments["400"], "somebody else's");
});

test("a run can hand back an issue that it cannot work on", async (t) => {
  const { world, hub, start, work } = await open(t);
  world.job.repositories[0].private = true;
  delete world.forks["krelbot/example"];
  assert.ok((await ok(start())).problem);
  await ok(work("finish", { text: "There is no fork" }));
  assert.deepEqual(hub.assigned["12"], ["krelinga"]);
});

test("assigns the issue to krelbot when the owner's review starts the work", async (t) => {
  for (const status of [200, 500]) {
    const { world, hub, pull, run, start } = await open(t);
    world.job.run = { ...run, event: "pull_request_review" };
    world.pull = pull;
    hub.assigned["12"] = ["krelinga"];
    if (status === 500) hub.failures.push(["issues/12/assignees", 500]);
    assert.ok((await ok(start({ pull: 7 }))).token);
    assert.deepEqual(hub.assigned["12"], status === 200 ? ["krelinga", "krelbot"] : ["krelinga"]);
  }
});

test("krelbot logs in once for several requests, and replaces tokens that are about to expire", async (t) => {
  const { world, hub, start, work } = await open(t);
  await ok(start());
  await Promise.all([1, 2, 3].map(() => work("pull", { title: "x", text: "x" })));
  assert.equal(world.refreshes, 1);

  const other = await open(t);
  other.world.accessLifetime = 60;
  await ok(other.start());
  for (const expected of [1, 2]) {
    other.hub.pulls = [];
    await ok(other.work("pull", { title: "x", text: "x" }));
    assert.equal(other.world.refreshes, expected);
  }
  // A token that is about to expire still works if it cannot be replaced.
  other.world.refreshToken = "revoked";
  other.hub.pulls = [];
  await ok(other.work("pull", { title: "x", text: "x" }));
  assert.ok(hub.pulls.length);
});

test("says so when krelbot must log in again, and recovers with a new secret", async (t) => {
  const { world, start, work } = await open(t);
  await ok(start());
  world.refreshToken = "a new login";
  const response = await work("pull", { title: "x", text: "x" });
  assert.equal(response.status, 502);
  assert.match(await message(response), /log in to krelbot-author again/);
  await world.setSettings({ AUTHOR_REFRESH_TOKEN: "a new login" });
  await ok(work("pull", { title: "x", text: "x" }));
});
