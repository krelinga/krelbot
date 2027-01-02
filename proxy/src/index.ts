// Krelbot's proxy: holds the Claude and GitHub credentials, so that jobs never have
// them. See "Auth proxy" in docs/design.md.

import { forward } from "./anthropic.ts";
import { logInAsApp } from "./app.ts";
import type { Env } from "./env.ts";
import { getPullRequest, github, type PullRequest } from "./github.ts";
import { bearer, HttpError, refuse, sha256 } from "./http.ts";
import { relayGit } from "./git.ts";
import { findRun, proveRun, readClaim, recallRun, type Run } from "./proof.ts";
import { type CheckState, isObject, parseSubmission, writeCheck, writeReview } from "./review.ts";
import { newSession } from "./session.ts";
import { continueWork, startWork } from "./work.ts";
import { postWork } from "./write.ts";

export { Issue } from "./issue.ts";
export { AuthorLogin } from "./login.ts";
export { Session } from "./session.ts";

const ROUTES: Record<string, (request: Request, env: Env) => Promise<Response>> = {
  "/v1/sessions": startSession,
  "/anthropic/v1/messages": callClaude,
  "/v1/gh/reviews": postReview,
  "/v1/gh/work": postWork,
};

export default {
  async fetch(request, env) {
    try {
      const path = new URL(request.url).pathname;
      if (path.startsWith("/v1/git/")) return await relayGit(request, env);
      if (request.method !== "POST" || !Object.hasOwn(ROUTES, path)) {
        throw new HttpError(404, "not_found_error", "no such endpoint");
      }
      return await ROUTES[path](request, env);
    } catch (error) {
      if (error instanceof HttpError) return error.response();
      console.error({ event: "unexpected error", reason: String(error) });
      return new HttpError(500, "api_error", "unexpected error").response();
    }
  },
} satisfies ExportedHandler<Env>;

const checkUrl = (run: Run) => `https://github.com/${run.repository}/pull/${run.pull}`;

async function startSession(request: Request, env: Env): Promise<Response> {
  const claim = await readClaim(request);
  const body: unknown = await request.json().catch(() => undefined);
  // Work on an issue asks for a new token before each round.
  if ((await findRun(claim, env))?.issue) return continueWork(env, await recallRun(claim, env));
  const run = await proveRun(claim, body, env);
  return run.issue ? startWork(env, run) : startReview(env, run, run.pull!);
}

async function startReview(env: Env, run: Run, number: number): Promise<Response> {
  const token = await logInAsApp(env, run);
  const pull = await getPullRequest(token, run.repository, number);
  if (pull.state !== "open") throw refuse("the pull request is not open");
  requireOrigin(pull, run, env);
  if (run.head.commit !== pull.head.sha || run.head.repositoryId !== pull.head.repo?.id) {
    throw refuse(`this run is for another pull request, or for an earlier commit of this one. Assign ${env.REVIEWER} again`);
  }
  if (!pull.assignees.some(({ login }) => login === env.REVIEWER)) throw refuse(`${env.REVIEWER} is not assigned`);

  const session = env.SESSIONS.getByName(run.id);
  const { details, reply } = await newSession(env, run, pull);
  if (!(await session.start(details))) throw new HttpError(409, "invalid_request_error", "this run already has a session");
  // The commit may have passed an earlier review. That must not outlast the start of
  // this one, which may break off without a verdict. The newest check counts, and GitHub
  // does not reopen an old one.
  const response = await github(token, "POST", `/repos/${run.repository}/check-runs`, {
    ...writeCheck("in_progress", checkUrl(run)),
    head_sha: pull.head.sha,
  }).catch((error) => String(error));
  const check = typeof response === "string" || !response.ok ? undefined : (await response.json<{ id?: number }>().catch(() => undefined))?.id;
  if (!check) {
    await session.forget();
    throw new HttpError(502, "api_error", `could not clear the check: ${typeof response === "string" ? response : `HTTP ${response.status}`}`);
  }
  await session.setCheck(check);
  console.log({ event: "session started", repository: run.repository, pull: run.pull, run: run.id });
  return Response.json(reply);
}

// Krelbot reviews branches of the repository itself, and its own pull requests from its
// own fork. Nobody else's fork, and no pull request that somebody else opened from
// krelbot's: GitHub would not ask the owner to approve an agent's commits in one of the
// owner's own pull requests.
function requireOrigin(pull: PullRequest, run: Run, env: Env): void {
  if (pull.base.repo.id !== run.repositoryId) throw refuse("the pull request belongs to another repository");
  const { repo } = pull.head;
  if (repo?.id === run.repositoryId) return;
  if (repo?.owner?.login !== env.REVIEWER) throw refuse(`pull requests from forks are not supported, except ${env.REVIEWER}'s`);
  if (pull.user?.login !== env.REVIEWER) throw refuse(`only ${env.REVIEWER} may open pull requests from its fork`);
}

async function callClaude(request: Request, env: Env): Promise<Response> {
  const [, id, secret] = /^(\d+-\d+-\d+)-([0-9a-f]{64})$/.exec(bearer(request) ?? "") ?? [];
  const result = id ? await env.SESSIONS.getByName(id).spend(await sha256(secret)) : "invalid";
  if (result === "exhausted") throw refuse("this review has used all of its model calls");
  if (result !== "ok") throw new HttpError(401, "authentication_error", `${result} session token`);
  return forward(request, env.CLAUDE_OAUTH_TOKEN);
}

async function postReview(request: Request, env: Env): Promise<Response> {
  const run = await recallRun(await readClaim(request), env);
  const { issue, pull: number } = run;
  if (issue || !number) throw refuse("this run is not a review");
  const body: unknown = await request.json().catch(() => undefined);
  // The run was cancelled, usually because krelbot was assigned again. Nothing is posted.
  const cancelled = isObject(body) && body.cancelled === true;
  const submission = cancelled ? undefined : parseSubmission(body);
  const token = await logInAsApp(env, run);
  const pull = submission && (await getPullRequest(token, run.repository, number));

  const session = env.SESSIONS.getByName(run.id);
  const claimed = await session.claimReview();
  if (claimed === "missing") throw refuse("this run has no session");
  if (claimed === "taken") throw new HttpError(409, "invalid_request_error", "this run's review was already sent to GitHub, but may not have been posted");

  const about = { repository: run.repository, pull: run.pull, run: run.id };
  const send = (method: "POST" | "PATCH" | "DELETE", path: string, data: unknown) =>
    github(token, method, `/repos/${run.repository}/${path}`, data).catch((error) => String(error));
  // If this fails, the check stays in progress, so the commit still has no pass.
  const finishCheck = async (state: CheckState): Promise<void> => {
    let reason = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      const response = await send("PATCH", `check-runs/${claimed.check}`, writeCheck(state, checkUrl(run)));
      if (typeof response !== "string" && response.ok) return;
      reason = typeof response === "string" ? response : `HTTP ${response.status}`;
    }
    console.error({ event: "could not finish the check", ...about, state, reason });
    throw new HttpError(502, "api_error", `could not finish the check: ${reason}`);
  };
  // So that assigning krelbot again starts the next review. Not worth failing for.
  const unassign = async () => {
    const response = await send("DELETE", `issues/${run.pull}/assignees`, { assignees: [env.REVIEWER] });
    if (typeof response === "string" || !response.ok) {
      console.error({ event: "could not unassign", ...about, reason: typeof response === "string" ? response : `HTTP ${response.status}` });
    }
  };

  if (!submission || !pull) {
    await finishCheck("cancelled");
    return Response.json({ event: null });
  }
  if (pull.state !== "open") {
    await unassign();
    await finishCheck("cancelled");
    throw refuse("the pull request is not open");
  }

  const isOutdated = (pull: PullRequest) => pull.head.sha !== claimed.commit || pull.base.ref !== claimed.base;
  const reviews = writeReview(submission, claimed.commit, {
    outdated: isOutdated(pull),
    // See "Which pull requests can be approved" in docs/design.md.
    approvable: pull.base.ref === pull.base.repo.default_branch,
    defaultBranch: pull.base.repo.default_branch,
  });
  let response: Response | string = "";
  for (const review of reviews) {
    response = await send("POST", `pulls/${run.pull}/reviews`, review);
    if (typeof response === "string" || response.status !== 422) break;
  }
  if (typeof response === "string" || !response.ok) {
    await finishCheck("cancelled").catch(() => {});
    // After a server error or no reply, the review may still have been posted, so the
    // claim stays and nothing is posted twice. Otherwise the job can still say why
    // there is no review.
    if (typeof response !== "string" && response.status < 500) await session.releaseReview();
    else await unassign();
    throw new HttpError(502, "api_error", `GitHub did not accept the review: ${typeof response === "string" ? response : `HTTP ${response.status}`}`);
  }

  await unassign();
  let event: string = reviews[0].event;
  if (event === "APPROVE") {
    // The check belongs to this commit, so a push does no harm. But the pull request
    // may have moved to another branch since.
    const current = await getPullRequest(token, run.repository, number).catch(() => undefined);
    if (!current || isOutdated(current)) event = "COMMENT";
  }
  await finishCheck(event === "APPROVE" ? "success" : event === "REQUEST_CHANGES" ? "failure" : "cancelled");
  console.log({ event: "review posted", ...about, verdict: event, requests: claimed.requests });
  return Response.json({ event });
}
