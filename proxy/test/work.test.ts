// Runs that work on an issue: how they start, their fork, and pushing to it. Uses the
// real git, with git's own server in the place of GitHub's.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { Response } from "miniflare";
import { type Call, createWorld, ISSUE_WORKFLOW, proof } from "./world.ts";

type Reply = Record<string, string>;
const FORK = "krelbot/example";
const fork = (changes = {}) => ({ id: 77, fork: true, parent: { id: 42 }, actions: false, ...changes });
const message = async (response: { json(): Promise<unknown> }) =>
  ((await response.json()) as { error: { message: string } }).error.message;

// A run that the owner started by assigning issue 12.
async function open(t: TestContext, settings = {}) {
  const world = await createWorld(t, settings);
  const run = { ...world.job.run, event: "issues", referenced_workflows: [{ path: ISSUE_WORKFLOW.replace("refs/tags/", ""), ref: "refs/tags/v2" }] };
  world.job.run = run;
  world.forks[FORK] = fork();
  // The fork's default branch. Tests with git replace this.
  world.branch = async (_, branch) => (branch === "main" ? "ba5e" : undefined);
  return { world, run, start: (body: object = { issue: 12 }, id = "42-1000-1") => world.send("/v1/sessions", proof({ id }), body) };
}

// As above, with git repositories. Each run is a different clone.
async function openGit(t: TestContext) {
  const opened = await open(t);
  const { world } = opened;
  const top = await mkdtemp(join(tmpdir(), "krelbot-"));
  t.after(() => rm(top, { recursive: true, force: true }));
  const clean = {
    PATH: process.env.PATH!,
    HOME: top,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap((who) => [[`GIT_${who}_NAME`, "t"], [`GIT_${who}_EMAIL`, "t@example.com"]])),
  };
  const git = async (args: string[], env = {}) =>
    (await promisify(execFile)("git", args, { cwd: top, env: { ...clean, ...env } })).stdout.trim();
  await git(["init", "-q", "--bare", "-b", "main", "fork.git"]);
  await git(["-C", "fork.git", "config", "http.receivepack", "true"]);
  await git(["clone", "-q", "fork.git", "work"]);
  const commit = async (text: string | Buffer) => {
    await writeFile(join(top, "work/file"), text);
    await git(["-C", "work", "add", "."]);
    await git(["-C", "work", "commit", "-qm", "a commit"]);
    return git(["-C", "work", "rev-parse", "HEAD"]);
  };
  await commit("main");
  await git(["-C", "work", "push", "-q", "origin", "HEAD:main"]);

  const branch = (name = "krelbot/issue-12") => git(["-C", "fork.git", "rev-parse", "-q", "--verify", `refs/heads/${name}`]).catch(() => undefined);
  world.branch = (_, name) => branch(name);
  world.git = async (call: Call, body: Buffer) => {
    const url = new URL(call.url);
    const token = Buffer.from(call.headers.get("authorization")!.slice(6), "base64").toString().replace("x-access-token:push-", "");
    const { permissions, repository_ids } = JSON.parse(Buffer.from(token, "base64url").toString());
    const isPush = url.href.includes("git-receive-pack");
    assert.deepEqual(permissions, isPush ? { contents: "write", workflows: "write" } : { contents: "read" });
    assert.deepEqual(repository_ids, [77]);
    assert.ok(!call.headers.get("x-github-token"), "sent the job's token to git");
    const server = spawn("git", ["http-backend"], {
      env: {
        ...clean,
        GIT_PROJECT_ROOT: top,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname.replace(`/${FORK}.git`, "/fork.git"),
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: call.method,
        CONTENT_TYPE: call.headers.get("content-type") ?? "",
        CONTENT_LENGTH: String(body.length),
        HTTP_CONTENT_ENCODING: call.headers.get("content-encoding") ?? "",
        GIT_PROTOCOL: call.headers.get("git-protocol") ?? "",
      },
    });
    server.stdin.end(body);
    const output = await buffer(server.stdout);
    const end = output.indexOf("\r\n\r\n");
    const headers = output.subarray(0, end).toString().split("\r\n").map((line) => line.split(": ") as [string, string]);
    const status = Number(headers.find(([name]) => name === "Status")?.[1].slice(0, 3) ?? 200);
    return new Response(output.subarray(end + 4), { status, headers: headers.filter(([name]) => name !== "Status") });
  };

  const remote = `${await world.runtime.ready}v1/git`;
  const asRun = (id = "42-1000-1", secret?: string) => {
    const headers = Object.entries(proof({ id, secret })).map(([name, value]) => `${name}: ${value}`);
    return {
      GIT_CONFIG_COUNT: "2",
      ...Object.fromEntries(headers.flatMap((header, at) => [[`GIT_CONFIG_KEY_${at}`, "http.extraHeader"], [`GIT_CONFIG_VALUE_${at}`, header]])),
    };
  };
  const push = (refs: string[] = ["HEAD:refs/heads/krelbot/issue-12"], id?: string, secret?: string) =>
    git(["-C", "work", "push", remote, ...refs], asRun(id, secret));
  return { ...opened, top, git, commit, branch, push, remote, asRun };
}

test("the owner starts work on an issue, and each round gets a new token", async (t) => {
  const { world, start } = await open(t, { ISSUE_TOKENS: 2, ISSUE_REQUESTS: 1 });
  const response = await start();
  assert.equal(response.status, 200);
  const first = (await response.json()) as Reply;
  assert.match(first.token, /^42-1000-1-[0-9a-f]{64}$/);
  assert.deepEqual([first.issue, first.fork, first.branch, first.commit], [12, FORK, "krelbot/issue-12", undefined]);
  const call = async (token: string) => (await world.post("/anthropic/v1/messages", token)).status;
  assert.equal(await call(first.token), 200);
  assert.equal(await call(first.token), 403, "more calls than allowed");

  const second = (await (await start()).json()) as Reply;
  assert.equal(await call(first.token), 401, "the token before still works");
  assert.equal(await call(second.token), 200);
  const third = await start();
  assert.equal(third.status, 403);
  assert.match(await message(third), /all of its session tokens/);
  assert.equal((await world.review({ checked: "x", findings: [] })).status, 403, "posted a review");
  assert.equal(world.to("check-runs").length, 0);
});

test("refuses to start work that the owner did not ask for", async (t) => {
  const { world, run, start } = await open(t);
  const { issue } = world;
  const cases: [string, object, object, RegExp][] = [
    ["someone else assigned it", { actor: { id: 1 } }, {}, /only the owner/],
    ["someone else ran it", { triggering_actor: { id: 1 } }, {}, /only the owner/],
    ["nobody is named", { actor: null }, {}, /only the owner/],
    ["another event", { event: "workflow_dispatch" }, {}, /event/],
    ["a review's event", { event: "pull_request" }, {}, /event/],
    ["the workflow for reviews", { referenced_workflows: [{ path: "krelinga/krelbot/.github/workflows/review.yml@v2", ref: "refs/tags/v2" }] }, {}, /workflow/],
    ["a closed issue", {}, { state: "closed" }, /not open/],
    ["not assigned", {}, { assignees: [] }, /not assigned/],
    ["a pull request", {}, { pull_request: {} }, /not an issue/],
  ];
  for (const [name, changes, issueChanges, reason] of cases) {
    world.job.run = { ...run, ...changes };
    world.issue = { ...issue, ...issueChanges };
    const response = await start();
    assert.equal(response.status, 403, name);
    assert.match(await message(response), reason, name);
  }
  world.issue = issue;
  world.job.run = { ...run, run_attempt: 2 };
  const again = await start({ issue: 12 }, "42-1000-2");
  assert.equal(again.status, 403);
  assert.match(await message(again), /running a job again/);
  world.job.run = run;
  assert.equal((await start({ issue: 12, pull: 7 })).status, 400);
  assert.equal((await start({ issue: "12" })).status, 400);
  assert.equal(world.to("users/krelbot").length, 0, "krelbot-push signed in");
});

test("the owner's review of krelbot's pull request starts work on its issue", async (t) => {
  const { world, run, start } = await open(t);
  world.job.run = { ...run, event: "pull_request_review" };
  const original = world.pull;
  const pull = { ...original, user: { login: "krelbot" }, head: { ref: "krelbot/issue-12", sha: "c0ffee", repo: { id: 77, owner: { login: "krelbot" } } } };
  for (const [name, changes, reason] of [
    ["the owner's", { user: { login: "krelinga" } }, /not krelbot's work/],
    ["from a stranger's fork", { head: { ...pull.head, repo: { id: 78, owner: { login: "stranger" } } } }, /not krelbot's work/],
    ["from another branch", { head: { ...pull.head, ref: "krelbot/issue-12-b" } }, /not krelbot's work/],
    ["closed", { state: "closed" }, /not open/],
    ["pushed since", { head: { ...pull.head, sha: "newer" } }, /earlier commit/],
  ] as const) {
    world.pull = { ...pull, ...changes } as typeof world.pull;
    const response = await start({ pull: 7 });
    assert.equal(response.status, 403, name);
    assert.match(await message(response), reason, name);
  }
  world.pull = pull;
  const reply = (await (await start({ pull: 7 })).json()) as Reply;
  assert.deepEqual([reply.issue, reply.pull, reply.branch], [12, 7, "krelbot/issue-12"]);
});

test("creates a missing fork of a public repository, and turns Actions off in it", async (t) => {
  const { world, start } = await open(t);
  delete world.forks[FORK];
  // GitHub answers before the fork has any commits, and with another name here.
  let copied = false;
  world.branch = async (_, branch) => (copied && branch === "main" ? "ba5e" : undefined);
  world.onFork = () => {
    world.forks["krelbot/example-1"] ??= fork({ actions: true });
    return Response.json({ full_name: "krelbot/example-1" }, { status: 202 });
  };
  const waiting = await start();
  assert.equal(waiting.status, 202);
  assert.ok(((await waiting.json()) as Reply).pending);
  assert.equal(world.forks["krelbot/example-1"].actions, false);
  copied = true;
  const ready = (await (await start()).json()) as Reply;
  assert.equal(ready.fork, "krelbot/example-1");
  assert.ok(ready.token);
});

test("says what the owner has to solve, without a session token", async (t) => {
  const { world, start } = await open(t);
  world.forks[FORK] = fork({ parent: { id: 99 } });
  for (const change of [{ parent: { id: 99 } }, { parent: undefined }, { fork: false }]) {
    world.forks[FORK] = fork(change);
    const reply = (await (await start()).json()) as Reply;
    assert.match(reply.problem, /not krelbot's fork/);
    assert.equal(reply.token, undefined);
  }
  delete world.forks[FORK];
  world.onFork = () => Response.json({ message: "no forks today" }, { status: 403 });
  const failed = await start();
  assert.equal(failed.status, 502);
  assert.match(await message(failed), /no forks today/);

  const other = await open(t);
  other.world.job.repositories[0].private = true;
  delete other.world.forks[FORK];
  const reply = (await (await other.start()).json()) as Reply;
  assert.match(reply.problem, /private/);
  assert.equal(reply.link, "https://github.com/krelinga/example/fork");
  assert.equal(other.world.to("/forks").length, 0);
});

test("does not work in a fork where Actions stays on", async (t) => {
  const { world, start } = await open(t);
  world.forks[FORK].actions = true;
  world.actionsStatus = 403;
  const response = await start();
  assert.equal(response.status, 502);
  assert.match(await message(response), /Actions/);
  world.actionsStatus = 204;
  assert.ok(((await (await start()).json()) as Reply).token);
  assert.equal(world.forks[FORK].actions, false);
});

test("git can fetch the fork, and push to the issue's branch", async (t) => {
  const { world, start, top, git, commit, branch, push, remote, asRun } = await openGit(t);
  await assert.rejects(push(), "pushed without a session");
  assert.ok(((await (await start()).json()) as Reply).token);

  const first = await commit("one");
  await push();
  assert.equal(await branch(), first);
  // Turned on again by somebody.
  world.forks[FORK].actions = true;
  // Larger than git sends in one piece.
  const second = await commit(randomBytes(3_000_000));
  await push();
  assert.equal(await branch(), second);
  assert.equal(world.forks[FORK].actions, false);
  await git(["clone", "-q", "-b", "krelbot/issue-12", remote, "copy"], asRun());
  assert.equal(await git(["-C", join(top, "copy"), "rev-parse", "HEAD"]), second);
  assert.equal(((await (await start()).json()) as Reply).commit, second);
});

test("refuses every other push", async (t) => {
  const { world, start, commit, branch, push } = await openGit(t);
  await start();
  const first = await commit("one");
  await push();
  await commit("two");
  const mine = "HEAD:refs/heads/krelbot/issue-12";
  const pushed = () => world.to("github.com/krelbot").filter(({ url, body }) => url.endsWith("/git-receive-pack") && body !== "0000").length;
  const before = pushed();
  for (const [name, attempt] of [
    ["the default branch", () => push(["HEAD:refs/heads/main"])],
    ["another issue's branch", () => push(["HEAD:refs/heads/krelbot/issue-1"])],
    ["a longer name", () => push(["HEAD:refs/heads/krelbot/issue-123"])],
    ["a tag", () => push(["HEAD:refs/tags/krelbot/issue-12"])],
    ["two branches", () => push([mine, "HEAD:refs/heads/other"])],
    ["a deletion", () => push([":refs/heads/krelbot/issue-12"])],
    ["another secret", () => push([mine], undefined, "1".repeat(64))],
    ["another run", () => push([mine], "42-2000-1")],
  ] as const) {
    await assert.rejects(attempt(), name);
  }
  world.forks[FORK].actions = true;
  world.actionsStatus = 500;
  await assert.rejects(push(), "pushed while Actions is on");
  world.actionsStatus = 204;
  world.job.run = { ...world.job.run, status: "completed" };
  await assert.rejects(push(), "pushed after the run ended");
  assert.equal(pushed(), before);
  assert.equal(await branch(), first);

  const send = (body: string, headers = {}) =>
    world.runtime.dispatchFetch("https://proxy.test/v1/git/git-receive-pack", { method: "POST", headers: { ...proof(), ...headers }, body });
  world.job.run = { ...world.job.run, status: "in_progress" };
  for (const body of ["", "00", "0003", "0004", "zzzz", "ffff", "0032short", "0008abcd"]) assert.equal((await send(body)).status, 400, body);
  assert.equal((await send("0000", { "content-encoding": "gzip" })).status, 400);
  assert.equal((await send("0008abcd0000")).status, 403);
  world.actionsStatus = 204;
  const line = (from: string) => `${from} ${"a".repeat(40)} refs/heads/krelbot/issue-12\0 report-status`;
  for (const from of ["0".repeat(40), "b".repeat(40)]) {
    assert.equal((await send(`${(line(from).length + 4).toString(16).padStart(4, "0")}${line(from)}0000`)).status, 409, "from another commit");
  }
  for (const path of ["info/refs", "info/refs?service=git-upload-archive", "HEAD", "../example/info/refs"]) {
    assert.equal((await world.runtime.dispatchFetch(`https://proxy.test/v1/git/${path}`, { headers: proof() })).status, 404, path);
  }
  assert.equal(pushed(), before);
});

test("a review's run cannot use git", async (t) => {
  const world = await createWorld(t);
  await world.start();
  const response = await world.runtime.dispatchFetch("https://proxy.test/v1/git/info/refs?service=git-upload-pack", { headers: proof() });
  assert.equal(response.status, 403);
});

test("a push that GitHub refused, or that broke off, does not stop the work", async (t) => {
  const { world, start, commit, branch, push } = await openGit(t);
  await start();
  await commit("one");
  await push();
  const git = world.git;
  for (const arrives of [true, false]) {
    world.git = async (call, body) => {
      if (!call.url.endsWith("/git-receive-pack") || call.body === "0000") return git(call, body);
      if (arrives) await git(call, body);
      throw new Error("connection lost");
    };
    const lost = await commit(`lost, arrived: ${arrives}`);
    await assert.rejects(push());
    assert.equal((await branch()) === lost, arrives);
    world.git = git;
    assert.ok(((await (await start()).json()) as Reply).token, `arrived: ${arrives}`);
    const next = await commit(`after, arrived: ${arrives}`);
    await push();
    assert.equal(await branch(), next);
  }
});

test("passes on that GitHub gets too many requests, and hides other failures of its login", async (t) => {
  const { world, start, push } = await openGit(t);
  await start();
  for (const [status, expected] of [[429, /429/], [401, /502/], [404, /502/]] as const) {
    world.git = async () => new Response("", { status });
    await assert.rejects(push(), expected);
  }
});

test("stops when something else has pushed, until the owner assigns the issue again", async (t) => {
  const { world, run, start, git, commit, branch, push } = await openGit(t);
  await start();
  await commit("one");
  await push();
  const reply = async (id: string, body?: object) => {
    world.job.run = { ...run, event: body ? "pull_request_review" : "issues" };
    return (await (await start(body, id)).json()) as Reply;
  };

  const surprise = await commit("by somebody else");
  await git(["-C", "work", "push", "-q", "origin", "HEAD:krelbot/issue-12"]);
  await commit("two");
  await assert.rejects(push());
  assert.equal(await branch(), surprise);
  const stopped = await reply("42-1000-1");
  assert.match(stopped.problem, /Something else has pushed/);
  assert.equal(stopped.token, undefined);

  // The owner's review does not accept it, but assigning the issue does.
  world.pull = { ...world.pull, user: { login: "krelbot" }, head: { ref: "krelbot/issue-12", sha: "c0ffee", repo: { id: 77, owner: { login: "krelbot" } } } };
  const SECOND = "42-2000-1";
  const reviewed = await reply(SECOND, { pull: 7 });
  assert.match(reviewed.problem, /Something else/);
});

test("a branch that the proxy does not know is accepted by the next run, which takes over", async (t) => {
  const { world, start, git, commit, branch, push } = await openGit(t);
  await commit("by somebody else");
  await git(["-C", "work", "push", "-q", "origin", "HEAD:krelbot/issue-12"]);
  for (const _ of [1, 2]) assert.match(((await (await start()).json()) as Reply).problem, /Something else/);
  const next = (await (await start({ issue: 12 }, "42-2000-1")).json()) as Reply;
  assert.ok(next.token);
  assert.equal(next.commit, await branch());

  const pushed = await commit("two");
  await push(undefined, "42-2000-1");
  assert.equal(await branch(), pushed);
  // The run before has lost the issue.
  const old = await start();
  assert.equal(old.status, 403);
  assert.match(await message(old), /newer run/);
  assert.equal(world.to("/forks").length, 0);
});

test("a run cannot take over another issue than its own", async (t) => {
  const { world, start } = await open(t);
  const OTHER = "42-2000-1";
  assert.ok(((await (await start()).json()) as Reply).token);
  assert.ok(((await (await start({ issue: 13 }, OTHER)).json()) as Reply).token);
  // A job can upload an artifact for a second secret.
  const secret = "2".repeat(64);
  world.job.artifacts.push({ name: `krelbot-${createHash("sha256").update(secret).digest("hex")}`, expired: false });
  assert.equal((await world.send("/v1/sessions", proof({ secret }), { issue: 13 })).status, 409);
  const reply = (await (await start({ issue: 13 }, OTHER)).json()) as Reply;
  assert.deepEqual([reply.issue, Boolean(reply.token)], [13, true]);
});
