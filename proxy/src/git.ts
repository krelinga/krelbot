// A git remote for a run's fork. Fetches pass through, and so do pushes to the branch
// of the run's issue. See "Pushing through the proxy" in docs/milestone-6.md.

import { logInToPush } from "./app.ts";
import type { Env } from "./env.ts";
import { branchOf, type Fork, keepActionsOff, readBranch } from "./fork.ts";
import { HttpError, refuse } from "./http.ts";
import { readClaim, recallRun, type Run } from "./proof.ts";
import { issueOf } from "./work.ts";

const SERVICES = ["git-upload-pack", "git-receive-pack"];
const NO_COMMIT = "0".repeat(40);
// More than enough for one branch.
const MAX_COMMANDS = 16_384;

export async function relayGit(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/v1\/git\//, "");
  const isList = request.method === "GET" && path === "info/refs";
  const service = isList ? url.searchParams.get("service") : path;
  if (!service || !SERVICES.includes(service) || (!isList && request.method !== "POST")) {
    throw new HttpError(404, "not_found_error", "no such endpoint");
  }

  const run = await recallRun(await readClaim(request), env);
  const fork = await env.SESSIONS.getByName(run.id).fork();
  if (!run.issue || !fork) throw refuse("this run has no fork to work in");
  const isPush = service === "git-receive-pack";
  const about = { repository: run.repository, issue: run.issue, run: run.id };

  let body: ReadableStream | null = request.body;
  if (isPush && !isList) {
    try {
      const { commands, whole } = await readCommands(request);
      // git first sends an empty list before a large push, to test the connection.
      if (commands.length) await allowPush(env, run, fork, commands);
      body = whole;
    } catch (error) {
      // git does not show the reason.
      if (error instanceof HttpError) console.error({ event: "refused a push", ...about, reason: error.message });
      throw error;
    }
  }

  const token = await logInToPush(env, isPush ? { contents: "write", workflows: "write" } : { contents: "read" }, fork);
  const headers = new Headers({ authorization: `Basic ${btoa(`x-access-token:${token}`)}`, "user-agent": request.headers.get("user-agent") ?? "git/krelbot" });
  for (const name of ["accept", "content-encoding", "content-type", "git-protocol"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const response = await fetch(`https://github.com/${fork.name}.git/${path}${isList ? `?service=${service}` : ""}`, {
    method: request.method,
    headers,
    body,
    redirect: "manual",
  });
  if (!response.ok) {
    console.error({ event: "GitHub refused git", ...about, service, status: response.status });
    // The job repeats the command after this one. See "Limits of this" in the plan.
    if (response.status === 429) return new Response("krelbot proxy: GitHub is getting too many requests\n", { status: 429 });
    // Passing on a 401 would make git ask for a password.
    throw new HttpError(502, "api_error", `GitHub answered git with HTTP ${response.status}`);
  }
  const reply = new Headers();
  for (const name of ["cache-control", "content-type"]) {
    const value = response.headers.get(name);
    if (value) reply.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers: reply });
}

async function allowPush(env: Env, run: Run, fork: Fork, commands: string[]): Promise<void> {
  const branch = branchOf(run.issue!);
  const [, from, to, ref] = /^([0-9a-f]{40}) ([0-9a-f]{40}) (\S+)$/.exec(commands[0]) ?? [];
  if (commands.length !== 1 || ref !== `refs/heads/${branch}` || to === NO_COMMIT) {
    throw refuse(`this run can push only to ${branch}, and not delete it`);
  }
  const token = await logInToPush(env, { administration: "write", contents: "read" }, fork);
  const [commit] = await Promise.all([readBranch(token, fork, branch), keepActionsOff(token, fork)]);
  const allowed = await issueOf(env, run).push(run.id, commit, from === NO_COMMIT ? undefined : from, to);
  if (allowed === "moved") throw refuse(`something else has pushed to ${branch}`);
  if (allowed === "replaced") throw refuse("a newer run works on this issue");
  if (allowed === "outdated") throw new HttpError(409, "invalid_request_error", `${branch} is at another commit now`);
}

// Reads the list at the start of a push: lines that begin with their length, and "0000"
// at the end. The packed commits after it are not read. Returns the whole body as well.
// https://git-scm.com/docs/pack-protocol#_reference_update_request_and_packfile_transfer
async function readCommands(request: Request): Promise<{ commands: string[]; whole: ReadableStream }> {
  const unreadable = () => new HttpError(400, "invalid_request_error", "cannot read what this push changes");
  if (!request.body || request.headers.get("content-encoding")) throw unreadable();
  const reader = request.body.getReader();
  let start = new Uint8Array(0);
  const text = async (from: number, to: number): Promise<string> => {
    while (start.length < to) {
      const { value, done } = await reader.read();
      if (done) throw unreadable();
      const longer = new Uint8Array(start.length + value.length);
      longer.set(start);
      longer.set(value, start.length);
      start = longer;
    }
    return new TextDecoder().decode(start.subarray(from, to));
  };

  const commands: string[] = [];
  for (let at = 0; ; ) {
    const size = await text(at, at + 4);
    if (size === "0000") break;
    const end = at + (/^[0-9a-f]{4}$/.test(size) ? parseInt(size, 16) : 0);
    if (end <= at + 4 || end > MAX_COMMANDS) throw unreadable();
    // The first line also lists what git can do, after a zero byte.
    commands.push((await text(at + 4, end)).split("\0")[0].replace(/\n$/, ""));
    at = end;
  }

  let sent = false;
  const whole = new ReadableStream({
    async pull(controller) {
      if (!sent) {
        sent = true;
        return controller.enqueue(start);
      }
      const { value, done } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { commands, whole };
}
