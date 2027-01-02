// Runs that work on an issue. See docs/milestone-6.md.

import type { Env } from "./env.ts";
import { logInAsAuthor, logInToPush } from "./app.ts";
import { branchOf, prepareFork, readBranch } from "./fork.ts";
import { github } from "./github.ts";
import { HttpError, refuse } from "./http.ts";
import { limit } from "./limits.ts";
import type { Run } from "./proof.ts";
import { newToken } from "./session.ts";

export const issueOf = (env: Env, run: Run) => env.ISSUES.getByName(`${run.repositoryId}-${run.issue}`);

// Keeps the run, so that it can hand the issue back even if it cannot work on it.
export async function startWork(env: Env, run: Run): Promise<Response> {
  const session = env.SESSIONS.getByName(run.id);
  // Comes first, so that a run that works on one issue cannot take over another.
  if (!(await session.startWork(run))) throw new HttpError(409, "invalid_request_error", "this run already has a session");
  try {
    await issueOf(env, run).takeOver(run.id);
  } catch (error) {
    await session.forget();
    throw error;
  }
  console.log({ event: "work started", repository: run.repository, issue: run.issue, pull: run.pull, run: run.id });
  if (run.pull) await showWork(env, run);
  return continueWork(env, run);
}

// The owner's review started this, so the issue is not assigned to krelbot yet. Not
// worth failing for.
async function showWork(env: Env, run: Run): Promise<void> {
  try {
    const response = await github(await logInAsAuthor(env, run), "POST", `/repos/${run.repository}/issues/${run.issue}/assignees`, { assignees: [env.REVIEWER] });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    console.error({ event: "could not assign the issue", repository: run.repository, issue: run.issue, reason: String(error) });
  }
}

// Gives the run a token for one round of Claude Code, which replaces the one before it.
// The reply may say instead that the fork is not ready, so that the job asks again, or
// what the owner has to solve.
export async function continueWork(env: Env, run: Run): Promise<Response> {
  const session = env.SESSIONS.getByName(run.id);
  if (!(await session.work())) throw refuse("this run has handed its issue back");
  const fork = await prepareFork(env, run);
  if (!fork) return Response.json({ pending: "GitHub is still creating the fork" }, { status: 202 });
  if ("problem" in fork) return Response.json(fork);

  const branch = branchOf(run.issue!);
  const commit = await readBranch(await logInToPush(env, { contents: "read" }, fork), fork, branch);
  const allowed = await issueOf(env, run).accept(run.id, commit, run.pull === undefined);
  if (allowed === "replaced") throw refuse("a newer run works on this issue");
  if (allowed === "moved") {
    return Response.json({
      problem: `Something else has pushed to ${branch} in ${fork.name}, which is at ${commit} now. To go on from there, assign the issue again.`,
      link: `https://github.com/${fork.name}/commits/${branch}`,
    });
  }

  const { details, token, expires_at } = await newToken(run, limit(env, "ISSUE_MINUTES"), limit(env, "ISSUE_REQUESTS"));
  if (!(await session.renew(details, fork, limit(env, "ISSUE_TOKENS")))) throw refuse("this run has used all of its session tokens");
  return Response.json({ token, expires_at, issue: run.issue, pull: run.pull, fork: fork.name, branch, commit });
}
